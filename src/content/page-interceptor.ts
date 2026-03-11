// @ts-nocheck
(function () {

  // ─── SECTION 1: POT TOKEN GENERATION (from BotGuard) ──────────────────────

  const WAA_API_KEY   = 'AIzaSyDyT5W0Jh49F30Pqqtyfdf7pDLFKLJoAnw';
  const WAA_CLIENT_ID = 'O43z0dpjhgX20SCx4KAo';
  const WAA_BASE_URL  = 'https://jnn-pa.googleapis.com';
  const YT_BASE_URL   = 'https://www.youtube.com';

  // base64url <-> Uint8Array helpers
  const URL_SAFE = /[-_.]/g;
  const URL_SAFE_MAP = { '-': '+', '_': '/', '.': '=' };

  function decodeBase64Url(str) {
    const b64 = URL_SAFE.test(str) ? str.replace(URL_SAFE, c => URL_SAFE_MAP[c]) : str;
    const raw = atob(b64);
    return new Uint8Array([...raw].map(c => c.charCodeAt(0)));
  }

  function encodeBase64Url(bytes, urlSafe = false) {
    const b64 = btoa(String.fromCharCode(...bytes));
    return urlSafe
      ? b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
      : b64;
  }

  // Build request headers for jnn-pa API
  function buildWaaHeaders() {
    return {
      'content-type': 'application/json+protobuf',
      'x-goog-api-key': WAA_API_KEY,
      'x-user-agent': 'grpc-web-javascript/0.1',
    };
  }

  // Build jnn-pa endpoint URL
  // useYT=true -> youtube.com/api/jnn/v1/{method}
  // useYT=false -> jnn-pa.googleapis.com/$rpc/google.internal.waa.v1.Waa/{method}
  function waaUrl(method, useYT = false) {
    return useYT
      ? `${YT_BASE_URL}/api/jnn/v1/${method}`
      : `${WAA_BASE_URL}/$rpc/google.internal.waa.v1.Waa/${method}`;
  }

  // Descramble the challenge response to extract { program, globalName }
  function descrambleChallenge(raw) {
    function decode(t) {
      const bytes = decodeBase64Url(t);
      if (bytes.length) return new TextDecoder().decode(bytes.map(b => b + 97));
    }
    let data = [];
    if (raw.length > 1 && typeof raw[1] === 'string') {
      const decoded = decode(raw[1]);
      if (!decoded) return null;
      try { data = JSON.parse(decoded); } catch { return null; }
    } else if (raw.length && typeof raw[0] === 'object') {
      data = raw[0];
    } else if (Array.isArray(raw)) {
      data = raw;
    }
    const [,,,, program, globalName] = data;
    return { program, globalName };
  }

  // Deferred promise helper
  class Deferred {
    constructor() {
      this.promise = new Promise((res, rej) => {
        this.resolve = res;
        this.reject  = rej;
      });
    }
  }

  // BotGuard VM wrapper — runs YouTube's own trayride VM
  class BotGuardVM {
    constructor({ globalObj, globalName, program, userInteractionElement }) {
      this.deferredFns        = new Deferred();
      this.userInteractionEl  = userInteractionElement;
      this.vm                 = globalObj[globalName];
      this.program            = program;
    }

    static async create(opts) {
      return new BotGuardVM(opts).load();
    }

    async load() {
      if (!this.vm?.a) throw new Error('VM_INIT');
      const onReady = (asyncSnap, shutdown, passEvent, checkCamera) => {
        this.deferredFns.resolve({ asyncSnapshotFunction: asyncSnap });
      };
      try {
        this.syncSnapshotFn = await this.vm.a(
          this.program, onReady, true,
          this.userInteractionEl, () => {}, [[], []]
        )[0];
      } catch (e) {
        throw new Error('VM_ERROR');
      }
      return this;
    }

    async snapshot(payload, timeoutMs = 3000) {
      return Promise.race([
        new Promise((res, rej) => {
          this.deferredFns.promise
            .then(fns => fns.asyncSnapshotFunction
              ? fns.asyncSnapshotFunction(
                  res,
                  [payload.contentBinding, payload.signedTimestamp,
                   payload.webPoSignalOutput, payload.skipPrivacyBuffer]
                )
              : rej(new Error('ASYNC_SNAPSHOT'))
            )
            .catch(rej);
        }),
        new Promise((_, rej) =>
          setTimeout(() => rej(new Error('TIMEOUT')), timeoutMs)
        ),
      ]);
    }
  }

  // Wait for window[name] to appear (YouTube loads trayride async ~100ms)
  function waitForWindowKey(name) {
    if (window[name]) return Promise.resolve();
    return new Promise(resolve => {
      const t = setInterval(() => {
        if (window[name]) { clearInterval(t); resolve(); }
      }, 250);
    });
  }

  // State
  let   minterReady    = false;
  let   initPromise    = null;
  let   mintTokenForVideo = null;
  const webPoSignalOutput = [];

  // Step 1: fetch BotGuard challenge from jnn-pa
  async function fetchChallenge() {
    const res = await fetch(waaUrl('Create', true), {
      method:  'POST',
      headers: buildWaaHeaders(),
      body:    JSON.stringify([WAA_CLIENT_ID]),
    });
    if (!res.ok) throw new Error(`Challenge failed: ${res.status}`);
    const data       = await res.json();
    const challenge  = descrambleChallenge(data);
    if (!challenge?.program) throw new Error('No program in challenge');
    return challenge;
  }

  // Step 2: run challenge through YouTube's trayride VM, get minter
  async function processSnapshot(snapshotResult) {
    if (typeof webPoSignalOutput[0] !== 'function') {
      throw new Error('getMinter not found');
    }
    const res = await fetch(waaUrl('GenerateIT', true), {
      method:  'POST',
      headers: buildWaaHeaders(),
      body:    JSON.stringify([WAA_CLIENT_ID, snapshotResult]),
    });
    const data            = await res.json();
    const integrityToken  = data[0];
    if (!integrityToken) throw new Error('No integrity token');

    const minter  = webPoSignalOutput[0];
    const mintCb  = await minter(decodeBase64Url(integrityToken));
    if (typeof mintCb !== 'function') throw new Error('mintCb not a function');

    // mintTokenForVideo(videoId) -> base64url POT token string
    mintTokenForVideo = async (videoId) =>
      encodeBase64Url(await mintCb(new TextEncoder().encode(videoId)), true);

    window.mintTokenForVideo = mintTokenForVideo;
    return true;
  }

  // Full init — called once, result cached in initPromise
  async function initBotGuard() {
    if (minterReady) return;
    const challenge    = await fetchChallenge();
    const globalName   = challenge.globalName || 'trayride';
    await waitForWindowKey(globalName);
    const vm           = await BotGuardVM.create({
      globalObj:              window,
      globalName,
      program:                challenge.program,
      userInteractionElement: undefined,
    });
    const snapshot = await vm.snapshot({ webPoSignalOutput });
    await processSnapshot(snapshot);
    minterReady = true;
    console.log('[U2] POT: BotGuard minter ready');
  }

  // Kick off pre-warming immediately on script load
  // By the time user clicks "View Transcript", minter is ready
  initPromise = initBotGuard().catch(e => {
    console.warn('[U2] POT: pre-warm failed, will retry on demand:', e.message);
  });

  // Listen for POT_TOKEN_REQUEST from content script (ISOLATED world)
  window.addEventListener('message', async (event) => {
    if (event.data?.type !== 'POT_TOKEN_REQUEST') return;
    const { messageId, videoId } = event.data;

    try {
      // Ensure init completed (handles case where pre-warm failed or raced)
      if (!minterReady) {
        initPromise = initPromise || initBotGuard();
        await initPromise;
      }
      if (!mintTokenForVideo) throw new Error('Minter not ready');

      const token = await mintTokenForVideo(videoId);
      window.postMessage({
        type:      'POT_TOKEN_RESPONSE',
        messageId,
        status:    'success',
        token,
      }, window.location.origin);

    } catch (e) {
      window.postMessage({
        type:      'POT_TOKEN_RESPONSE',
        messageId,
        status:    'error',
        error:     e.message,
      }, window.location.origin);
    }
  });


  // ─── SECTION 2: FETCH HOOK (existing timedtext interception) ──────────────

  const TIMEDTEXT_TARGET = 'youtube.com/api/timedtext';
  const originalFetch    = window.fetch;

  window.fetch = async function (...args) {
    const request = args[0];
    const url = typeof request === 'string'
      ? request
      : request instanceof Request
        ? request.url
        : String(request);

    // Call original fetch
    const response = await originalFetch.apply(this, args);

    // Intercept successful timedtext response body
    if (url.includes(TIMEDTEXT_TARGET) && response.ok) {
      try {
        const text = await response.clone().text();
        if (text && text.includes('"events"')) {
          const videoId = new URLSearchParams(new URL(url).search).get('v');
          console.log('[U2] interceptor: caught timedtext for', videoId);
          window.postMessage({
            type:    'SALEB_TIMEDTEXT_BODY',
            videoId,
            body:    text,
          }, '*');
        }
      } catch (e) {
        console.log('[U2] interceptor: timedtext parse error', e);
      }
    }

    return response;
  };

  // XHR fallback for timedtext
  const OrigXHR     = window.XMLHttpRequest;
  const origOpen    = OrigXHR.prototype.open;
  const origSend    = OrigXHR.prototype.send;

  OrigXHR.prototype.open = function (method, url, ...rest) {
    this._u2Url = url;
    return origOpen.apply(this, [method, url, ...rest]);
  };

  OrigXHR.prototype.send = function (...args) {
    if (this._u2Url?.includes(TIMEDTEXT_TARGET)) {
      this.addEventListener('load', function () {
        if (this.status === 200 && this.responseText?.includes('"events"')) {
          try {
            const videoId = new URLSearchParams(
              new URL(this._u2Url, location.origin).search
            ).get('v');
            console.log('[U2] interceptor: caught XHR timedtext for', videoId);
            window.postMessage({
              type:    'SALEB_TIMEDTEXT_BODY',
              videoId,
              body:    this.responseText,
            }, '*');
          } catch (e) {
            console.log('[U2] interceptor: XHR parse error', e);
          }
        }
      });
    }
    return origSend.apply(this, args);
  };

})();
