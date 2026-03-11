// U2 Configuration
// This file contains non-secret configuration values.
// No API keys, credentials, or secrets belong here.

const U2_CONFIG = {
  // Extension identity — populated at runtime when available.
  EXTENSION_ID: globalThis.chrome?.runtime?.id ?? '',

  // Crypto domain separator — NEVER CHANGE THIS VALUE.
  // Changing this string invalidates all stored encrypted keys for all users.
  CRYPTO_DOMAIN: 'u2-extension-v1',

  // Provider API endpoints.
  ENDPOINTS: {
    OPENAI: 'https://api.openai.com/v1/chat/completions',
    ANTHROPIC: 'https://api.anthropic.com/v1/messages',
    GOOGLE: 'https://generativelanguage.googleapis.com/v1beta/models'
  },

  // Provider key management URLs (used in settings UI).
  KEY_MANAGEMENT_URLS: {
    OPENAI: 'https://platform.openai.com/api-keys',
    ANTHROPIC: 'https://platform.claude.com/settings/keys',
    GOOGLE: 'https://aistudio.google.com/app/apikey'
  },

  // Shared YouTube endpoints.
  YOUTUBE: {
    WAA_BASE_URL: 'https://jnn-pa.googleapis.com',
    BASE_URL: 'https://www.youtube.com'
  },

  // Feature flags.
  DEBUG: false
};

export { U2_CONFIG };
