const KEY_META_STORAGE = 'u2_keys_meta';
const STATS_STORAGE = 'u2_stats';

function toInt(value) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return 0;
  return Math.max(0, Math.floor(parsed));
}

function daysSince(firstUsedIso) {
  if (!firstUsedIso) return 1;
  const first = new Date(firstUsedIso);
  if (Number.isNaN(first.getTime())) return 1;
  const diffMs = Date.now() - first.getTime();
  const days = Math.floor(diffMs / 86400000) + 1;
  return Math.max(1, days);
}

function hasAnyApiKey(keysObj) {
  if (!keysObj || typeof keysObj !== 'object') return false;
  return Object.values(keysObj).some((value) => Boolean(value));
}

function normalizeStats(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const videosSeen = Array.isArray(src.videos_seen)
    ? Array.from(new Set(src.videos_seen.filter((item) => typeof item === 'string' && item.trim()).map((item) => item.trim())))
    : [];

  return {
    summaries_generated: toInt(src.summaries_generated),
    first_used: typeof src.first_used === 'string' && src.first_used.trim() ? src.first_used : null,
    videos_seen: videosSeen
  };
}

function setStatus(hasKey) {
  const statusCard = document.getElementById('statusCard');
  const statusTitle = document.getElementById('statusTitle');
  const statusSub = document.getElementById('statusSub');
  if (!statusCard || !statusTitle || !statusSub) return;

  if (!hasKey) {
    statusCard.className = 'status-card status-card--warning';
    statusTitle.textContent = '⚠️ No API key set up yet';
    statusSub.textContent = 'Add your key in Settings to start summarizing YouTube videos.';
    return;
  }

  statusCard.className = 'status-card status-card--ok';
  statusTitle.textContent = '✅ Ready to summarize';
  statusSub.textContent = 'Open any YouTube video and click Summarize.';
}

function renderStats(stats) {
  const statsRow = document.getElementById('statsRow');
  const videosSummarizedValue = document.getElementById('videosSummarizedValue');
  const daysWithU2Value = document.getElementById('daysWithU2Value');
  if (!statsRow || !videosSummarizedValue || !daysWithU2Value) return;

  if (stats.summaries_generated <= 0) {
    statsRow.style.display = 'none';
    return;
  }

  videosSummarizedValue.textContent = String(stats.videos_seen.length);
  daysWithU2Value.textContent = String(daysSince(stats.first_used));
  statsRow.style.display = 'flex';
}

function renderRatingNudge() {
  const ratingSection = document.getElementById('ratingSection');
  const rateLink = document.getElementById('rateLink');
  if (!ratingSection || !rateLink) return;

  const count = toInt(localStorage.getItem('u2_summary_count') || '0');
  if (count < 3) {
    ratingSection.style.display = 'none';
    return;
  }

  rateLink.href = `https://chromewebstore.google.com/detail/u2/${chrome.runtime.id}`;
  ratingSection.style.display = 'block';
}

function bindQuickActions() {
  const openSettings = document.getElementById('openSettings');
  const openYoutube = document.getElementById('openYoutube');

  openSettings?.addEventListener('click', async () => {
    await chrome.runtime.openOptionsPage();
    window.close();
  });

  openYoutube?.addEventListener('click', async () => {
    await chrome.tabs.create({ url: 'https://www.youtube.com' });
    window.close();
  });
}

async function initPopup() {
  const manifest = chrome.runtime.getManifest();
  const versionEl = document.getElementById('popupVersion');
  if (versionEl) versionEl.textContent = `v${manifest.version}`;

  const data = await chrome.storage.local.get([KEY_META_STORAGE, STATS_STORAGE]);
  const hasKey = hasAnyApiKey(data[KEY_META_STORAGE]);
  const stats = normalizeStats(data[STATS_STORAGE]);

  setStatus(hasKey);
  renderStats(stats);
  renderRatingNudge();
  bindQuickActions();
}

void initPopup();
