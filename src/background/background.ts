import { generateSummaryByok, SummarizePayloadV2 } from './summarize-byok.js';
import { getByokSettings, hasUsableProvider } from '../shared/byok.js';
import { ensureStatsInitialized } from '../shared/stats.js';
import { clearKekCache, clearProviderKey, initSecureKeyState, saveProviderKey } from './secure-keys.js';

const runtimeApi = globalThis.chrome?.runtime;

if (runtimeApi?.onInstalled) {
  runtimeApi.onInstalled.addListener(() => {
    console.log('U2 extension installed');
  });
}

void ensureStatsInitialized().catch(() => undefined);
void initSecureKeyState().catch(() => undefined);

if (chrome.idle?.setDetectionInterval) {
  chrome.idle.setDetectionInterval(15 * 60);
  chrome.idle.onStateChanged.addListener((state) => {
    if (state === 'idle' || state === 'locked') {
      clearKekCache();
    }
  });
}

runtimeApi?.onMessage.addListener((message, sender, sendResponse) => {
  if (sender.id && sender.id !== runtimeApi?.id) {
    sendResponse({ ok: false, error: 'UNAUTHORIZED_SENDER' });
    return;
  }

  if (message?.type === 'u2.settings.open') {
    chrome.runtime.openOptionsPage();
    sendResponse({ ok: true });
    return;
  }

  if (message?.type === 'u2.settings.get') {
    getByokSettings()
      .then((settings) => sendResponse({ ok: true, settings, hasUsableProvider: hasUsableProvider(settings) }))
      .catch((err) => sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) }));
    return true;
  }

  if (message?.type === 'u2.keys.set') {
    const provider = message.provider;
    const key = typeof message.key === 'string' ? message.key : '';
    if (provider !== 'openai' && provider !== 'anthropic' && provider !== 'google') {
      sendResponse({ ok: false, error: 'INVALID_PROVIDER' });
      return;
    }
    saveProviderKey(provider, key)
      .then(() => sendResponse({ ok: true }))
      .catch((err) => sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) }));
    return true;
  }

  if (message?.type === 'u2.keys.clear') {
    const provider = message.provider;
    if (provider !== 'openai' && provider !== 'anthropic' && provider !== 'google') {
      sendResponse({ ok: false, error: 'INVALID_PROVIDER' });
      return;
    }
    clearProviderKey(provider)
      .then(() => sendResponse({ ok: true }))
      .catch((err) => sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) }));
    return true;
  }
});

runtimeApi?.onConnect.addListener((port) => {
  if (port.name !== 'u2-summary-stream') return;
  if (port.sender?.id && port.sender.id !== runtimeApi?.id) {
    try {
      port.disconnect();
    } catch {
      // ignore
    }
    return;
  }

  const controller = new AbortController();
  let closed = false;

  const closeSafe = () => {
    if (closed) return;
    closed = true;
    try {
      port.disconnect();
    } catch {
      // ignore
    }
  };

  port.onDisconnect.addListener(() => {
    closed = true;
    controller.abort();
  });

  port.onMessage.addListener((message) => {
    if (message?.type === 'cancel') {
      controller.abort();
      closeSafe();
      return;
    }

    if (message?.type !== 'start') return;

    const payload = message.payload as SummarizePayloadV2;
    generateSummaryByok(
      payload,
      (token) => {
        if (!closed) port.postMessage({ type: 'chunk', token });
      },
      controller.signal,
      (provider) => {
        if (!closed) port.postMessage({ type: 'provider', provider });
      }
    )
      .then(() => {
        if (!closed) {
          port.postMessage({ type: 'done' });
          closeSafe();
        }
      })
      .catch((err) => {
        if (closed) return;
        const messageText = err instanceof Error ? err.message : String(err);
        let code = 'SUMMARY_FAILED';
        if (messageText.startsWith('NO_PROVIDER_CONFIGURED')) code = 'NO_PROVIDER_CONFIGURED';
        else if (messageText.startsWith('NO_KEYS_CONFIGURED')) code = 'NO_KEYS_CONFIGURED';
        else if (messageText.startsWith('INSECURE_ENDPOINT')) code = 'INSECURE_ENDPOINT';
        else if (messageText.startsWith('KEYS_CORRUPTED_CLEARED') || messageText.startsWith('KEYS_RECOVERY_REQUIRED')) {
          code = 'KEYS_RECOVERY_REQUIRED';
        } else if (messageText.startsWith('STREAM_INTERRUPTED')) code = 'STREAM_INTERRUPTED';
        else if (messageText.startsWith('ALL_PROVIDERS_FAILED')) code = 'ALL_PROVIDERS_FAILED';
        port.postMessage({ type: 'error', code, error: messageText });
        closeSafe();
      });
  });
});
