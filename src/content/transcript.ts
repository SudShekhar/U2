export interface TranscriptSegment {
  startSec: number;
  text: string;
  timestampLabel: string;
}

// Cache of already-intercepted transcript segments, keyed by videoId
const interceptedCache: Record<string, TranscriptSegment[]> = {};

// Listen for intercepts from the MAIN world injected script
window.addEventListener('message', (event) => {
  console.log('[U2] message received:', event.data?.type);
  if (event.source !== window) return;

  if (event.data?.type === 'SALEB_TIMEDTEXT_BODY' && event.data?.videoId && event.data?.body) {
    try {
      const segments = parseJson3Body(event.data.body);
      if (segments.length > 0) {
        interceptedCache[event.data.videoId] = segments;
        console.log('[U2] transcript: cached', segments.length, 'segments for', event.data.videoId);
      }
    } catch (e) {
      console.log('[U2] transcript: failed to parse intercepted body', e);
    }
  }

});

function getPotToken(videoId: string): Promise<string | null> {
  return new Promise((resolve) => {
    const messageId = `pot-${Date.now()}-${Math.random()}`;
    const handler = (e: MessageEvent) => {
      if (e.data?.type === 'POT_TOKEN_RESPONSE' && e.data?.messageId === messageId) {
        window.removeEventListener('message', handler);
        resolve(e.data.status === 'success' ? e.data.token : null);
      }
    };
    window.addEventListener('message', handler);
    window.postMessage({ type: 'POT_TOKEN_REQUEST', messageId, videoId }, '*');
    setTimeout(() => {
      window.removeEventListener('message', handler);
      resolve(null);
    }, 10000);
  });
}

export async function fetchTranscript(videoId: string): Promise<TranscriptSegment[]> {
  console.log('[U2] transcript: starting for', videoId);

  // Layer 1: Already intercepted response body (zero cost, instant)
  if (interceptedCache[videoId]) {
    console.log('[U2] transcript: cache HIT');
    return interceptedCache[videoId];
  }

  // Layer 2: Wait briefly for in-flight interception
  const waited = await waitForIntercept(videoId, 3000);
  if (waited) return waited;

  // Layer 3: Fetch captionTracks from raw page HTML (gets manual captions too)
  console.log('[U2] transcript: falling back to HTML regex fetch');
  const tracks = await getCaptionTracksFromHtml(videoId);
  console.log('[U2] track selected:', JSON.stringify(tracks));
  if (tracks) {
    console.log('[U2] baseUrl raw:', tracks[0].baseUrl?.substring(0, 150));
  }
  if (tracks.length > 0) {
    const track = pickBestTrack(tracks);
    if (track?.baseUrl) {
      const baseUrl = track.baseUrl.replace(/\\u0026/g, '&');
      const segments = await fetchFromHtmlBaseUrl(baseUrl, videoId);
      if (segments.length > 0) return segments;
    }
  }

  throw new Error('NO_SUBTITLES');
}

// Poll the cache for up to `timeoutMs`, resolving when the videoId appears
function waitForIntercept(videoId: string, timeoutMs: number): Promise<TranscriptSegment[] | null> {
  return new Promise((resolve) => {
    const interval = 200; // check every 200ms
    let elapsed = 0;
    const timer = setInterval(() => {
      elapsed += interval;
      if (interceptedCache[videoId]) {
        clearInterval(timer);
        resolve(interceptedCache[videoId]);
      } else if (elapsed >= timeoutMs) {
        clearInterval(timer);
        resolve(null);
      }
    }, interval);
  });
}

function parseJson3Body(body: string): TranscriptSegment[] {
  const data = JSON.parse(body);
  return (data.events || [])
    .filter((e: any) => e.segs?.length > 0)
    .map((e: any) => {
      const startSec = Math.floor((e.tStartMs || 0) / 1000);
      const mins = Math.floor(startSec / 60);
      const secs = startSec % 60;
      return {
        startSec,
        text: e.segs.map((s: any) => s.utf8 || '').join('').trim(),
        timestampLabel: `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
      };
    })
    .filter((s: any) => s.text.length > 0);
}

async function fetchAndParse(url: string): Promise<TranscriptSegment[]> {
  const res = await fetch(url);
  if (!res.ok) {
    console.log('[U2] transcript: fetch failed', res.status, 'url:', url.substring(0, 80));
    return [];
  }
  const text = await res.text();
  try {
    return parseJson3Body(text);
  } catch {
    return [];
  }
}

async function getCaptionTracksFromHtml(videoId: string): Promise<any[]> {
  const html = await fetch(`https://www.youtube.com/watch?v=${videoId}`, { credentials: 'include' }).then((r) =>
    r.text()
  );

  if (!html.includes('captionTracks')) {
    console.log('[U2] no captionTracks found in page HTML');
    return [];
  }

  const match = /"captionTracks":(\[.*?\])/.exec(html);
  if (!match) {
    console.log('[U2] captionTracks regex failed');
    return [];
  }

  try {
    const { captionTracks } = JSON.parse(`{"captionTracks":${match[1]}}`);
    console.log(
      '[U2] found tracks from HTML:',
      captionTracks.map((t: any) => ({
        lang: t.languageCode,
        vssId: t.vssId,
        kind: t.kind
      }))
    );
    return captionTracks;
  } catch (e) {
    console.log('[U2] captionTracks parse error:', e);
    return [];
  }
}

function pickBestTrack(tracks: any[], lang = 'en') {
  return (
    tracks.find((t: any) => t.vssId === `.${lang}`) || // manual language
    tracks.find((t: any) => t.vssId === `a.${lang}`) || // auto language
    tracks.find((t: any) => t.vssId?.includes(`.${lang}`)) || // any containing language
    tracks.find((t: any) => !t.kind) || // any manual
    tracks[0]
  );
}

async function fetchFromHtmlBaseUrl(baseUrl: string, videoId: string): Promise<TranscriptSegment[]> {
  const pot = await getPotToken(videoId);
  console.log('[U2] transcript: POT token for fetch:', pot ? 'received' : 'NONE');
  const url = pot
    ? `${baseUrl}&fmt=json3&c=WEB&potc=1&pot=${encodeURIComponent(pot)}`
    : `${baseUrl}&fmt=json3&c=WEB`;
  const segments = await fetchAndParse(url);
  return segments;
}
