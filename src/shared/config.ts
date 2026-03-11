export const U2_CONFIG = {
  EXTENSION_ID: globalThis.chrome?.runtime?.id ?? '',
  CRYPTO_DOMAIN: 'u2-extension-v1',
  ENDPOINTS: {
    OPENAI: 'https://api.openai.com/v1/chat/completions',
    ANTHROPIC: 'https://api.anthropic.com/v1/messages',
    GOOGLE: 'https://generativelanguage.googleapis.com/v1beta/models'
  },
  KEY_MANAGEMENT_URLS: {
    OPENAI: 'https://platform.openai.com/api-keys',
    ANTHROPIC: 'https://platform.claude.com/settings/keys',
    GOOGLE: 'https://aistudio.google.com/app/apikey'
  },
  YOUTUBE: {
    WAA_BASE_URL: 'https://jnn-pa.googleapis.com',
    BASE_URL: 'https://www.youtube.com'
  },
  DEBUG: false
} as const;
