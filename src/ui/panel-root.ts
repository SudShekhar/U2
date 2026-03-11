import { fetchTranscript } from '../content/transcript.js';
import { openSettingsPage, streamSummaryV2 } from '../content/summary-stream-v2.js';
import { ByokPrompt, getByokSettings, hasUsableProvider } from '../shared/byok.js';
import { getVideoIdFromUrl } from '../content/youtube.js';
import { trackSummaryCompleted, trackSummaryFailed, trackTranscriptViewed } from '../shared/stats.js';

const PANEL_ID = 'u2-panel-root';
const TRANSCRIPT_GROUP_DURATION = 25;
const TRANSCRIPT_LINE_CLAMP = 4;
const LOADING_STATUS_MESSAGES = ['Reading transcript...', 'Identifying key insights...', 'Writing your summary...'];

type ActiveTab = 'transcript' | 'summary';

interface TranscriptSegment {
  startSec: number;
  timestampLabel: string;
  text: string;
}

interface TranscriptGroup {
  startSec: number;
  timestampLabel: string;
  text: string;
}

type LoadStatus = 'idle' | 'loading' | 'streaming' | 'ready' | 'error';
type SummaryPhase = 'transcript' | 'summary';

interface MainState {
  view: 'main';
  videoId: string | null;
  videoTitle: string | null;
}

type PanelState = MainState;

function groupSegments(segments: TranscriptSegment[]): TranscriptGroup[] {
  const groups: TranscriptGroup[] = [];
  let current: TranscriptSegment[] = [];
  let groupStart = 0;

  for (const seg of segments) {
    if (current.length === 0) {
      groupStart = seg.startSec;
      current.push(seg);
    } else if (seg.startSec - groupStart < TRANSCRIPT_GROUP_DURATION) {
      current.push(seg);
    } else {
      groups.push({
        startSec: groupStart,
        timestampLabel: current[0].timestampLabel,
        text: current.map((s) => s.text).join(' ').trim()
      });
      current = [seg];
      groupStart = seg.startSec;
    }
  }

  if (current.length > 0) {
    groups.push({
      startSec: groupStart,
      timestampLabel: current[0].timestampLabel,
      text: current.map((s) => s.text).join(' ').trim()
    });
  }

  return groups;
}

function seekTo(seconds: number) {
  const video = document.querySelector('video') as HTMLVideoElement | null;
  if (video) video.currentTime = seconds;
}

function getActiveGroupIndex(groups: TranscriptGroup[], currentTimeSec: number): number {
  let active = 0;
  for (let i = 0; i < groups.length; i++) {
    if (groups[i].startSec <= currentTimeSec) active = i;
    else break;
  }
  return active;
}

function resolveCurrentVideoTitle(): string | null {
  const domTitle =
    (document.querySelector('ytd-watch-metadata h1 yt-formatted-string') as HTMLElement | null)?.textContent?.trim() ||
    (document.querySelector('h1.title yt-formatted-string') as HTMLElement | null)?.textContent?.trim() ||
    (document.querySelector('h1 yt-formatted-string') as HTMLElement | null)?.textContent?.trim() ||
    '';

  if (domTitle) return domTitle;
  const docTitle = (document.title || '').replace(/\s*-\s*YouTube\s*$/i, '').trim();
  return docTitle || null;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function formatInlineMarkdown(text: string): string {
  return escapeHtml(text)
    .replace(/\*\*\*(.*?)\*\*\*/g, '<strong><em>$1</em></strong>')
    .replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>')
    .replace(/\*(.*?)\*/g, '<em>$1</em>')
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
}

function isTableSeparatorLine(line: string): boolean {
  return /^\|?\s*[:\-| ]+\s*\|?\s*$/.test(line.trim());
}

function splitTableLine(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  return trimmed.split('|').map((c) => c.trim());
}

function markdownToHtml(markdown: string): string {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const out: string[] = [];
  let i = 0;
  let inUl = false;
  let inOl = false;

  const closeLists = () => {
    if (inUl) {
      out.push('</ul>');
      inUl = false;
    }
    if (inOl) {
      out.push('</ol>');
      inOl = false;
    }
  };

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      closeLists();
      i += 1;
      continue;
    }

    if (line.includes('|') && i + 1 < lines.length && isTableSeparatorLine(lines[i + 1])) {
      closeLists();
      const headers = splitTableLine(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].includes('|') && lines[i].trim()) {
        rows.push(splitTableLine(lines[i]));
        i += 1;
      }
      out.push('<table class="u2-summary-table"><thead><tr>');
      for (const h of headers) out.push(`<th>${formatInlineMarkdown(h)}</th>`);
      out.push('</tr></thead><tbody>');
      for (const row of rows) {
        out.push('<tr>');
        for (const cell of row) out.push(`<td>${formatInlineMarkdown(cell)}</td>`);
        out.push('</tr>');
      }
      out.push('</tbody></table>');
      continue;
    }

    const heading = trimmed.match(/^(#{1,6})\s+(.+)$/);
    if (heading) {
      closeLists();
      const level = heading[1].length;
      const headingClass = level === 3 ? ' class="u2-summary-heading"' : '';
      out.push(`<h${level}${headingClass}>${formatInlineMarkdown(heading[2])}</h${level}>`);
      i += 1;
      continue;
    }

    const ul = trimmed.match(/^[-*+]\s+(.+)$/);
    if (ul) {
      if (!inUl) {
        closeLists();
        out.push('<ul>');
        inUl = true;
      }
      out.push(`<li>${formatInlineMarkdown(ul[1])}</li>`);
      i += 1;
      continue;
    }

    const ol = trimmed.match(/^\d+\.\s+(.+)$/);
    if (ol) {
      if (!inOl) {
        closeLists();
        out.push('<ol>');
        inOl = true;
      }
      out.push(`<li>${formatInlineMarkdown(ol[1])}</li>`);
      i += 1;
      continue;
    }

    closeLists();
    const paragraphParts = [trimmed];
    while (i + 1 < lines.length && lines[i + 1].trim() && !lines[i + 1].includes('|')) {
      const next = lines[i + 1].trim();
      if (/^(#{1,6})\s+/.test(next) || /^[-*+]\s+/.test(next) || /^\d+\.\s+/.test(next)) break;
      paragraphParts.push(next);
      i += 1;
    }
    out.push(`<p>${formatInlineMarkdown(paragraphParts.join('<br/>'))}</p>`);
    i += 1;
  }

  closeLists();
  return out.join('');
}

function sanitizeHtml(html: string): string {
  const allowedTags = new Set([
    'A', 'P', 'BR', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6',
    'STRONG', 'EM', 'CODE', 'UL', 'OL', 'LI',
    'TABLE', 'THEAD', 'TBODY', 'TR', 'TH', 'TD'
  ]);
  const allowedAttrs = new Set(['href', 'target', 'rel', 'colspan', 'rowspan', 'align', 'class']);
  const tpl = document.createElement('template');
  tpl.innerHTML = html;

  const scrub = (node: Node) => {
    const children = Array.from(node.childNodes);
    for (const child of children) {
      if (child.nodeType === Node.ELEMENT_NODE) {
        const el = child as HTMLElement;
        if (!allowedTags.has(el.tagName)) {
          const text = document.createTextNode(el.textContent || '');
          node.replaceChild(text, el);
          continue;
        }
        for (const attr of Array.from(el.attributes)) {
          if (!allowedAttrs.has(attr.name)) el.removeAttribute(attr.name);
        }
        if (el.tagName === 'A') {
          const href = el.getAttribute('href') || '';
          if (!/^https?:\/\//i.test(href)) el.removeAttribute('href');
        }
      }
      scrub(child);
    }
  };

  scrub(tpl.content);
  return tpl.innerHTML;
}

function renderSummaryMarkdown(markdown: string): string {
  const rawHtml = markdownToHtml(markdown);
  return sanitizeHtml(rawHtml);
}

function isDefaultPrompt(prompt: Pick<ByokPrompt, 'id' | 'title'>): boolean {
  return prompt.id === 'default' || prompt.title.trim().toLowerCase() === 'default';
}

function getPromptDisplayLabel(prompt: Pick<ByokPrompt, 'id' | 'title'>): string {
  return isDefaultPrompt(prompt) ? 'Structured Summary' : prompt.title;
}

function getSafeVideoTitleForEmptyState(title: string | null): string {
  const fallback = 'this video';
  const normalized = (title || '').trim();
  if (!normalized) return fallback;
  const maxChars = 40;
  if (normalized.length <= maxChars) return normalized;
  return `${normalized.slice(0, maxChars).trimEnd()}…`;
}

function copyText(text: string) {
  navigator.clipboard.writeText(text).catch(() => undefined);
}

function stripMarkdownToPlain(markdown: string): string {
  return markdown
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/\*\*\*(.*?)\*\*\*/g, '$1')
    .replace(/\*\*(.*?)\*\*/g, '$1')
    .replace(/\*(.*?)\*/g, '$1')
    .replace(/_{1,3}(.*?)_{1,3}/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/^\|[\s\-:|]+\|[\s\-:|]*\|.*$/gm, '')
    .replace(/^\|(.*)\|$/gm, (_, inner) =>
      inner
        .split('|')
        .map((c: string) => c.trim())
        .filter(Boolean)
        .join('\t')
    )
    .replace(/^>\s+/gm, '')
    .replace(/^[-*_]{3,}$/gm, '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, '')
    .replace(/^[\s]*[-*+]\s+/gm, '• ')
    .replace(/^[\s]*\d+\.\s+/gm, (m) => m.trimStart())
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function copyTranscriptWithTimestamps(groups: TranscriptGroup[]): void {
  const text = groups.map((g) => `[${g.timestampLabel}] ${g.text}`).join('\n\n');
  navigator.clipboard.writeText(text).catch(() => {
    const ta = document.createElement('textarea');
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    document.body.removeChild(ta);
  });
}

function copyTranscriptWithoutTimestamps(groups: TranscriptGroup[]): void {
  const text = groups.map((g) => g.text).join('\n\n');
  navigator.clipboard.writeText(text).catch(() => {
    const ta = document.createElement('textarea');
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    document.body.removeChild(ta);
  });
}

function downloadTranscript(groups: TranscriptGroup[], videoId: string, withTimestamps: boolean): void {
  const text = withTimestamps
    ? groups.map((g) => `[${g.timestampLabel}] ${g.text}`).join('\n\n')
    : groups.map((g) => g.text).join('\n\n');

  const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `u2-transcript-${videoId}.txt`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

function downloadText(fileName: string, text: string) {
  const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export function mountPanel() {
  if (document.getElementById(PANEL_ID)) return;

  const root = document.createElement('section');
  root.id = PANEL_ID;
  root.className = 'u2-panel u2-panel--embedded';

  const inner = document.createElement('div');
  inner.className = 'u2-panel__inner';
  inner.innerHTML = '<div id="u2-panel-body"></div>';
  root.appendChild(inner);

  const insert = () => {
    const secondary = document.querySelector('#secondary');
    if (secondary && !document.getElementById(PANEL_ID)) {
      secondary.insertBefore(root, secondary.firstChild);
      const app = new PanelController(inner.querySelector('#u2-panel-body') as HTMLElement);
      app.init();
      return true;
    }
    return false;
  };

  if (!insert()) {
    const obs = new MutationObserver(() => {
      if (insert()) obs.disconnect();
    });
    obs.observe(document.body, { childList: true, subtree: true });
  }
}

class PanelController {
  body: HTMLElement;
  state: PanelState = { view: 'main', videoId: null, videoTitle: null };
  collapsed = false;
  activeTab: ActiveTab = 'transcript';
  stage: 'home' | 'content' = 'content';
  transcriptStatus: LoadStatus = 'idle';
  transcriptError = '';
  transcriptGroups: TranscriptGroup[] = [];
  summaryStatus: LoadStatus = 'idle';
  summaryError = '';
  summaryMarkdown = '';
  summaryStreaming = false;
  summaryPhase: SummaryPhase = 'summary';
  summaryProvider = '';
  summaryPrompts: ByokPrompt[] = [];
  selectedPromptId = '';
  hasProviderConfig = true;
  loadingStatusIndex = 0;
  loadingStatusTimer: number | null = null;
  summaryFlash = false;
  activeGroupIndex = 0;
  activeTimer: number | null = null;
  flashTimer: number | null = null;
  expandedRows = new Set<number>();
  copyTooltipText = 'Copy';
  copyTooltipTimer: number | null = null;
  summaryRunId = 0;

  constructor(body: HTMLElement) {
    this.body = body;
  }

  setVideoMeta(videoId: string | null) {
    this.state = {
      view: 'main',
      videoId,
      videoTitle: resolveCurrentVideoTitle()
    };
  }

  refreshVideoTitleWithRetry(videoId: string | null) {
    if (!videoId) return;
    let attempts = 0;
    const tick = () => {
      attempts += 1;
      if (this.state.videoId !== videoId) return;
      const latest = resolveCurrentVideoTitle();
      if (latest && latest !== this.state.videoTitle) {
        this.state = { ...this.state, videoTitle: latest };
        this.render();
      }
      if (attempts < 8) {
        window.setTimeout(tick, 250);
      }
    };
    window.setTimeout(tick, 150);
  }

  async init() {
    try {
      const settings = await getByokSettings();
      this.refreshPromptChoicesFromSettings(settings);
      this.hasProviderConfig = hasUsableProvider(settings);
    } catch {
      this.summaryPrompts = [];
      this.selectedPromptId = '';
      this.hasProviderConfig = false;
    }

    window.addEventListener('u2:video-change', (e: Event) => {
      const detail = (e as CustomEvent).detail;
      this.setVideoMeta(detail.videoId);
      this.resetVideoScopedState();
      getByokSettings()
        .then((settings) => {
          this.refreshPromptChoicesFromSettings(settings);
          this.hasProviderConfig = hasUsableProvider(settings);
          this.render();
        })
        .catch(() => undefined);
      this.loadTranscript();
      this.refreshVideoTitleWithRetry(detail.videoId);
    });

    const currentVideoId = getVideoIdFromUrl(window.location.href);
    this.setVideoMeta(currentVideoId);
    this.resetVideoScopedState();
    if (currentVideoId) {
      this.loadTranscript();
      this.refreshVideoTitleWithRetry(currentVideoId);
    } else {
      this.render();
    }
  }

  resetVideoScopedState() {
    this.summaryRunId += 1;
    this.stage = 'content';
    this.activeTab = 'transcript';
    this.transcriptStatus = 'idle';
    this.transcriptError = '';
    this.transcriptGroups = [];
    this.summaryStatus = 'idle';
    this.summaryError = '';
    this.summaryMarkdown = '';
    this.summaryStreaming = false;
    this.summaryPhase = 'summary';
    this.summaryProvider = '';
    this.activeGroupIndex = 0;
    this.expandedRows.clear();
    this.hasProviderConfig = true;
    this.summaryFlash = false;
    this.stopLoadingStatusCycle();
    this.stopActiveTimer();
  }

  stopActiveTimer() {
    if (this.activeTimer) {
      clearInterval(this.activeTimer);
      this.activeTimer = null;
    }
  }

  startLoadingStatusCycle() {
    this.stopLoadingStatusCycle();
    this.loadingStatusIndex = 0;
    this.loadingStatusTimer = window.setInterval(() => {
      this.loadingStatusIndex = (this.loadingStatusIndex + 1) % LOADING_STATUS_MESSAGES.length;
      if (this.summaryStatus === 'loading') this.render();
    }, 3000);
  }

  stopLoadingStatusCycle() {
    if (this.loadingStatusTimer) {
      clearInterval(this.loadingStatusTimer);
      this.loadingStatusTimer = null;
    }
  }

  recordTranscriptViewed() {
    try {
      void trackTranscriptViewed();
    } catch {
      // silent
    }
  }

  recordSummaryCompleted(videoId: string | null) {
    try {
      void trackSummaryCompleted(videoId);
    } catch {
      // silent
    }
  }

  recordSummaryFailed() {
    try {
      void trackSummaryFailed();
    } catch {
      // silent
    }
  }

  async loadTranscript() {
    if (!this.state.videoId) return;
    if (this.transcriptStatus === 'loading') return;
    this.transcriptStatus = 'loading';
    this.transcriptError = '';
    this.render();
    try {
      const segments = await fetchTranscript(this.state.videoId);
      this.transcriptGroups = groupSegments(segments as TranscriptSegment[]);
      this.transcriptStatus = 'ready';
      this.recordTranscriptViewed();
      this.render();
    } catch (err) {
      const msg =
        err instanceof Error && err.message === 'NO_SUBTITLES'
          ? 'No subtitles available for this video'
          : 'Transcript unavailable. Please retry.';
      this.transcriptStatus = 'error';
      this.transcriptError = msg;
      this.render();
    }
  }

  patchSummaryStreamingContent(markdown: string, streaming: boolean) {
    const content = this.body.querySelector('#u2-summary-content') as HTMLElement | null;
    if (!content) return false;
    const scrollContainer = this.body.querySelector('.u2-content-area') as HTMLElement | null;
    const prevScrollTop = scrollContainer?.scrollTop ?? 0;
    content.innerHTML = `${renderSummaryMarkdown(markdown)}${streaming ? '<span class="u2-cursor">|</span>' : ''}`;
    if (scrollContainer) scrollContainer.scrollTop = prevScrollTop;
    return true;
  }

  refreshPromptChoicesFromSettings(settings: Awaited<ReturnType<typeof getByokSettings>>) {
    this.summaryPrompts = settings.prompts.filter((prompt) => prompt && prompt.title?.trim() && prompt.text?.trim());
    if (!this.summaryPrompts.length) {
      this.selectedPromptId = 'default';
      return;
    }
    if (!this.selectedPromptId || !this.summaryPrompts.some((prompt) => prompt.id === this.selectedPromptId)) {
      this.selectedPromptId = this.summaryPrompts[0].id;
    }
  }

  getSelectedPrompt(): ByokPrompt | null {
    if (!this.summaryPrompts.length) return null;
    return this.summaryPrompts.find((prompt) => prompt.id === this.selectedPromptId) || this.summaryPrompts[0];
  }

  async generateSummary(regen = false) {
    const latestVideoId = getVideoIdFromUrl(window.location.href);
    if (latestVideoId && latestVideoId !== this.state.videoId) {
      this.setVideoMeta(latestVideoId);
      this.resetVideoScopedState();
    } else {
      this.state = { ...this.state, videoTitle: resolveCurrentVideoTitle() };
    }
    if (!this.state.videoId) return;
    if (this.summaryStatus === 'loading' || this.summaryStreaming) return;
    const requestVideoId = this.state.videoId;
    const runId = ++this.summaryRunId;
    this.summaryStatus = 'loading';
    this.summaryError = '';
    this.summaryMarkdown = '';
    this.summaryStreaming = false;
    this.summaryPhase = 'transcript';
    this.summaryProvider = '';
    this.summaryFlash = false;
    this.startLoadingStatusCycle();
    this.stage = 'content';
    this.activeTab = 'summary';
    this.render();

    try {
      if (this.transcriptStatus !== 'ready' || this.transcriptGroups.length === 0) {
        await this.loadTranscript();
      }
      if (this.transcriptStatus !== 'ready' || this.transcriptGroups.length === 0) {
        this.summaryStatus = 'error';
        this.summaryError = 'Transcript unavailable. Please retry.';
        this.summaryStreaming = false;
        this.render();
        return;
      }

      const settings = await getByokSettings();
      this.refreshPromptChoicesFromSettings(settings);
      this.hasProviderConfig = hasUsableProvider(settings);
      if (!hasUsableProvider(settings)) {
        this.summaryStatus = 'idle';
        this.summaryError = '';
        this.summaryStreaming = false;
        this.stopLoadingStatusCycle();
        this.render();
        return;
      }

      const startedAt = performance.now();
      const transcript = this.transcriptGroups.map((g) => g.text).join(' ');
      const selectedPrompt = this.getSelectedPrompt();
      this.summaryPhase = 'summary';
      this.summaryStreaming = true;
      this.render();
      const full = await streamSummaryV2(
        {
          videoId: this.state.videoId,
          youtubeUrl: window.location.href,
          videoTitle: this.state.videoTitle || resolveCurrentVideoTitle() || document.title,
          transcript,
          regen,
          prompt: selectedPrompt
            ? {
                id: selectedPrompt.id,
                title: selectedPrompt.title,
                text: selectedPrompt.text
              }
            : undefined
        },
        (fullText) => {
          if (runId !== this.summaryRunId) return;
          if (this.state.videoId !== requestVideoId) return;
          this.summaryStatus = 'streaming';
          this.summaryMarkdown = fullText;
          this.stopLoadingStatusCycle();
          if (!this.patchSummaryStreamingContent(fullText, true)) {
            this.render();
          }
        },
        (provider) => {
          if (runId !== this.summaryRunId) return;
          if (this.state.videoId !== requestVideoId) return;
          this.summaryProvider = provider;
          this.render();
        }
      );
      if (runId !== this.summaryRunId) return;
      if (this.state.videoId !== requestVideoId) return;
      this.summaryStreaming = false;
      this.stopLoadingStatusCycle();
      this.summaryMarkdown = full;
      if (!full.trim()) {
        this.summaryStatus = 'error';
        this.summaryError = 'Empty summary response.';
        this.recordSummaryFailed();
      } else {
        this.summaryStatus = 'ready';
        localStorage.setItem('u2_summary_count', String(parseInt(localStorage.getItem('u2_summary_count') || '0', 10) + 1));
        this.recordSummaryCompleted(this.state.videoId);
        this.summaryFlash = true;
        window.setTimeout(() => {
          this.summaryFlash = false;
          this.render();
        }, 1000);
      }
      console.debug('[U2] summarize total frontend ms', {
        videoId: this.state.videoId,
        ms: Math.round(performance.now() - startedAt),
        chars: full.length
      });
      this.render();
    } catch (err: any) {
      if (runId !== this.summaryRunId) return;
      this.summaryStreaming = false;
      this.stopLoadingStatusCycle();
      if (err?.code === 'NO_PROVIDER_CONFIGURED' || err?.code === 'NO_KEYS_CONFIGURED') {
        this.hasProviderConfig = false;
        this.summaryStatus = 'idle';
        this.summaryError = '';
      } else if (err?.code === 'KEYS_RECOVERY_REQUIRED') {
        this.hasProviderConfig = false;
        this.summaryStatus = 'error';
        this.summaryError =
          'Your saved API keys could not be loaded. This can happen if browser data changed. Please re-enter your keys in Settings.';
      } else if (err?.code === 'INSECURE_ENDPOINT') {
        this.summaryStatus = 'error';
        this.summaryError = 'Insecure endpoint rejected.';
      } else {
        this.summaryStatus = 'error';
        this.summaryError = '⚠ Summary failed. Check your API key in Settings or try again.';
        this.recordSummaryFailed();
      }
      this.summaryProvider = '';
      this.render();
    }
  }

  toggleCollapse() {
    this.collapsed = !this.collapsed;
    const panel = document.getElementById(PANEL_ID);
    if (panel) {
      panel.classList.toggle('u2-collapsed', this.collapsed);
    }
    if (this.collapsed) this.stopActiveTimer();
    this.render();
  }

  switchTab(tab: ActiveTab) {
    this.activeTab = tab;
    if (tab === 'transcript') {
      this.recordTranscriptViewed();
    }
    if (tab === 'summary') {
      getByokSettings()
        .then((settings) => {
          this.hasProviderConfig = hasUsableProvider(settings);
          this.refreshPromptChoicesFromSettings(settings);
          this.render();
        })
        .catch(() => undefined);
    }
    this.render();
  }

  setupTranscriptInteractions() {
    const list = this.body.querySelector('#u2-transcript-list') as HTMLElement | null;
    if (!list || this.transcriptStatus !== 'ready') return;

    const rows = Array.from(list.querySelectorAll<HTMLElement>('.u2-group-row'));
    rows.forEach((row, idx) => {
      row.addEventListener('click', (event) => {
        const target = event.target;
        if (target instanceof Element && target.closest('.u2-more-link')) return;
        const start = Number(row.dataset.start || 0);
        seekTo(start);
      });

      const textEl = row.querySelector('.u2-group-row__text') as HTMLElement | null;
      const moreLink = row.querySelector('.u2-more-link') as HTMLElement | null;
      if (textEl && moreLink) {
        const expanded = this.expandedRows.has(idx);
        textEl.classList.toggle('u2-group-row__text--clamp', !expanded);
        moreLink.textContent = expanded ? 'Show less ↑' : 'Show more ↓';
        moreLink.addEventListener('click', (event) => {
          event.preventDefault();
          event.stopPropagation();
          const isExpanded = this.expandedRows.has(idx);
          if (isExpanded) {
            this.expandedRows.delete(idx);
            textEl.classList.add('u2-group-row__text--clamp');
            moreLink.textContent = 'Show more ↓';
          } else {
            this.expandedRows.add(idx);
            textEl.classList.remove('u2-group-row__text--clamp');
            moreLink.textContent = 'Show less ↑';
          }
        });
      }
    });

    requestAnimationFrame(() => {
      rows.forEach((row, idx) => {
        const textEl = row.querySelector('.u2-group-row__text') as HTMLElement | null;
        const moreLink = row.querySelector('.u2-more-link') as HTMLElement | null;
        if (!textEl || !moreLink) return;
        const hasOverflow = textEl.scrollHeight > Math.ceil(22.85 * TRANSCRIPT_LINE_CLAMP + 1);
        moreLink.style.display = hasOverflow ? 'inline-block' : 'none';
        if (!hasOverflow) this.expandedRows.delete(idx);
      });
    });

    this.startTranscriptPolling(rows);
  }

  startTranscriptPolling(rows: HTMLElement[]) {
    this.stopActiveTimer();
    this.activeTimer = window.setInterval(() => {
      if (this.activeTab !== 'transcript' || this.stage !== 'content' || this.collapsed) return;
      const video = document.querySelector('video') as HTMLVideoElement | null;
      if (!video) return;
      const idx = getActiveGroupIndex(this.transcriptGroups, video.currentTime || 0);
      if (idx === this.activeGroupIndex) return;
      this.activeGroupIndex = idx;
      rows.forEach((row, i) => {
        row.classList.toggle('u2-group-row--active', i === idx);
        row.classList.remove('u2-group-row--flash');
      });
      if (this.flashTimer) clearTimeout(this.flashTimer);
      const activeRow = rows[idx];
      if (activeRow) {
        activeRow.classList.add('u2-group-row--flash');
        this.flashTimer = window.setTimeout(() => {
          activeRow.classList.remove('u2-group-row--flash');
        }, 400);
      }
    }, 250);
  }

  bindCommonEvents() {
    this.body.querySelector('#u2-header')?.addEventListener('click', () => this.toggleCollapse());
    this.body.querySelector('#u2-toggle')?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.toggleCollapse();
    });

    this.body.querySelector('#u2-tab-transcript')?.addEventListener('click', () => this.switchTab('transcript'));
    this.body.querySelector('#u2-tab-summary')?.addEventListener('click', () => this.switchTab('summary'));

    this.body.querySelector('#u2-generate-summary')?.addEventListener('click', () => {
      this.stage = 'content';
      this.activeTab = 'summary';
      this.generateSummary();
    });
    this.body.querySelector('#u2-summary-prompt-pills')?.addEventListener('click', async (event) => {
      const target = event.target as HTMLElement | null;
      const pill = target?.closest<HTMLButtonElement>('[data-prompt-pill-id]');
      if (!pill) return;
      const promptId = pill.dataset.promptPillId;
      if (!promptId) return;
      if (promptId === '__add__') {
        await openSettingsPage();
        return;
      }
      if (promptId === this.selectedPromptId) return;
      this.selectedPromptId = promptId;
      this.render();
    });
    this.body.querySelector('#u2-view-transcript')?.addEventListener('click', () => {
      this.stage = 'content';
      this.activeTab = 'transcript';
      if (this.transcriptStatus === 'idle') this.loadTranscript();
      else this.render();
    });

    this.body.querySelector('#u2-summary-regenerate')?.addEventListener('click', () => {
      if (!confirm('Regenerate summary?')) return;
      this.generateSummary(true);
    });
    this.body.querySelector('#u2-summary-copy')?.addEventListener('click', () => {
      if (!this.summaryMarkdown.trim()) return;
      const copySummaryBtn = this.body.querySelector('#u2-summary-copy') as HTMLButtonElement | null;
      const plainText = stripMarkdownToPlain(this.summaryMarkdown);
      const originalTitle = copySummaryBtn?.getAttribute('title') || 'Copy';
      const originalTooltip = copySummaryBtn?.getAttribute('data-tooltip') || 'Copy summary';

      const fallbackCopy = () => {
        const ta = document.createElement('textarea');
        ta.value = plainText;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.focus();
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
      };

      navigator.clipboard.writeText(plainText).catch(() => fallbackCopy()).finally(() => {
        if (!copySummaryBtn) return;
        copySummaryBtn.setAttribute('title', 'Copied!');
        copySummaryBtn.setAttribute('data-tooltip', 'Copied!');
        copySummaryBtn.style.color = 'var(--success)';
        setTimeout(() => {
          copySummaryBtn.setAttribute('title', originalTitle);
          copySummaryBtn.setAttribute('data-tooltip', originalTooltip);
          copySummaryBtn.style.color = '';
        }, 2000);
      });
    });
    this.body.querySelector('#u2-summary-retry')?.addEventListener('click', () => this.generateSummary(false));
    this.body.querySelector('#u2-summary-open-settings')?.addEventListener('click', () => openSettingsPage());
    this.body.querySelector('#u2-transcript-cta')?.addEventListener('click', () => {
      const hasSummary = this.summaryMarkdown.trim().length > 0 && this.summaryStatus !== 'error';
      if (hasSummary) {
        this.switchTab('summary');
      } else {
        this.generateSummary(false);
      }
    });

    this.body.querySelector('.u2-action-icons')?.addEventListener('click', (event) => {
      const target = event.target as HTMLElement;
      const item = target.closest<HTMLElement>('[data-action]');
      if (!item) return;
      const action = item.dataset.action;
      const videoId = this.state.videoId || 'video';

      if (action === 'copy-with-timestamps') {
        copyTranscriptWithTimestamps(this.transcriptGroups);
        this.copyTooltipText = 'Copied!';
        if (this.copyTooltipTimer) clearTimeout(this.copyTooltipTimer);
        this.copyTooltipTimer = window.setTimeout(() => {
          this.copyTooltipText = 'Copy';
          this.render();
        }, 2000);
      }
      if (action === 'copy-without-timestamps') {
        copyTranscriptWithoutTimestamps(this.transcriptGroups);
        this.copyTooltipText = 'Copied!';
        if (this.copyTooltipTimer) clearTimeout(this.copyTooltipTimer);
        this.copyTooltipTimer = window.setTimeout(() => {
          this.copyTooltipText = 'Copy';
          this.render();
        }, 2000);
      }
      if (action === 'download-with-timestamps') {
        downloadTranscript(this.transcriptGroups, videoId, true);
      }
      if (action === 'download-without-timestamps') {
        downloadTranscript(this.transcriptGroups, videoId, false);
      }
      this.render();
    });
    this.body.querySelector('#u2-open-settings')?.addEventListener('click', () => {
      openSettingsPage();
    });

    if (this.transcriptStatus === 'ready' && this.activeTab === 'transcript' && this.stage === 'content' && !this.collapsed) {
      this.setupTranscriptInteractions();
    } else {
      this.stopActiveTimer();
    }
  }

  renderMain(state: MainState) {
    const latestTitle = resolveCurrentVideoTitle();
    const displayTitle = latestTitle || state.videoTitle || 'YouTube video';
    if (latestTitle && latestTitle !== state.videoTitle) {
      this.state = { ...state, videoTitle: latestTitle };
    }
    const isTranscript = this.activeTab === 'transcript';
    const showLoader =
      this.stage === 'content' &&
      ((isTranscript && this.transcriptStatus === 'loading') || (!isTranscript && this.summaryStatus === 'loading'));
    const providerLabel =
      this.summaryProvider === 'openai'
        ? 'OpenAI'
        : this.summaryProvider === 'anthropic'
          ? 'Anthropic'
          : this.summaryProvider === 'google'
            ? 'Google Gemini'
            : '';
    const loaderText = isTranscript
      ? 'Loading transcript...'
      : LOADING_STATUS_MESSAGES[this.loadingStatusIndex];
    const videoTitleForEmptyState = getSafeVideoTitleForEmptyState(displayTitle || state.videoTitle);
    const promptPills = (this.summaryPrompts.length ? this.summaryPrompts : [{ id: 'default', title: 'Default prompt' } as ByokPrompt])
      .map((prompt) => {
        const selected = prompt.id === this.selectedPromptId;
        return `<button type="button" class="u2-summary-prompt-pill ${selected ? 'is-selected' : ''}" data-prompt-pill-id="${escapeHtml(
          prompt.id
        )}" aria-pressed="${selected ? 'true' : 'false'}">${escapeHtml(getPromptDisplayLabel(prompt))}</button>`;
      })
      .join('');

    const transcriptRows = this.transcriptGroups
      .map(
        (g, idx) => `
      <div class="u2-group-row" data-index="${idx}" data-start="${g.startSec}">
        <div class="u2-group-row__timestamp">${escapeHtml(g.timestampLabel)}</div>
        <div class="u2-group-row__text">${escapeHtml(g.text)}</div>
        <button class="u2-more-link" type="button"></button>
      </div>`
      )
      .join('');

    const transcriptContent =
      this.transcriptStatus === 'error'
        ? `<div class="u2-empty"><div class="u2-empty__icon">CC</div><div class="u2-empty__text">${escapeHtml(
            this.transcriptError
          )}</div></div>`
        : this.transcriptStatus === 'ready' && this.transcriptGroups.length
          ? `<div id="u2-transcript-list">${transcriptRows}</div>`
          : `<div class="u2-empty"><div class="u2-empty__icon">CC</div><div class="u2-empty__text">No subtitles available for this video</div></div>`;

    const summaryContent =
      this.summaryStatus === 'error'
        ? `<div class="u2-summary-error">
            <div class="u2-summary-error__icon">⚠️</div>
            <div class="u2-summary-error__text">${escapeHtml(this.summaryError)}</div>
            <button class="u2-btn u2-btn--secondary" id="u2-summary-retry">Try Again</button>
          </div>`
        : (this.summaryStatus === 'ready' || this.summaryStatus === 'streaming') && this.summaryMarkdown.trim().length
          ? `<div id="u2-summary-content" class="u2-summary-content u2-summary-output ${this.summaryFlash ? 'u2-summary-flash' : ''}">${renderSummaryMarkdown(this.summaryMarkdown)}${
              this.summaryStreaming ? '<span class="u2-cursor">|</span>' : ''
            }</div>`
          : !this.hasProviderConfig
            ? `<div class="u2-summary-empty u2-summary-empty--no-key u2-summary-empty-state">
                <div class="u2-summary-empty__icon" aria-hidden="true">
                  <svg width="36" height="36" viewBox="0 0 24 24" fill="none">
                    <circle cx="8.5" cy="12" r="3" stroke="currentColor" stroke-width="1.7"></circle>
                    <path d="M11.5 12H21M17 12V14M19 12V14" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"></path>
                  </svg>
                </div>
                <p class="u2-summary-empty__title">Unlock AI summaries</p>
                <p class="u2-summary-empty__body">U2 uses your own API key to summarize any YouTube video instantly - no subscriptions, no paywalls. Setup takes under 2 minutes.</p>
                <div class="u2-summary-empty__pills">
                  <span class="u2-summary-pill">⚡ Fast</span>
                  <span class="u2-summary-pill">🔒 Private</span>
                  <span class="u2-summary-pill">✦ Your key</span>
                </div>
                <hr class="u2-summary-empty__divider" />
                <div class="u2-summary-empty__row">
                  <button class="u2-btn u2-btn--primary-dark u2-btn--full" id="u2-summary-open-settings">⚙ Set up in Settings</button>
                </div>
                <p class="u2-summary-empty__footnote">Your API key is stored locally and never shared.</p>
              </div>`
          : `<div class="u2-summary-empty u2-summary-empty--ready u2-summary-empty-state">
              <div class="u2-empty-top">
                <div class="u2-summary-empty__icon" aria-hidden="true">
                  <svg width="32" height="32" viewBox="0 0 24 24" fill="none">
                    <path d="M12 3L13.8 7.2L18 9L13.8 10.8L12 15L10.2 10.8L6 9L10.2 7.2L12 3Z" fill="currentColor"></path>
                    <path d="M18.2 13.2L19 15.1L20.9 15.9L19 16.7L18.2 18.6L17.4 16.7L15.5 15.9L17.4 15.1L18.2 13.2Z" fill="currentColor" opacity=".8"></path>
                  </svg>
                </div>
                <p class="u2-summary-empty__title">Ready to summarize</p>
                <p class="u2-summary-empty__body">Get an AI-generated summary of ${escapeHtml(videoTitleForEmptyState)} in seconds. Choose a prompt style below and hit Generate.</p>
              </div>
              <div class="u2-empty-middle">
                <hr class="u2-summary-empty__divider u2-summary-empty__divider--ready" />
                <div class="u2-summary-empty__row u2-summary-empty__row--pills">
                  <div class="u2-summary-prompt-fade-wrap">
                    <div id="u2-summary-prompt-pills" class="u2-summary-prompt-pills">
                      ${promptPills}
                      <button type="button" class="u2-summary-prompt-pill u2-summary-prompt-pill--add" data-prompt-pill-id="__add__">+ Add</button>
                    </div>
                  </div>
                </div>
              </div>
              <div class="u2-empty-bottom">
                <div class="u2-summary-empty__row u2-summary-empty__row--button">
                  <button class="u2-btn u2-btn--primary u2-btn--full" id="u2-generate-summary">Generate Summary</button>
                </div>
                <p class="u2-summary-empty__footnote">Uses your saved API key · Nothing is stored externally</p>
              </div>
            </div>`;

    const transcriptCta =
      isTranscript && this.stage === 'content'
        ? `<div class="u2-transcript-cta-bar">
            <button id="u2-transcript-cta" class="u2-btn u2-btn--full u2-btn--primary-dark u2-transcript-cta-btn">
              ${this.summaryMarkdown.trim().length ? 'View Summary →' : '✨ Summarize this video'}
            </button>
          </div>`
        : '';

    const contentArea =
      this.stage === 'home'
        ? `
      <div class="u2-home">
        <p class="u2-home__title">${escapeHtml(displayTitle)}</p>
        <div class="u2-home__buttons">
          <button class="u2-btn u2-btn--primary u2-btn--full" id="u2-generate-summary">Generate Summary</button>
          <button class="u2-btn u2-btn--secondary u2-btn--full" id="u2-view-transcript">View Transcript</button>
        </div>
      </div>`
        : showLoader
          ? `
      <div class="u2-loader">
        <div class="u2-summary-skeleton">
          <div class="u2-summary-skeleton__line"></div>
          <div class="u2-summary-skeleton__line u2-summary-skeleton__line--mid"></div>
          <div class="u2-summary-skeleton__line u2-summary-skeleton__line--short"></div>
        </div>
        <div class="u2-loader__text">${loaderText}</div>
      </div>`
          : isTranscript
            ? transcriptContent
            : summaryContent;

    const chevronSvg = `
      <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path d="M4 6L8 10L12 6" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
      </svg>
    `;

    const transcriptActions = `
      <div class="u2-dropdown-wrapper">
        <button class="u2-icon-btn" type="button" data-tooltip="${this.copyTooltipText}">⧉</button>
        <div class="u2-dropdown-menu">
          <div class="u2-dropdown-item" data-action="copy-with-timestamps">Copy with timestamps</div>
          <div class="u2-dropdown-item" data-action="copy-without-timestamps">Copy without timestamps</div>
        </div>
      </div>
      <div class="u2-dropdown-wrapper">
        <button class="u2-icon-btn" type="button" data-tooltip="Download">⇩</button>
        <div class="u2-dropdown-menu">
          <div class="u2-dropdown-item" data-action="download-with-timestamps">Download with timestamps</div>
          <div class="u2-dropdown-item" data-action="download-without-timestamps">Download without timestamps</div>
        </div>
      </div>
      <div class="u2-icon-wrap">
        <button class="u2-icon-btn u2-icon-btn--disabled" type="button" data-tooltip="Coming soon">文</button>
      </div>
    `;

    const summaryActions = `
      <div class="u2-icon-wrap">
        <button class="u2-icon-btn" id="u2-summary-regenerate" type="button" data-tooltip="Regenerate">↺</button>
      </div>
      <div class="u2-icon-wrap">
        <button class="u2-icon-btn" id="u2-summary-copy" type="button" title="Copy" data-tooltip="Copy summary">⧉</button>
      </div>
      <div class="u2-icon-wrap">
        <button class="u2-icon-btn u2-icon-btn--disabled" type="button" data-tooltip="Coming soon">文</button>
      </div>
    `;

    this.body.innerHTML = `
      <div id="u2-root">
        <div class="u2-accordion">
          <div id="u2-header" class="u2-accordion__header ${this.collapsed ? 'is-collapsed' : ''}">
            <div class="u2-brand"><span class="u2-brand__icon" aria-hidden="true"><svg width="18" height="18" viewBox="0 0 18 18" fill="none"><rect x="1.5" y="3" width="9" height="1.4" rx="0.7" fill="currentColor"/><rect x="1.5" y="7" width="9" height="1.4" rx="0.7" fill="currentColor"/><rect x="1.5" y="11" width="9" height="1.4" rx="0.7" fill="currentColor"/><path d="M9.8 4.5L15.5 8.9L9.8 13.3V4.5Z" fill="currentColor"/></svg></span>U2</div>
            <div class="u2-header-right">
              <button id="u2-toggle" class="u2-chevron-btn" type="button">${chevronSvg}</button>
            </div>
          </div>
          <div class="u2-panel-body">
            <div class="u2-video-title-row">
              <h2 class="u2-video-title">${escapeHtml(displayTitle)}</h2>
            </div>
            <div class="u2-actionbar">
              <div class="u2-tabs">
                <button id="u2-tab-transcript" class="u2-tab ${isTranscript ? 'is-active' : ''}" type="button">Transcript</button>
                <button id="u2-tab-summary" class="u2-tab ${!isTranscript ? 'is-active' : ''}" type="button">Summary</button>
              </div>
              <div class="u2-action-icons">
                ${isTranscript ? transcriptActions : summaryActions}
              </div>
            </div>
            <div class="u2-content-area">
              ${contentArea}
            </div>
            ${transcriptCta}
            <div class="u2-footer">
              <a class="u2-feedback-link" id="u2-feedback" href="https://forms.gle/TUWRBrYiA7BNQpUY8" target="_blank" rel="noopener noreferrer">Give Feedback</a>
              <div class="u2-footer-icons">
                <div class="u2-icon-wrap"><button class="u2-icon-btn u2-icon-btn--disabled" type="button" data-tooltip="Rate us">★</button></div>
                <div class="u2-icon-wrap"><button id="u2-open-settings" class="u2-icon-btn" type="button" data-tooltip="Settings">⚙</button></div>
              </div>
            </div>
          </div>
        </div>
      </div>
    `;
    const panel = document.getElementById(PANEL_ID);
    if (panel) panel.classList.toggle('u2-collapsed', this.collapsed);
    this.bindCommonEvents();
  }

  render() {
    return this.renderMain(this.state);
  }
}
