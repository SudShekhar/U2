export type ProviderId = 'openai' | 'anthropic' | 'google';

export const PROVIDERS: ProviderId[] = ['openai', 'anthropic', 'google'];

export const STORAGE_KEYS = {
  providers: 'u2_byok_providers',
  models: 'u2_byok_models',
  language: 'u2_byok_language',
  prompts: 'u2_byok_prompts',
  customPrompt: 'u2_byok_customPrompt',
  summaryCache: 'u2_byok_summaryCache_v1',
  keysMeta: 'u2_keys_meta',
  keyUpdatedPrefix: 'u2_key_updated_'
} as const;

export type ProviderModels = Partial<Record<ProviderId, string>>;
export type ProviderKeysMeta = Partial<Record<ProviderId, boolean>>;
export type ProviderKeyUpdatedAt = Partial<Record<ProviderId, string>>;

export interface ByokPrompt {
  id: string;
  title: string;
  text: string;
}

export interface ByokSettings {
  providers: ProviderId[];
  models: ProviderModels;
  language: string;
  prompts: ByokPrompt[];
  keysMeta: ProviderKeysMeta;
  keyUpdatedAt: ProviderKeyUpdatedAt;
}

export interface SummaryCacheEntry {
  key: string;
  markdown: string;
  updatedAt: number;
}

export interface SummaryCacheStore {
  entries: SummaryCacheEntry[];
}

const DEFAULT_SETTINGS: ByokSettings = {
  providers: ['openai', 'anthropic', 'google'],
  models: {},
  language: 'en',
  prompts: [],
  keysMeta: {},
  keyUpdatedAt: {}
};

export const DEFAULT_PROMPT_ID = 'default';

export const DEFAULT_SUMMARY_PROMPT_TEMPLATE = `You are an **expert in summarizing video content**, skilled at extracting key information and generating **high-quality, well-structured summaries**.

Based on the provided Video Transcript, complete the following tasks:

**Task Description:**
Generate a professional, credible summary of the following content. The output must be strictly grounded in the source-no fabrication.

Formatting:
- Flexible structure:
  - Timeline table if chronological events exist
  - Markdown tables for quantitative data, comparisons, or definitions
  - Bulleted lists for clarity
- Only include content supported by the source; omit unsupported parts
- Bold key insights, terms, and conclusions
- Mark uncertain info as *Not specified/Uncertain*
- Bulleted lists should be plain text, without any timestamps or time ranges

Length: Ensure the response has a minimum of 800 words.

Tone: Use a default tone in your response.

Language: Keep the summary in the same language as the source transcript unless the prompt explicitly asks for a different language.

Do NOT include any separators (---) or additional text outside of the task results.

The Video Transcript:
{Transcript}`;

function buildDefaultPrompt(): ByokPrompt {
  return {
    id: DEFAULT_PROMPT_ID,
    title: 'Structured Summary',
    text: DEFAULT_SUMMARY_PROMPT_TEMPLATE
  };
}

function normalizeProviderOrder(value: unknown): ProviderId[] {
  if (!Array.isArray(value)) return [...DEFAULT_SETTINGS.providers];
  const seen = new Set<ProviderId>();
  const out: ProviderId[] = [];

  for (const item of value) {
    if (item === 'openai' || item === 'anthropic' || item === 'google') {
      if (!seen.has(item)) {
        seen.add(item);
        out.push(item);
      }
    }
  }

  return out.length ? out : [...DEFAULT_SETTINGS.providers];
}

function normalizeModels(value: unknown): ProviderModels {
  const src = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
  const models: ProviderModels = {};
  for (const provider of PROVIDERS) {
    const raw = src[provider];
    if (typeof raw === 'string' && raw.trim()) {
      models[provider] = raw.trim();
    }
  }
  return models;
}

function normalizeKeysMeta(value: unknown): ProviderKeysMeta {
  const src = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
  const out: ProviderKeysMeta = {};
  for (const provider of PROVIDERS) {
    out[provider] = Boolean(src[provider]);
  }
  return out;
}

function normalizePromptId(rawId: string, fallbackIndex: number): string {
  const cleaned = rawId.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');
  if (!cleaned) return `prompt-${fallbackIndex + 1}`;
  return cleaned;
}

function normalizePrompts(value: unknown, legacyCustomPrompt: string): ByokPrompt[] {
  const src = Array.isArray(value) ? value : [];
  const out: ByokPrompt[] = [];
  const usedIds = new Set<string>();
  let hasDefaultPrompt = false;

  for (let i = 0; i < src.length; i += 1) {
    const item = src[i];
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    let title = typeof rec.title === 'string' ? rec.title.trim() : '';
    const text = typeof rec.text === 'string' ? rec.text.trim() : '';
    if (!title || !text) continue;

    let id =
      typeof rec.id === 'string'
        ? normalizePromptId(rec.id, i)
        : normalizePromptId(title, i);
    if (id === DEFAULT_PROMPT_ID || title.toLowerCase() === 'default' || title.toLowerCase() === 'structured summary') {
      id = DEFAULT_PROMPT_ID;
      title = 'Structured Summary';
      hasDefaultPrompt = true;
    }
    if (usedIds.has(id)) {
      let suffix = 2;
      while (usedIds.has(`${id}-${suffix}`)) suffix += 1;
      id = `${id}-${suffix}`;
    }
    usedIds.add(id);

    out.push({
      id,
      title,
      text
    });
  }

  if (!out.length) {
    const migrated: ByokPrompt[] = [];
    const oldPrompt = legacyCustomPrompt.trim();
    if (oldPrompt) {
      migrated.push({
        id: 'legacy-custom',
        title: 'Imported Prompt',
        text: oldPrompt
      });
      usedIds.add('legacy-custom');
    }
    migrated.push(buildDefaultPrompt());
    return migrated;
  }

  if (!hasDefaultPrompt && !usedIds.has(DEFAULT_PROMPT_ID)) {
    out.push(buildDefaultPrompt());
  }

  return out;
}

function normalizeUpdatedAt(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const parsed = Date.parse(trimmed);
  if (Number.isNaN(parsed)) return null;
  return new Date(parsed).toISOString();
}

export async function getByokSettings(): Promise<ByokSettings> {
  const storage = chrome?.storage?.local;
  if (!storage) return { ...DEFAULT_SETTINGS };

  const updatedKeys = PROVIDERS.map((provider) => `${STORAGE_KEYS.keyUpdatedPrefix}${provider}`);
  const data = await storage.get([
    STORAGE_KEYS.providers,
    STORAGE_KEYS.models,
    STORAGE_KEYS.language,
    STORAGE_KEYS.prompts,
    STORAGE_KEYS.customPrompt,
    STORAGE_KEYS.keysMeta,
    ...updatedKeys
  ]);

  const providers = normalizeProviderOrder(data[STORAGE_KEYS.providers]);
  const models = normalizeModels(data[STORAGE_KEYS.models]);
  const keysMeta = normalizeKeysMeta(data[STORAGE_KEYS.keysMeta]);
  const language = typeof data[STORAGE_KEYS.language] === 'string' && data[STORAGE_KEYS.language].trim()
    ? data[STORAGE_KEYS.language].trim()
    : DEFAULT_SETTINGS.language;
  const legacyCustomPrompt = typeof data[STORAGE_KEYS.customPrompt] === 'string' ? data[STORAGE_KEYS.customPrompt] : '';
  const rawPrompts = data[STORAGE_KEYS.prompts];
  const prompts = normalizePrompts(rawPrompts, legacyCustomPrompt);
  if (JSON.stringify(rawPrompts) !== JSON.stringify(prompts)) {
    await storage.set({ [STORAGE_KEYS.prompts]: prompts });
  }

  const keyUpdatedAt: ProviderKeyUpdatedAt = {};
  for (const provider of PROVIDERS) {
    const normalized = normalizeUpdatedAt(data[`${STORAGE_KEYS.keyUpdatedPrefix}${provider}`]);
    if (normalized) keyUpdatedAt[provider] = normalized;
  }

  return { providers, models, language, prompts, keysMeta, keyUpdatedAt };
}

export async function setByokSettings(settings: ByokSettings): Promise<void> {
  const storage = chrome?.storage?.local;
  if (!storage) return;

  await storage.set({
    [STORAGE_KEYS.providers]: normalizeProviderOrder(settings.providers),
    [STORAGE_KEYS.models]: normalizeModels(settings.models),
    [STORAGE_KEYS.language]: settings.language.trim() || 'en',
    [STORAGE_KEYS.prompts]: normalizePrompts(settings.prompts, '')
  });
}

export async function getSummaryCacheStore(): Promise<SummaryCacheStore> {
  const storage = chrome?.storage?.local;
  if (!storage) return { entries: [] };
  const data = await storage.get([STORAGE_KEYS.summaryCache]);
  const raw = data[STORAGE_KEYS.summaryCache];
  if (!raw || typeof raw !== 'object' || !Array.isArray((raw as SummaryCacheStore).entries)) {
    return { entries: [] };
  }
  return {
    entries: (raw as SummaryCacheStore).entries
      .filter((entry) => entry && typeof entry.key === 'string' && typeof entry.markdown === 'string')
      .map((entry) => ({
        key: entry.key,
        markdown: entry.markdown,
        updatedAt: Number(entry.updatedAt || Date.now())
      }))
  };
}

export async function setSummaryCacheStore(store: SummaryCacheStore): Promise<void> {
  const storage = chrome?.storage?.local;
  if (!storage) return;
  await storage.set({ [STORAGE_KEYS.summaryCache]: store });
}

export function hasUsableProvider(settings: ByokSettings): boolean {
  return settings.providers.some((provider) => Boolean(settings.keysMeta[provider]));
}

export function hashString(input: string): string {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16);
}
