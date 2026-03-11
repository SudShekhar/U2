const KEY = 'u2:summaries:v1';
const TOKEN_KEY = 'u2:token';

export function getSavedSummariesRaw(): string | null {
  return window.localStorage.getItem(KEY);
}

export function setSavedSummariesRaw(payload: string): void {
  window.localStorage.setItem(KEY, payload);
}

export async function getAuthToken(): Promise<string | null> {
  if (chrome?.storage?.local) {
    const data = await chrome.storage.local.get(['token', TOKEN_KEY]);
    return data.token || data[TOKEN_KEY] || null;
  }
  return window.localStorage.getItem(TOKEN_KEY);
}

export async function setAuthToken(token: string) {
  if (chrome?.storage?.local) {
    await chrome.storage.local.set({ token, [TOKEN_KEY]: token });
  } else {
    window.localStorage.setItem(TOKEN_KEY, token);
  }
}
