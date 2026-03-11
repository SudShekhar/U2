import { ByokPrompt, ByokSettings, DEFAULT_PROMPT_ID, PROVIDERS, ProviderId, getByokSettings, setByokSettings } from '../shared/byok.js';
import { STATS_STORAGE_KEY, getStats } from '../shared/stats.js';
import { U2_CONFIG } from '../shared/config.js';

const onboardingBanner = document.getElementById('onboardingBanner') as HTMLDivElement;
const onboardingDismissBtn = document.getElementById('onboardingDismiss') as HTMLButtonElement;
const usageCard = document.getElementById('usageCard') as HTMLDivElement;
const usageVideos = document.getElementById('usageVideos') as HTMLDivElement;
const usageTranscripts = document.getElementById('usageTranscripts') as HTMLDivElement;
const usageMemberSince = document.getElementById('usageMemberSince') as HTMLDivElement;
const usageSuccessRate = document.getElementById('usageSuccessRate') as HTMLDivElement;
const usageResetLink = document.getElementById('usageResetLink') as HTMLButtonElement;
const usageResetConfirm = document.getElementById('usageResetConfirm') as HTMLSpanElement;
const usageResetYes = document.getElementById('usageResetYes') as HTMLButtonElement;
const usageResetCancel = document.getElementById('usageResetCancel') as HTMLButtonElement;
const providerRowsRoot = document.getElementById('providerRows') as HTMLDivElement;
const activeProviderRoot = document.getElementById('activeProvider') as HTMLDivElement;
const providerExpandBtn = document.getElementById('providerExpandToggle') as HTMLButtonElement;
const promptRowsRoot = document.getElementById('promptRows') as HTMLDivElement;
const addPromptBtn = document.getElementById('addPrompt') as HTMLButtonElement;
const promptModal = document.getElementById('promptModal') as HTMLDivElement;
const promptTitleInput = document.getElementById('promptTitleInput') as HTMLInputElement;
const promptTextInput = document.getElementById('promptTextInput') as HTMLTextAreaElement;
const promptVarTranscriptBtn = document.getElementById('promptVarTranscript') as HTMLButtonElement;
const promptVarVideoTitleBtn = document.getElementById('promptVarVideoTitle') as HTMLButtonElement;
const promptModalError = document.getElementById('promptModalError') as HTMLDivElement;
const promptModalCancelBtn = document.getElementById('promptModalCancel') as HTMLButtonElement;
const promptModalSubmitBtn = document.getElementById('promptModalSubmit') as HTMLButtonElement;
const saveBtn = document.getElementById('save') as HTMLButtonElement;
const statusEl = document.getElementById('status') as HTMLSpanElement;

const PROVIDER_LABELS: Record<ProviderId, string> = {
  openai: 'OpenAI',
  anthropic: 'Anthropic',
  google: 'Google'
};

const PROVIDER_KEY_URLS: Record<ProviderId, string> = {
  openai: U2_CONFIG.KEY_MANAGEMENT_URLS.OPENAI,
  anthropic: U2_CONFIG.KEY_MANAGEMENT_URLS.ANTHROPIC,
  google: U2_CONFIG.KEY_MANAGEMENT_URLS.GOOGLE
};

type ModelOption = { id: string; label: string; descriptor: string; recommended?: boolean };

const PROVIDER_MODELS: Record<ProviderId, ModelOption[]> = {
  openai: [
    { id: 'gpt-4.1-nano', label: 'GPT-4.1 Nano', descriptor: 'Fast · Most affordable' },
    { id: 'gpt-4.1-mini', label: 'GPT-4.1 Mini', descriptor: 'Balanced · Recommended', recommended: true },
    { id: 'gpt-4.1', label: 'GPT-4.1', descriptor: 'Best quality' }
  ],
  anthropic: [
    { id: 'claude-haiku-4-5', label: 'Claude Haiku 4.5', descriptor: 'Fast · Most affordable' },
    { id: 'claude-sonnet-4-5', label: 'Claude Sonnet 4.5', descriptor: 'Balanced · Recommended', recommended: true },
    { id: 'claude-opus-4-5', label: 'Claude Opus 4.5', descriptor: 'Best quality' }
  ],
  google: [
    { id: 'gemini-2.5-flash-lite', label: 'Gemini 2.5 Flash Lite', descriptor: 'Fast · Most affordable' },
    { id: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash', descriptor: 'Balanced · Recommended', recommended: true },
    { id: 'gemini-3.1-pro-preview', label: 'Gemini 3.1 Pro', descriptor: 'Best quality' }
  ]
};

const PROVIDERS_EXPANDED_KEY = 'u2_providers_expanded';
const ONBOARDING_DISMISSED_KEY = 'u2_onboarding_dismissed';

let current: ByokSettings | null = null;
let draggingProvider: ProviderId | null = null;
let draggingPromptId: string | null = null;
let promptIdSeq = 0;
let openPopoverId = '';
let deleteConfirmPromptId = '';
let openProviderPanelId = '';
const openSecurityDisclosureByProvider: Partial<Record<ProviderId, boolean>> = {};
const draftProviderKeys: Partial<Record<ProviderId, string>> = {};
const draftVisibility: Record<ProviderId, boolean> = {
  openai: false,
  anthropic: false,
  google: false
};

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function normalizeProviders(order: ProviderId[]): ProviderId[] {
  const seen = new Set<ProviderId>();
  const out: ProviderId[] = [];

  for (const provider of order) {
    if (PROVIDERS.includes(provider) && !seen.has(provider)) {
      seen.add(provider);
      out.push(provider);
    }
  }

  for (const provider of PROVIDERS) {
    if (!seen.has(provider)) out.push(provider);
  }

  return out;
}

function isDefaultPrompt(prompt: ByokPrompt): boolean {
  return prompt.id === DEFAULT_PROMPT_ID;
}

function isProtectedPrompt(prompt: ByokPrompt): boolean {
  return prompt.id === DEFAULT_PROMPT_ID || prompt.title.trim().toLowerCase() === 'structured summary';
}

function normalizePromptId(raw: string): string {
  const cleaned = raw.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');
  if (!cleaned) {
    promptIdSeq += 1;
    return `prompt-${promptIdSeq}`;
  }
  return cleaned;
}

function normalizePrompts(prompts: ByokPrompt[]): ByokPrompt[] {
  const out: ByokPrompt[] = [];
  const seenIds = new Set<string>();

  for (const prompt of prompts) {
    const title = prompt.title.trim();
    const text = prompt.text;
    if (!title || !text.trim()) continue;

    const defaultPrompt = isDefaultPrompt(prompt);
    let id = defaultPrompt ? DEFAULT_PROMPT_ID : normalizePromptId(prompt.id || title);
    if (seenIds.has(id)) {
      let suffix = 2;
      while (seenIds.has(`${id}-${suffix}`)) suffix += 1;
      id = `${id}-${suffix}`;
    }
    seenIds.add(id);
    out.push({ id, title, text });
  }

  return out;
}

function getPreferredModel(provider: ProviderId): string {
  const preferred = PROVIDER_MODELS[provider].find((model) => model.recommended);
  return preferred ? preferred.id : PROVIDER_MODELS[provider][0].id;
}

function isProviderConfigured(provider: ProviderId): boolean {
  if (!current) return false;
  return Boolean(current.keysMeta[provider]);
}

function getProviderExpanded(): boolean {
  const persisted = localStorage.getItem(PROVIDERS_EXPANDED_KEY);
  if (!current) return true;
  const anyConfigured = current.providers.some((provider) => isProviderConfigured(provider));
  if (!anyConfigured) return true;
  return persisted === '1';
}

function setProviderExpanded(next: boolean): void {
  localStorage.setItem(PROVIDERS_EXPANDED_KEY, next ? '1' : '0');
  renderProviderSection();
}

function formatMemberSince(isoDate: string | null): string {
  if (!isoDate) return '-';
  const parsed = new Date(isoDate);
  if (Number.isNaN(parsed.getTime())) return '-';
  return new Intl.DateTimeFormat(undefined, { month: 'short', year: 'numeric' }).format(parsed);
}

function formatKeyUpdatedAt(isoDate: string | undefined): string {
  if (!isoDate) return 'Never';
  const parsed = new Date(isoDate);
  if (Number.isNaN(parsed.getTime())) return 'Never';
  return new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric'
  }).format(parsed);
}

async function sendBackgroundMessage<T>(message: unknown): Promise<T> {
  const response = await chrome.runtime.sendMessage(message);
  if (!response?.ok) {
    throw new Error(response?.error || 'Background operation failed');
  }
  return response as T;
}

function showUsageResetLink(): void {
  usageResetLink.style.display = 'inline';
  usageResetConfirm.style.display = 'none';
}

function showUsageResetConfirm(): void {
  usageResetLink.style.display = 'none';
  usageResetConfirm.style.display = 'inline';
}

async function renderUsageStats(): Promise<void> {
  const stats = await getStats();
  if (stats.summaries_generated <= 0) {
    usageCard.style.display = 'none';
    showUsageResetLink();
    return;
  }

  const totalAttempts = stats.summaries_generated + stats.summaries_failed;
  const successRate = totalAttempts > 0 ? `${Math.round((stats.summaries_generated / totalAttempts) * 100)}%` : '—';

  usageVideos.textContent = String(stats.videos_seen.length);
  usageTranscripts.textContent = String(stats.transcripts_viewed);
  usageMemberSince.textContent = formatMemberSince(stats.first_used);
  usageSuccessRate.textContent = successRate;
  usageCard.style.display = 'block';
  showUsageResetLink();
}

function moveProvider(dragged: ProviderId, target: ProviderId): void {
  if (!current || dragged === target) return;

  const order = [...current.providers];
  const from = order.indexOf(dragged);
  const to = order.indexOf(target);
  if (from < 0 || to < 0 || from === to) return;

  order.splice(from, 1);
  order.splice(to, 0, dragged);
  current.providers = order;
  renderProviderSection();
}

function movePrompt(draggedId: string, targetId: string): void {
  if (!current || draggedId === targetId) return;

  const prompts = [...current.prompts];
  const from = prompts.findIndex((prompt) => prompt.id === draggedId);
  const to = prompts.findIndex((prompt) => prompt.id === targetId);
  if (from < 0 || to < 0 || from === to) return;

  const [dragged] = prompts.splice(from, 1);
  prompts.splice(to, 0, dragged);
  current.prompts = prompts;
  renderPromptRows();
}

function setPromptActive(promptId: string): void {
  if (!current || !current.prompts.length) return;
  if (current.prompts[0].id === promptId) return;

  const prompts = [...current.prompts];
  const idx = prompts.findIndex((item) => item.id === promptId);
  if (idx < 0) return;
  const [selected] = prompts.splice(idx, 1);
  prompts.unshift(selected);
  current.prompts = prompts;
  deleteConfirmPromptId = '';
  renderPromptRows();
}

function requestDeletePrompt(promptId: string): void {
  if (!current) return;
  const idx = current.prompts.findIndex((item) => item.id === promptId);
  if (idx < 0) return;
  const row = promptRowsRoot.querySelector(`.prompt-row[data-prompt-id="${CSS.escape(promptId)}"]`) as HTMLDivElement | null;
  if (row?.dataset.protected === 'true') return;
  if (isProtectedPrompt(current.prompts[idx])) return;
  if (idx === 0) {
    statusEl.textContent = 'Set another prompt as active before deleting this one.';
    window.setTimeout(() => {
      statusEl.textContent = '';
    }, 1800);
    return;
  }

  if (deleteConfirmPromptId === promptId) {
    current.prompts = current.prompts.filter((item) => item.id !== promptId);
    deleteConfirmPromptId = '';
    renderPromptRows();
    return;
  }

  deleteConfirmPromptId = promptId;
  renderPromptRows();
}

function closeAllPopovers(): void {
  openPopoverId = '';
  for (const el of Array.from(document.querySelectorAll<HTMLElement>('.key-popover'))) {
    el.classList.remove('is-open');
  }
}

function togglePopover(provider: ProviderId, popover: HTMLElement): void {
  if (openPopoverId === provider) {
    closeAllPopovers();
    return;
  }
  closeAllPopovers();
  openPopoverId = provider;
  popover.classList.add('is-open');
}

function toggleProviderPanel(provider: ProviderId): void {
  if (openProviderPanelId === provider) {
    openProviderPanelId = '';
    renderProviderSection();
    return;
  }
  openProviderPanelId = provider;
  renderProviderSection();
}

function toggleSecurityDisclosure(provider: ProviderId): void {
  openSecurityDisclosureByProvider[provider] = !openSecurityDisclosureByProvider[provider];
  renderProviderSection();
}

function createModelOption(option: ModelOption, selectedModel: string): HTMLOptionElement {
  const el = document.createElement('option');
  el.value = option.id;
  el.textContent = `${option.label} - ${option.descriptor}`;
  if (option.id === selectedModel) el.selected = true;
  return el;
}

function renderActiveProviderCard(): void {
  if (!current) return;
  const configured = current.providers.find((provider) => isProviderConfigured(provider));
  const provider = configured || current.providers[0];
  const modelId = current.models[provider] || getPreferredModel(provider);
  const modelMeta = PROVIDER_MODELS[provider].find((model) => model.id === modelId);
  const modelLabel = modelMeta ? `${modelMeta.label} - ${modelMeta.descriptor}` : modelId;

  activeProviderRoot.innerHTML = `
    <div class="active-provider-row">
      <div>
        <div class="active-provider-label">Active Provider</div>
        <div class="active-provider-name">${PROVIDER_LABELS[provider]}</div>
      </div>
      <div class="active-provider-model">${modelLabel}</div>
    </div>`;
}

function renderProviderRows(): void {
  if (!current) return;

  providerRowsRoot.innerHTML = '';
  for (const provider of current.providers) {
    const row = document.createElement('div');
    row.className = 'provider-card';
    row.draggable = true;
    row.dataset.provider = provider;

    row.addEventListener('dragstart', () => {
      draggingProvider = provider;
      row.classList.add('dragging');
    });
    row.addEventListener('dragend', () => {
      draggingProvider = null;
      row.classList.remove('dragging');
    });
    row.addEventListener('dragover', (event) => {
      event.preventDefault();
      if (!draggingProvider || draggingProvider === provider) return;
      moveProvider(draggingProvider, provider);
    });

    const drag = document.createElement('button');
    drag.type = 'button';
    drag.className = 'provider-card__drag';
    drag.title = 'Drag to set fallback order - U2 tries providers top to bottom if one fails.';
    drag.setAttribute('aria-label', 'Drag to set fallback order');
    drag.textContent = '⠿';

    const providerLabel = document.createElement('div');
    providerLabel.className = 'provider-card__name';
    providerLabel.textContent = PROVIDER_LABELS[provider];

    const modelSelect = document.createElement('select');
    modelSelect.className = 'provider-card__model';
    const selectedModel = current.models[provider] || getPreferredModel(provider);
    for (const model of PROVIDER_MODELS[provider]) {
      modelSelect.appendChild(createModelOption(model, selectedModel));
    }
    if (!PROVIDER_MODELS[provider].some((model) => model.id === selectedModel)) {
      const custom = document.createElement('option');
      custom.value = selectedModel;
      custom.textContent = `${selectedModel} ⚠`;
      custom.title = 'This model may be outdated. Consider selecting a current model.';
      custom.selected = true;
      modelSelect.appendChild(custom);
    }
    modelSelect.addEventListener('change', () => {
      if (!current) return;
      current.models[provider] = modelSelect.value;
      renderActiveProviderCard();
    });

    const isConfigured = Boolean(current.keysMeta[provider]);
    const statusPill = document.createElement('div');
    statusPill.className = `provider-card__status ${isConfigured ? 'is-configured' : 'is-empty'}`;
    statusPill.textContent = isConfigured ? '● Key saved' : '● No key';

    const manageBtn = document.createElement('button');
    manageBtn.type = 'button';
    manageBtn.className = 'provider-card__manage';
    const panelOpen = openProviderPanelId === provider;
    manageBtn.textContent = panelOpen ? 'Done ✓' : 'Manage key ›';
    manageBtn.setAttribute('aria-expanded', panelOpen ? 'true' : 'false');
    manageBtn.addEventListener('click', () => toggleProviderPanel(provider));

    const header = document.createElement('div');
    header.className = 'provider-card__header';
    header.appendChild(drag);
    header.appendChild(providerLabel);
    header.appendChild(modelSelect);
    header.appendChild(statusPill);
    header.appendChild(manageBtn);

    const panel = document.createElement('div');
    panel.className = `provider-card__panel ${panelOpen ? 'is-open' : ''}`;
    panel.setAttribute('aria-hidden', panelOpen ? 'false' : 'true');

    const panelInner = document.createElement('div');
    panelInner.className = 'provider-card__panel-inner';

    const keyLabel = document.createElement('label');
    keyLabel.className = 'provider-card__key-label';
    keyLabel.textContent = 'API Key';

    const keyInputRow = document.createElement('div');
    keyInputRow.className = 'provider-card__key-row';

    const keyInputWrap = document.createElement('div');
    keyInputWrap.className = 'provider-card__input-wrap';
    const keyInput = document.createElement('input');
    keyInput.type = draftVisibility[provider] ? 'text' : 'password';
    keyInput.className = 'provider-card__key-input';
    keyInput.setAttribute('autocomplete', 'off');
    keyInput.setAttribute('autocorrect', 'off');
    keyInput.setAttribute('spellcheck', 'false');
    keyInput.placeholder = 'Paste your API key here';
    keyInput.value = draftProviderKeys[provider] || '';
    keyInput.addEventListener('input', () => {
      draftProviderKeys[provider] = keyInput.value;
    });

    const toggleVisibilityBtn = document.createElement('button');
    toggleVisibilityBtn.type = 'button';
    toggleVisibilityBtn.className = 'provider-card__eye-toggle';
    toggleVisibilityBtn.innerHTML = `
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path d="M2 12C4.8 7.2 8.2 5 12 5C15.8 5 19.2 7.2 22 12C19.2 16.8 15.8 19 12 19C8.2 19 4.8 16.8 2 12Z" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"></path>
        <circle cx="12" cy="12" r="3" stroke="currentColor" stroke-width="1.7"></circle>
      </svg>`;
    toggleVisibilityBtn.setAttribute('aria-label', draftVisibility[provider] ? 'Hide key' : 'Show key');
    toggleVisibilityBtn.addEventListener('click', () => {
      draftVisibility[provider] = !draftVisibility[provider];
      renderProviderSection();
    });

    const updatedAtLabel = formatKeyUpdatedAt(current.keyUpdatedAt[provider]);
    const statusLine = document.createElement('div');
    statusLine.className = 'provider-card__status-line';
    statusLine.textContent = isConfigured ? `Last updated: ${updatedAtLabel}` : 'No key saved yet';

    const infoBtn = document.createElement('button');
    infoBtn.type = 'button';
    infoBtn.className = 'provider-card__info-btn';
    infoBtn.textContent = 'ⓘ';
    infoBtn.setAttribute('aria-label', `How to get ${PROVIDER_LABELS[provider]} API key`);

    const popover = document.createElement('div');
    popover.className = 'key-popover';
    popover.innerHTML = `
      <p>Don't have a key yet? Get one free:</p>
      <a href="${PROVIDER_KEY_URLS[provider]}" target="_blank" rel="noopener noreferrer">Get your ${PROVIDER_LABELS[provider]} API key →</a>`;

    infoBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      togglePopover(provider, popover);
    });

    const securityToggle = document.createElement('button');
    securityToggle.type = 'button';
    securityToggle.className = 'provider-card__security-toggle';
    const securityExpanded = Boolean(openSecurityDisclosureByProvider[provider]);
    securityToggle.textContent = securityExpanded ? 'Key security ∧' : 'Key security ›';
    securityToggle.addEventListener('click', () => toggleSecurityDisclosure(provider));

    const securityBody = document.createElement('div');
    securityBody.className = `provider-card__security-body ${securityExpanded ? 'is-open' : ''}`;
    securityBody.innerHTML = `
      <p>🔒 Your key is encrypted and stored locally on this device.<br/>It is never sent to U2 servers.</p>
      <p>If you suspect your key was compromised:</p>
      <a href="${PROVIDER_KEY_URLS[provider]}" target="_blank" rel="noopener noreferrer">Revoke key at ${PROVIDER_LABELS[provider]} →</a>`;

    keyInputWrap.appendChild(keyInput);
    keyInputWrap.appendChild(toggleVisibilityBtn);

    keyInputRow.appendChild(keyInputWrap);
    keyInputRow.appendChild(infoBtn);
    keyInputRow.appendChild(popover);

    panelInner.appendChild(keyLabel);
    panelInner.appendChild(keyInputRow);
    panelInner.appendChild(statusLine);
    panelInner.appendChild(securityToggle);
    panelInner.appendChild(securityBody);
    panel.appendChild(panelInner);

    row.appendChild(header);
    row.appendChild(panel);
    providerRowsRoot.appendChild(row);
  }
}

function renderProviderSection(): void {
  if (!current) return;
  const expanded = getProviderExpanded();
  renderActiveProviderCard();
  activeProviderRoot.style.display = expanded ? 'none' : 'block';
  providerRowsRoot.style.display = expanded ? 'grid' : 'none';
  providerExpandBtn.textContent = expanded
    ? 'Hide fallback providers'
    : 'Add fallback providers or change order ›';
  providerExpandBtn.setAttribute('aria-expanded', expanded ? 'true' : 'false');
  if (expanded) renderProviderRows();
}

function renderOnboarding(): void {
  if (!current) return;
  const anyKey = current.providers.some((provider) => Boolean(current?.keysMeta[provider]));
  const dismissed = localStorage.getItem(ONBOARDING_DISMISSED_KEY) === '1';
  onboardingBanner.style.display = anyKey || dismissed ? 'none' : 'flex';
}

function renderPromptRows(): void {
  if (!current) return;

  promptRowsRoot.innerHTML = '';
  for (let index = 0; index < current.prompts.length; index += 1) {
    const prompt = current.prompts[index];
    const row = document.createElement('div');
    row.className = 'prompt-row';
    row.draggable = true;
    row.dataset.promptId = prompt.id;
    row.dataset.protected = isProtectedPrompt(prompt) ? 'true' : 'false';

    row.addEventListener('dragstart', () => {
      draggingPromptId = prompt.id;
      row.classList.add('dragging');
    });
    row.addEventListener('dragend', () => {
      draggingPromptId = null;
      row.classList.remove('dragging');
    });
    row.addEventListener('dragover', (event) => {
      event.preventDefault();
      if (!draggingPromptId || draggingPromptId === prompt.id) return;
      movePrompt(draggingPromptId, prompt.id);
    });

    const drag = document.createElement('button');
    drag.type = 'button';
    drag.className = 'drag';
    drag.title = 'Drag to reorder — the top prompt is used by default.';
    drag.textContent = '⠿';

    const titleCell = document.createElement('div');
    titleCell.className = 'prompt-title';
    titleCell.textContent = prompt.title;
    if (index === 0) {
      const defaultBadge = document.createElement('span');
      defaultBadge.className = 'badge';
      defaultBadge.textContent = '● Active';
      titleCell.appendChild(defaultBadge);
    }

    const textCell = document.createElement('div');
    textCell.className = 'prompt-text';
    if (isDefaultPrompt(prompt)) {
      const hiddenText = document.createElement('span');
      hiddenText.className = 'prompt-text--hidden';
      hiddenText.textContent = '';
      textCell.appendChild(hiddenText);
    } else {
      const textInput = document.createElement('textarea');
      textInput.value = prompt.text;
      textInput.rows = 4;
      textInput.addEventListener('input', () => {
        if (!current) return;
        const next = textInput.value;
        current.prompts = current.prompts.map((item) => (item.id === prompt.id ? { ...item, text: next } : item));
      });
      textCell.appendChild(textInput);
    }

    const actions = document.createElement('div');
    actions.className = 'prompt-actions';
    if (index !== 0) {
      const setActiveBtn = document.createElement('button');
      setActiveBtn.type = 'button';
      setActiveBtn.className = 'set-active-btn';
      setActiveBtn.textContent = 'Set as Active';
      setActiveBtn.addEventListener('click', () => setPromptActive(prompt.id));

      actions.appendChild(setActiveBtn);
      if (!isProtectedPrompt(prompt)) {
        const deleteBtn = document.createElement('button');
        deleteBtn.type = 'button';
        deleteBtn.className = 'delete-btn';
        deleteBtn.textContent = deleteConfirmPromptId === prompt.id ? 'Sure? ✕' : '✕ Delete';
        deleteBtn.addEventListener('click', () => requestDeletePrompt(prompt.id));
        actions.appendChild(deleteBtn);
      }
    }

    row.appendChild(drag);
    row.appendChild(titleCell);
    row.appendChild(textCell);
    row.appendChild(actions);
    promptRowsRoot.appendChild(row);
  }
}

function populateForm(settings: ByokSettings): void {
  current = {
    providers: normalizeProviders(settings.providers),
    models: { ...settings.models },
    language: settings.language || 'en',
    prompts: normalizePrompts(settings.prompts),
    keysMeta: { ...settings.keysMeta },
    keyUpdatedAt: { ...settings.keyUpdatedAt }
  };

  renderProviderSection();
  renderOnboarding();
  renderPromptRows();
}

function collectForm(): ByokSettings {
  if (!current) {
    return {
      providers: [...PROVIDERS],
      models: {},
      language: 'en',
      prompts: [],
      keysMeta: {},
      keyUpdatedAt: {}
    };
  }

  return {
    providers: normalizeProviders(current.providers),
    models: { ...current.models },
    language: current.language || 'en',
    prompts: normalizePrompts(current.prompts),
    keysMeta: { ...current.keysMeta },
    keyUpdatedAt: { ...current.keyUpdatedAt }
  };
}

function closeAddPromptModal(): void {
  promptModal.classList.remove('is-open');
  promptModal.setAttribute('aria-hidden', 'true');
  promptTitleInput.value = '';
  promptTextInput.value = '';
  promptModalError.textContent = '';
}

function openAddPromptModal(): void {
  promptModal.classList.add('is-open');
  promptModal.setAttribute('aria-hidden', 'false');
  promptModalError.textContent = '';
  window.setTimeout(() => promptTitleInput.focus(), 0);
}

function insertPromptVariable(token: string): void {
  const start = promptTextInput.selectionStart ?? promptTextInput.value.length;
  const end = promptTextInput.selectionEnd ?? promptTextInput.value.length;
  const before = promptTextInput.value.slice(0, start);
  const after = promptTextInput.value.slice(end);
  promptTextInput.value = `${before}${token}${after}`;
  const nextPos = start + token.length;
  promptTextInput.focus();
  promptTextInput.setSelectionRange(nextPos, nextPos);
}

function submitAddPrompt(): void {
  if (!current) return;

  const title = promptTitleInput.value.trim();
  const text = promptTextInput.value.trim();
  if (!title) {
    promptModalError.textContent = 'Prompt title is required.';
    promptTitleInput.focus();
    return;
  }
  if (!text) {
    promptModalError.textContent = 'Prompt text is required.';
    promptTextInput.focus();
    return;
  }

  promptModalError.textContent = '';

  const id = normalizePromptId(title);
  current.prompts.push({ id, title, text });
  renderPromptRows();
  closeAddPromptModal();
}

async function init(): Promise<void> {
  await renderUsageStats();
  const settings = await getByokSettings();
  populateForm(settings);
}

addPromptBtn.addEventListener('click', () => openAddPromptModal());
onboardingDismissBtn.addEventListener('click', () => {
  localStorage.setItem(ONBOARDING_DISMISSED_KEY, '1');
  renderOnboarding();
});
providerExpandBtn.addEventListener('click', () => setProviderExpanded(!getProviderExpanded()));
promptVarTranscriptBtn.addEventListener('click', () => insertPromptVariable('{Transcript}'));
promptVarVideoTitleBtn.addEventListener('click', () => insertPromptVariable('{videoTitle}'));
promptModalCancelBtn.addEventListener('click', () => closeAddPromptModal());
promptModalSubmitBtn.addEventListener('click', () => submitAddPrompt());
promptModal.addEventListener('click', (event) => {
  if (event.target === promptModal) closeAddPromptModal();
});
promptTitleInput.addEventListener('keydown', (event) => {
  if (event.key === 'Enter') {
    event.preventDefault();
    submitAddPrompt();
  }
});
usageResetLink.addEventListener('click', () => showUsageResetConfirm());
usageResetCancel.addEventListener('click', () => showUsageResetLink());
usageResetYes.addEventListener('click', async () => {
  await chrome.storage.local.remove(STATS_STORAGE_KEY);
  window.location.reload();
});
document.addEventListener('click', (event) => {
  const target = event.target as HTMLElement;
  if (!target.closest('.provider-card__info-btn') && !target.closest('.key-popover')) {
    closeAllPopovers();
  }
  if (!target.closest('.delete-btn')) {
    if (deleteConfirmPromptId) {
      deleteConfirmPromptId = '';
      renderPromptRows();
    }
  }
});
document.addEventListener('keydown', (event) => {
  if (promptModal.classList.contains('is-open') && event.key === 'Escape') closeAddPromptModal();
});

saveBtn.addEventListener('click', async () => {
  try {
    const next = collectForm();
    await setByokSettings(next);

    for (const provider of PROVIDERS) {
      const rawKey = draftProviderKeys[provider] || '';
      const normalized = rawKey.trim();
      if (!normalized) continue;
      await sendBackgroundMessage({ type: 'u2.keys.set', provider, key: normalized });
      draftProviderKeys[provider] = '';
    }

    const settings = await getByokSettings();
    populateForm(settings);
    statusEl.textContent = 'Saved';
  } catch (err) {
    statusEl.textContent = err instanceof Error ? err.message : 'Failed to save';
  }
  window.setTimeout(() => {
    statusEl.textContent = '';
  }, 1800);
});

init();
