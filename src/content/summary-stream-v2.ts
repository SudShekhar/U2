import { ByokPrompt } from '../shared/byok.js';

export interface SummarizePayloadV2 {
  videoId: string;
  youtubeUrl: string;
  videoTitle?: string;
  transcript: string;
  language?: string;
  regen?: boolean;
  prompt?: Pick<ByokPrompt, 'id' | 'title' | 'text'>;
}

const SUMMARY_MAX_WAIT_MS = 240_000;

export async function openSettingsPage(): Promise<void> {
  if (chrome?.runtime?.openOptionsPage) {
    await chrome.runtime.openOptionsPage();
    return;
  }
  await chrome.runtime.sendMessage({ type: 'u2.settings.open' });
}

export async function streamSummaryV2(
  payload: SummarizePayloadV2,
  onChunk: (fullText: string) => void,
  onProvider?: (provider: string) => void
): Promise<string> {
  return new Promise((resolve, reject) => {
    const runtime = chrome?.runtime;
    if (!runtime?.connect) {
      reject(new Error('Extension runtime unavailable'));
      return;
    }

    const port = runtime.connect({ name: 'u2-summary-stream' });
    let settled = false;
    let fullText = '';

    const timeoutId = window.setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        port.postMessage({ type: 'cancel' });
      } catch {
        // ignore
      }
      reject(new Error('Summary request timed out'));
    }, SUMMARY_MAX_WAIT_MS);

    const cleanup = () => {
      window.clearTimeout(timeoutId);
      try {
        port.disconnect();
      } catch {
        // ignore
      }
    };

    port.onMessage.addListener((message) => {
      if (settled) return;
      if (message?.type === 'chunk' && typeof message.token === 'string') {
        fullText += message.token;
        onChunk(fullText);
        return;
      }
      if (message?.type === 'provider' && typeof message.provider === 'string') {
        onProvider?.(message.provider);
        return;
      }

      if (message?.type === 'done') {
        settled = true;
        cleanup();
        resolve(fullText);
        return;
      }

      if (message?.type === 'error') {
        settled = true;
        cleanup();
        const err = new Error(message.error || 'Summary generation failed') as Error & { code?: string };
        err.code = message.code;
        reject(err);
      }
    });

    port.onDisconnect.addListener(() => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timeoutId);
      const message = chrome.runtime.lastError?.message || 'Summary stream disconnected';
      reject(new Error(message));
    });

    port.postMessage({ type: 'start', payload });
  });
}
