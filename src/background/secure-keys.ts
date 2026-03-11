import { PROVIDERS, ProviderId, ProviderKeysMeta, STORAGE_KEYS } from '../shared/byok.js';
import { U2_CONFIG } from '../shared/config.js';

const runtimeApi = globalThis.chrome?.runtime;

// SECURITY: Domain separator for KEK derivation. Never change or old encrypted keys become undecryptable.
export const U2_CRYPTO_DOMAIN = U2_CONFIG.CRYPTO_DOMAIN;
// SECURITY: Never write API keys or key metadata to localStorage. Use chrome.storage.local only.

const SECURE_KEYS_STORAGE = {
  schemaVersion: 'u2_keys_schema_version',
  deviceSalt: 'u2_device_salt',
  encrypted: 'u2_keys_encrypted',
  runtimeIdHint: 'u2_runtime_id_hint',
  integrityFails: 'u2_integrity_fail_count',
  keyMeta: STORAGE_KEYS.keysMeta,
  keyUpdatedPrefix: STORAGE_KEYS.keyUpdatedPrefix
} as const;

const KEYS_SCHEMA_VERSION = 1;
const PBKDF2_ITERATIONS = 600_000;
const KEK_TTL_MS = 30 * 60 * 1000;
const INTEGRITY_FAIL_LIMIT = 3;

interface EncryptedKeysEnvelope {
  version: number;
  salt: string;
  iv: string;
  ciphertext: string;
  tag_length: number;
}

type ProviderKeyMap = Partial<Record<ProviderId, string>>;

let cachedKek: CryptoKey | null = null;
let cachedKekExpireAt = 0;

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary);
}

function fromBase64(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function asArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

function asIsoNow(): string {
  return new Date().toISOString();
}

function normalizeEnvelope(value: unknown): EncryptedKeysEnvelope | null {
  if (!value || typeof value !== 'object') return null;
  const rec = value as Record<string, unknown>;
  if (rec.version !== KEYS_SCHEMA_VERSION) return null;
  if (typeof rec.salt !== 'string' || typeof rec.iv !== 'string' || typeof rec.ciphertext !== 'string') return null;
  if (Number(rec.tag_length) !== 128) return null;
  return {
    version: KEYS_SCHEMA_VERSION,
    salt: rec.salt,
    iv: rec.iv,
    ciphertext: rec.ciphertext,
    tag_length: 128
  };
}

async function ensureSaltAndRuntime(storage: chrome.storage.LocalStorageArea): Promise<string> {
  const data = await storage.get([SECURE_KEYS_STORAGE.deviceSalt, SECURE_KEYS_STORAGE.runtimeIdHint]);
  const salt = typeof data[SECURE_KEYS_STORAGE.deviceSalt] === 'string' ? data[SECURE_KEYS_STORAGE.deviceSalt] : '';
  const runtimeIdHint = typeof data[SECURE_KEYS_STORAGE.runtimeIdHint] === 'string' ? data[SECURE_KEYS_STORAGE.runtimeIdHint] : '';

  if (salt && runtimeApi?.id && runtimeIdHint !== runtimeApi.id) {
    const encryptedData = await storage.get([SECURE_KEYS_STORAGE.encrypted]);
    if (encryptedData[SECURE_KEYS_STORAGE.encrypted]) {
      await clearAllEncryptedKeys(storage);
      throw new Error('KEYS_RECOVERY_REQUIRED');
    }
  }

  if (salt) {
    if (runtimeApi?.id && runtimeIdHint !== runtimeApi.id) {
      await storage.set({ [SECURE_KEYS_STORAGE.runtimeIdHint]: runtimeApi.id });
    }
    return salt;
  }

  const encryptedData = await storage.get([SECURE_KEYS_STORAGE.encrypted]);
  if (encryptedData[SECURE_KEYS_STORAGE.encrypted]) {
    await clearAllEncryptedKeys(storage);
    throw new Error('KEYS_RECOVERY_REQUIRED');
  }

  const freshSalt = crypto.getRandomValues(new Uint8Array(32));
  const freshSaltB64 = toBase64(freshSalt);
  await storage.set({
    [SECURE_KEYS_STORAGE.deviceSalt]: freshSaltB64,
    [SECURE_KEYS_STORAGE.runtimeIdHint]: runtimeApi?.id || '',
    [SECURE_KEYS_STORAGE.schemaVersion]: KEYS_SCHEMA_VERSION
  });
  return freshSaltB64;
}

async function deriveKekFromSalt(saltB64: string): Promise<CryptoKey> {
  const encoder = new TextEncoder();
  const passwordInput = `${runtimeApi?.id || ''}:${U2_CRYPTO_DOMAIN}`;
  const baseKey = await crypto.subtle.importKey('raw', encoder.encode(passwordInput), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: asArrayBuffer(fromBase64(saltB64)),
      iterations: PBKDF2_ITERATIONS,
      hash: 'SHA-256'
    },
    baseKey,
    {
      name: 'AES-GCM',
      length: 256
    },
    false,
    ['encrypt', 'decrypt']
  );
}

function touchKekCache(): void {
  cachedKekExpireAt = Date.now() + KEK_TTL_MS;
}

async function getKek(storage: chrome.storage.LocalStorageArea): Promise<{ kek: CryptoKey; saltB64: string }> {
  const saltB64 = await ensureSaltAndRuntime(storage);
  const now = Date.now();
  if (cachedKek && now < cachedKekExpireAt) {
    touchKekCache();
    return { kek: cachedKek, saltB64 };
  }

  cachedKek = await deriveKekFromSalt(saltB64);
  touchKekCache();
  return { kek: cachedKek, saltB64 };
}

async function recordIntegrityFailure(storage: chrome.storage.LocalStorageArea): Promise<'continue' | 'wiped'> {
  const data = await storage.get([SECURE_KEYS_STORAGE.integrityFails]);
  const count = Number(data[SECURE_KEYS_STORAGE.integrityFails] || 0);
  const nextCount = count + 1;

  await storage.set({
    [SECURE_KEYS_STORAGE.integrityFails]: nextCount
  });

  if (nextCount >= INTEGRITY_FAIL_LIMIT) {
    await clearAllEncryptedKeys(storage);
    return 'wiped';
  }

  return 'continue';
}

async function resetIntegrityFailures(storage: chrome.storage.LocalStorageArea): Promise<void> {
  await storage.set({
    [SECURE_KEYS_STORAGE.integrityFails]: 0
  });
}

async function readEncryptedEnvelope(storage: chrome.storage.LocalStorageArea): Promise<EncryptedKeysEnvelope | null> {
  const data = await storage.get([SECURE_KEYS_STORAGE.encrypted]);
  return normalizeEnvelope(data[SECURE_KEYS_STORAGE.encrypted]);
}

async function decryptAllKeys(storage: chrome.storage.LocalStorageArea): Promise<{ keys: ProviderKeyMap; saltB64: string }> {
  const envelope = await readEncryptedEnvelope(storage);
  const { saltB64 } = await getKek(storage);

  if (!envelope) {
    return { keys: {}, saltB64 };
  }

  if (envelope.salt !== saltB64) {
    await clearAllEncryptedKeys(storage);
    throw new Error('KEYS_RECOVERY_REQUIRED');
  }

  try {
    const { kek } = await getKek(storage);
    const decrypted = await crypto.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: asArrayBuffer(fromBase64(envelope.iv)),
        tagLength: envelope.tag_length
      },
      kek,
      asArrayBuffer(fromBase64(envelope.ciphertext))
    );

    const decoded = new TextDecoder().decode(decrypted);
    const parsed = JSON.parse(decoded) as ProviderKeyMap;
    const out: ProviderKeyMap = {};
    for (const provider of PROVIDERS) {
      const raw = parsed?.[provider];
      if (typeof raw === 'string' && raw.trim()) out[provider] = raw.trim();
    }
    await resetIntegrityFailures(storage);
    return { keys: out, saltB64 };
  } catch {
    const state = await recordIntegrityFailure(storage);
    if (state === 'wiped') {
      throw new Error('KEYS_CORRUPTED_CLEARED');
    }
    throw new Error('KEYS_DECRYPT_FAILED');
  }
}

async function encryptAndStoreAllKeys(storage: chrome.storage.LocalStorageArea, keys: ProviderKeyMap, saltB64: string): Promise<void> {
  const { kek } = await getKek(storage);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plaintext = new TextEncoder().encode(JSON.stringify(keys));
  const encrypted = await crypto.subtle.encrypt(
    {
      name: 'AES-GCM',
      iv,
      tagLength: 128
    },
    kek,
    plaintext
  );

  const envelope: EncryptedKeysEnvelope = {
    version: KEYS_SCHEMA_VERSION,
    salt: saltB64,
    iv: toBase64(iv),
    ciphertext: toBase64(new Uint8Array(encrypted)),
    tag_length: 128
  };

  await storage.set({
    [SECURE_KEYS_STORAGE.encrypted]: envelope,
    [SECURE_KEYS_STORAGE.schemaVersion]: KEYS_SCHEMA_VERSION
  });
}

function buildMetaFromKeys(keys: ProviderKeyMap): ProviderKeysMeta {
  const meta: ProviderKeysMeta = {};
  for (const provider of PROVIDERS) {
    meta[provider] = Boolean(keys[provider]);
  }
  return meta;
}

async function updateKeysMeta(storage: chrome.storage.LocalStorageArea, keys: ProviderKeyMap): Promise<void> {
  await storage.set({ [SECURE_KEYS_STORAGE.keyMeta]: buildMetaFromKeys(keys) });
}

export function clearKekCache(): void {
  cachedKek = null;
  cachedKekExpireAt = 0;
}

export async function initSecureKeyState(): Promise<void> {
  const storage = chrome?.storage?.local;
  if (!storage) return;
  await ensureSaltAndRuntime(storage);
  const data = await storage.get([SECURE_KEYS_STORAGE.keyMeta]);
  if (!data[SECURE_KEYS_STORAGE.keyMeta]) {
    await storage.set({ [SECURE_KEYS_STORAGE.keyMeta]: buildMetaFromKeys({}) });
  }
}

export async function clearAllEncryptedKeys(storageOverride?: chrome.storage.LocalStorageArea): Promise<void> {
  const storage = storageOverride || chrome?.storage?.local;
  if (!storage) return;
  clearKekCache();
  const timestampKeys = PROVIDERS.map((provider) => `${SECURE_KEYS_STORAGE.keyUpdatedPrefix}${provider}`);
  await storage.remove([
    SECURE_KEYS_STORAGE.encrypted,
    SECURE_KEYS_STORAGE.integrityFails,
    ...timestampKeys
  ]);
  await storage.set({ [SECURE_KEYS_STORAGE.keyMeta]: buildMetaFromKeys({}) });
}

export async function getKeysMeta(): Promise<ProviderKeysMeta> {
  const storage = chrome?.storage?.local;
  if (!storage) return {};
  const data = await storage.get([SECURE_KEYS_STORAGE.keyMeta]);
  const raw = data[SECURE_KEYS_STORAGE.keyMeta];
  if (!raw || typeof raw !== 'object') return buildMetaFromKeys({});
  const out: ProviderKeysMeta = {};
  for (const provider of PROVIDERS) {
    out[provider] = Boolean((raw as Record<string, unknown>)[provider]);
  }
  return out;
}

export async function saveProviderKey(provider: ProviderId, key: string): Promise<void> {
  const storage = chrome?.storage?.local;
  if (!storage) return;
  const normalized = key.trim();
  if (!normalized) {
    throw new Error('KEY_REQUIRED');
  }

  const { keys, saltB64 } = await decryptAllKeys(storage);
  keys[provider] = normalized;
  await encryptAndStoreAllKeys(storage, keys, saltB64);
  await updateKeysMeta(storage, keys);
  await storage.set({ [`${SECURE_KEYS_STORAGE.keyUpdatedPrefix}${provider}`]: asIsoNow() });
}

export async function clearProviderKey(provider: ProviderId): Promise<void> {
  const storage = chrome?.storage?.local;
  if (!storage) return;
  const { keys, saltB64 } = await decryptAllKeys(storage);
  delete keys[provider];
  const hasAny = PROVIDERS.some((id) => Boolean(keys[id]));
  if (!hasAny) {
    await clearAllEncryptedKeys(storage);
    return;
  }
  await encryptAndStoreAllKeys(storage, keys, saltB64);
  await updateKeysMeta(storage, keys);
  await storage.remove(`${SECURE_KEYS_STORAGE.keyUpdatedPrefix}${provider}`);
}

export async function getProviderKeyForRuntime(provider: ProviderId): Promise<string> {
  const storage = chrome?.storage?.local;
  if (!storage) throw new Error('NO_KEYS_CONFIGURED');

  const meta = await getKeysMeta();
  if (!PROVIDERS.some((id) => Boolean(meta[id]))) {
    throw new Error('NO_KEYS_CONFIGURED');
  }

  const { keys } = await decryptAllKeys(storage);
  const key = keys[provider];
  if (!key) throw new Error('KEYS_RECOVERY_REQUIRED');
  return key;
}

export function noteSuccessfulKeyUse(): void {
  if (!cachedKek) return;
  touchKekCache();
}
