// Per-device storage. Every key is prefixed because all GitHub Pages sites
// on one account share the same origin (username.github.io).
const PREFIX = 'link-journal:';

export function readJson(key, fallback) {
  try {
    const raw = localStorage.getItem(PREFIX + key);
    return raw == null ? fallback : JSON.parse(raw);
  } catch {
    return fallback;
  }
}

export function writeJson(key, value) {
  try {
    localStorage.setItem(PREFIX + key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

export function remove(key) {
  try {
    localStorage.removeItem(PREFIX + key);
  } catch {
    // storage unavailable; nothing to remove
  }
}

export const DEFAULT_SETTINGS = Object.freeze({
  provider: 'claude',
  claudeKey: '',
  claudeModel: 'claude-haiku-5-5',
  geminiKey: '',
  model: 'gemini-2.5-flash',
  owner: '',
  repo: '',
  branch: 'main',
  path: 'links.json',
  token: '',
});

export function loadSettings() {
  return { ...DEFAULT_SETTINGS, ...readJson('settings', {}) };
}

export function saveSettings(settings) {
  const clean = { ...DEFAULT_SETTINGS };
  for (const key of Object.keys(DEFAULT_SETTINGS)) {
    const value = settings[key];
    if (typeof value === 'string') clean[key] = value.trim() || DEFAULT_SETTINGS[key];
  }
  // Allow a full "owner/repo" pasted into the repo field.
  if (clean.repo.includes('/')) {
    const [owner, repo] = clean.repo.split('/').filter(Boolean).slice(-2);
    if (owner && repo) {
      clean.owner = clean.owner || owner;
      clean.repo = repo;
    }
  }
  writeJson('settings', clean);
  return clean;
}

export function syncConfigured(settings) {
  return Boolean(settings.owner && settings.repo && settings.token);
}
