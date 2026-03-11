interface SummarizePayload {
  videoId: string;
  youtubeUrl: string;
  videoTitle?: string;
  transcript: string;
  regen?: boolean;
}

const SUMMARY_MAX_WAIT_MS = 240_000;
const SUMMARY_ATTEMPT_TIMEOUT_MS = 120_000;
const SUMMARY_RETRY_DELAY_MS = 2_000;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function streamSummary(
  apiBase: string,
  token: string,
  payload: SummarizePayload,
  onChunk: (fullText: string) => void
): Promise<string> {
  const overallStart = performance.now();
  const deadline = Date.now() + SUMMARY_MAX_WAIT_MS;
  console.info('[U2] summarize start', { apiBase, videoId: payload.videoId, regen: payload.regen });

  let lastErr: Error | null = null;
  let attempt = 0;
  while (Date.now() < deadline) {
    attempt += 1;
    const attemptStart = performance.now();
    const controller = new AbortController();
    const timeoutId = window.setTimeout(() => controller.abort(), SUMMARY_ATTEMPT_TIMEOUT_MS);
    let retriable = false;

    try {
      const res = await fetch(`${apiBase}/summarize`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer${' '}${token}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(payload),
        signal: controller.signal
      });
      const headerMs = Math.round(performance.now() - attemptStart);
      console.info('[U2] summarize response headers', {
        attempt,
        status: res.status,
        ms: headerMs
      });

      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        console.error('[U2] summarize failed', res.status, errText);
        if (res.status === 401) throw new Error('UNAUTHORIZED');
        if (res.status === 402) throw new Error('OUT_OF_CREDITS');
        throw new Error(`Summarize failed ${res.status}: ${errText}`);
      }
      if (!res.body) {
        retriable = true;
        throw new Error('Empty summarize response body');
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let eventName = '';
      let fullText = '';
      let gotDone = false;

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() || '';

        for (const line of lines) {
          if (line.startsWith('event: ')) {
            eventName = line.slice(7).trim();
            continue;
          }
          if (!line.startsWith('data: ')) continue;

          const json = line.slice(6).trim();
          try {
            const parsed = JSON.parse(json);
            if (eventName === 'chunk' && parsed.text) {
              fullText += String(parsed.text);
              onChunk(fullText);
            } else if (eventName === 'done') {
              gotDone = true;
            } else if (eventName === 'processing') {
              retriable = true;
              throw new Error(parsed?.message || '__PROCESSING__');
            } else if (eventName === 'error') {
              const message = parsed?.debug
                ? `${parsed?.message || 'Stream error'} (${parsed.debug})`
                : parsed?.message || 'Stream error';
              throw new Error(message);
            }
          } catch (err) {
            if (err instanceof Error && (eventName === 'error' || eventName === 'processing')) throw err;
            console.warn('[U2] SSE parse error', json);
          }
          eventName = '';
        }
      }

      if (fullText.trim()) {
        const totalMs = Math.round(performance.now() - overallStart);
        const attemptMs = Math.round(performance.now() - attemptStart);
        console.info('[U2] summarize success', {
          attempt,
          attemptMs,
          totalMs,
          chars: fullText.length
        });
        return fullText;
      }

      if (!gotDone) {
        retriable = true;
        throw new Error('Summary stream ended before completion');
      }
      retriable = true;
      throw new Error('Summary stream completed without content');
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (message === 'UNAUTHORIZED' || message === 'OUT_OF_CREDITS') throw err;
      if (err instanceof DOMException && err.name === 'AbortError') {
        retriable = true;
        lastErr = new Error('Summary request timed out');
      } else if (
        (err instanceof TypeError && message.toLowerCase().includes('network')) ||
        message.toLowerCase().includes('network error') ||
        message.toLowerCase().includes('failed to fetch')
      ) {
        retriable = true;
        lastErr = new Error('Summary stream interrupted (network)');
      } else if (message.includes('in progress') || message.includes('__PROCESSING__')) {
        retriable = true;
        lastErr = new Error('Summary generation in progress');
      } else {
        lastErr = err instanceof Error ? err : new Error(message);
      }
      console.warn('[U2] summarize attempt failed', {
        attempt,
        retriable,
        message: lastErr.message,
        errType: err instanceof Error ? err.name : typeof err
      });
    } finally {
      clearTimeout(timeoutId);
    }

    if (!retriable) break;
    await sleep(SUMMARY_RETRY_DELAY_MS);
  }

  if (lastErr?.message.toLowerCase().includes('in progress')) {
    throw new Error('Summary is still generating. Please try again in a few seconds.');
  }
  throw lastErr ?? new Error('Summary generation failed');
}
