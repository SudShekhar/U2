import {
  ByokSettings,
  ByokPrompt,
  DEFAULT_PROMPT_ID,
  DEFAULT_SUMMARY_PROMPT_TEMPLATE,
  ProviderId,
  SummaryCacheEntry,
  getByokSettings,
  getSummaryCacheStore,
  hashString,
  setSummaryCacheStore
} from '../shared/byok.js';
import { getKeysMeta, getProviderKeyForRuntime, noteSuccessfulKeyUse } from './secure-keys.js';
import { U2_CONFIG } from '../shared/config.js';

export interface SummarizePayloadV2 {
  videoId: string;
  youtubeUrl: string;
  videoTitle?: string;
  transcript: string;
  language?: string;
  regen?: boolean;
  prompt?: Pick<ByokPrompt, 'id' | 'title' | 'text'>;
}

const DEFAULT_MODEL_BY_PROVIDER: Record<ProviderId, string> = {
  openai: 'gpt-4.1-mini',
  anthropic: 'claude-sonnet-4-5',
  google: 'gemini-2.5-flash'
};

function pseudoStream(text: string, onToken: (token: string) => void): void {
  const chunkSize = 120;
  for (let i = 0; i < text.length; i += chunkSize) {
    onToken(text.slice(i, i + chunkSize));
  }
}

function substituteTemplate(template: string, values: Record<string, string>): string {
  let output = template;
  for (const [key, value] of Object.entries(values)) {
    output = output.replaceAll(`{${key}}`, value);
  }
  return output;
}

export function buildSummaryPrompt(input: {
  transcript: string;
  languageHint: string;
  videoTitle?: string;
  promptText?: string;
}): string {
  const baseTemplate = input.promptText?.trim() ? input.promptText.trim() : DEFAULT_SUMMARY_PROMPT_TEMPLATE;
  const values = {
    Transcript: input.transcript,
    language: input.languageHint,
    videoTitle: input.videoTitle ?? ''
  };

  let prompt = substituteTemplate(baseTemplate, values);
  if (input.promptText?.trim() && !baseTemplate.includes('{Transcript}')) {
    prompt = `${prompt}\n\nThe Video Transcript:\n${input.transcript}`;
  }
  return prompt;
}

function buildCacheKey(payload: SummarizePayloadV2, language: string, providers: ProviderId[], promptText: string): string {
  const providerSig = providers.join(',');
  return [
    payload.videoId,
    language,
    hashString(payload.transcript),
    providerSig,
    hashString(promptText || '')
  ].join('::');
}

function resolvePromptFromPayload(payload: SummarizePayloadV2, settings: ByokSettings): ByokPrompt {
  const fromPayload = payload.prompt;
  if (fromPayload?.text?.trim()) {
    return {
      id: fromPayload.id || 'runtime-selected',
      title: fromPayload.title || 'Selected Prompt',
      text: fromPayload.text
    };
  }

  const fromSettings = settings.prompts[0];
  if (fromSettings?.text?.trim()) return fromSettings;

  return {
    id: DEFAULT_PROMPT_ID,
    title: 'Structured Summary',
    text: DEFAULT_SUMMARY_PROMPT_TEMPLATE
  };
}

async function getCachedSummary(cacheKey: string): Promise<string | null> {
  const store = await getSummaryCacheStore();
  const hit = store.entries.find((entry) => entry.key === cacheKey);
  return hit?.markdown ?? null;
}

async function putCachedSummary(cacheKey: string, markdown: string): Promise<void> {
  const MAX_ENTRIES = 50;
  const store = await getSummaryCacheStore();
  const nextEntries = store.entries.filter((entry) => entry.key !== cacheKey);
  nextEntries.unshift({ key: cacheKey, markdown, updatedAt: Date.now() });

  if (nextEntries.length > MAX_ENTRIES) {
    nextEntries.length = MAX_ENTRIES;
  }

  await setSummaryCacheStore({ entries: nextEntries });
}

function assertSecureEndpoint(url: string): void {
  if (!url.startsWith('https://')) {
    throw new Error('INSECURE_ENDPOINT');
  }
}

async function summarizeWithOpenAIStream(
  apiKey: string,
  modelId: string,
  prompt: string,
  signal: AbortSignal,
  onToken: (token: string) => void
): Promise<string> {
  const endpoint = U2_CONFIG.ENDPOINTS.OPENAI;
  assertSecureEndpoint(endpoint);
  const res = await fetch(endpoint, {
    method: 'POST',
    redirect: 'error',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer${' '}${apiKey}`
    },
    body: JSON.stringify({
      model: modelId,
      messages: [{ role: 'user', content: prompt }],
      temperature: 0.2,
      stream: true
    }),
    signal
  });

  if (!res.ok) {
    const textBody = await res.text();
    throw new Error(`OpenAI error ${res.status}: ${textBody}`);
  }
  if (!res.body) {
    throw new Error('OpenAI stream response body missing');
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let fullText = '';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;

    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line || !line.startsWith('data:')) continue;
      const payload = line.slice(5).trim();
      if (payload === '[DONE]') {
        reader.releaseLock();
        return fullText;
      }

      try {
        const json = JSON.parse(payload) as {
          choices?: Array<{ delta?: { content?: string } }>;
        };
        const token = json.choices?.[0]?.delta?.content ?? '';
        if (token) {
          fullText += token;
          onToken(token);
        }
      } catch {
        // Ignore malformed SSE frame.
      }
    }
  }

  reader.releaseLock();
  return fullText;
}

async function summarizeWithAnthropic(apiKey: string, modelId: string, prompt: string, signal: AbortSignal): Promise<string> {
  const endpoint = U2_CONFIG.ENDPOINTS.ANTHROPIC;
  assertSecureEndpoint(endpoint);
  const res = await fetch(endpoint, {
    method: 'POST',
    redirect: 'error',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01'
    },
    body: JSON.stringify({
      model: modelId,
      max_tokens: 4096,
      temperature: 0.2,
      messages: [{ role: 'user', content: prompt }]
    }),
    signal
  });

  const textBody = await res.text();
  if (!res.ok) {
    throw new Error(`Anthropic error ${res.status}: ${textBody}`);
  }

  const json = JSON.parse(textBody) as {
    content?: Array<{ type?: string; text?: string }>;
  };
  const out = (json.content ?? [])
    .filter((part) => part.type === 'text' && part.text)
    .map((part) => part.text)
    .join('\n');

  if (!out.trim()) throw new Error('Anthropic returned empty output');
  return out;
}

async function summarizeWithGemini(apiKey: string, modelId: string, prompt: string, signal: AbortSignal): Promise<string> {
  const url = `${U2_CONFIG.ENDPOINTS.GOOGLE}/${encodeURIComponent(modelId)}:generateContent?key=${encodeURIComponent(apiKey)}`;
  assertSecureEndpoint(url);
  const res = await fetch(url, {
    method: 'POST',
    redirect: 'error',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig: { temperature: 0.2 }
    }),
    signal
  });

  const textBody = await res.text();
  if (!res.ok) {
    throw new Error(`Gemini error ${res.status}: ${textBody}`);
  }

  const json = JSON.parse(textBody) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
  };
  const out = json.candidates?.[0]?.content?.parts?.map((part) => part.text ?? '').join('') ?? '';
  if (!out.trim()) throw new Error('Gemini returned empty output');
  return out;
}

async function summarizeWithProvider(
  provider: ProviderId,
  apiKey: string,
  modelId: string,
  prompt: string,
  signal: AbortSignal,
  onToken: (token: string) => void
): Promise<string> {
  if (provider === 'openai') {
    return summarizeWithOpenAIStream(apiKey, modelId, prompt, signal, onToken);
  }

  if (provider === 'anthropic') {
    const text = await summarizeWithAnthropic(apiKey, modelId, prompt, signal);
    pseudoStream(text, onToken);
    return text;
  }

  const text = await summarizeWithGemini(apiKey, modelId, prompt, signal);
  pseudoStream(text, onToken);
  return text;
}

export async function generateSummaryByok(
  payload: SummarizePayloadV2,
  onToken: (token: string) => void,
  signal: AbortSignal,
  onProvider?: (provider: ProviderId) => void
): Promise<string> {
  const settings = await getByokSettings();
  const keysMeta = await getKeysMeta();
  if (!settings.providers.some((provider) => Boolean(keysMeta[provider]))) {
    throw new Error('NO_KEYS_CONFIGURED');
  }

  const languageForCache = (payload.language || 'auto').toLowerCase();
  const selectedPrompt = resolvePromptFromPayload(payload, settings);
  const prompt = buildSummaryPrompt({
    transcript: payload.transcript,
    languageHint: 'same language as transcript',
    videoTitle: payload.videoTitle,
    promptText: selectedPrompt.text
  });

  const cacheKey = buildCacheKey(payload, languageForCache, settings.providers, selectedPrompt.text);
  if (!payload.regen) {
    const cached = await getCachedSummary(cacheKey);
    if (cached?.trim()) {
      pseudoStream(cached, onToken);
      return cached;
    }
  }

  const failures: string[] = [];
  for (const provider of settings.providers) {
    const providerConfigured = Boolean(keysMeta[provider]);
    const modelId = settings.models[provider] || DEFAULT_MODEL_BY_PROVIDER[provider];
    if (!providerConfigured) {
      failures.push(`${provider}: missing key`);
      continue;
    }

    let emittedTokens = false;
    try {
      const apiKey = await getProviderKeyForRuntime(provider);
      onProvider?.(provider);
      const text = await summarizeWithProvider(provider, apiKey, modelId, prompt, signal, (token) => {
        emittedTokens = true;
        onToken(token);
      });

      if (!text.trim()) {
        throw new Error('empty output');
      }

      await putCachedSummary(cacheKey, text);
      noteSuccessfulKeyUse();
      return text;
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      failures.push(`${provider}: ${reason}`);
      if (emittedTokens) {
        throw new Error(`STREAM_INTERRUPTED:${provider}:${reason}`);
      }
    }
  }

  throw new Error(`ALL_PROVIDERS_FAILED: ${failures.join(' | ')}`);
}

export async function streamCachedSummary(entry: SummaryCacheEntry, onToken: (token: string) => void): Promise<void> {
  pseudoStream(entry.markdown, onToken);
}
