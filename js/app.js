import { normalizeUrl, urlKey, domainOf, extractUrl, cleanTags } from './codec.js';
import { loadSettings, saveSettings, syncConfigured, remove as removeStored } from './storage.js';
import { providerFor, AiError } from './ai.js';
import { checkConnection, SyncError } from './github.js';
import * as store from './store.js';
import { registerAgentTools } from './webmcp.js';

const $ = (selector, root = document) => root.querySelector(selector);

const SETTING_FIELDS = ['provider', 'claudeKey', 'claudeModel', 'geminiKey', 'model', 'owner', 'repo', 'branch', 'path', 'token'];
/** True when the chosen AI service has a key on this device. */
const aiReady = (s) => providerFor(s).hasKey(s);
const aiName = (s) => providerFor(s).label;

let settings = loadSettings();
store.init(settings);

const filters = { q: '', tag: '', status: '', sort: 'newest' };
const summarizing = new Set(); // link ids with a summary request in flight
const summaryQueue = [];
let summaryRunning = false;

const els = {
  addForm: $('#add-form'),
  addUrl: $('#add-url'),
  addWhy: $('#add-why'),
  addFeedback: $('#add-feedback'),
  list: $('#links'),
  count: $('#links-count'),
  empty: $('#empty-state'),
  filterQ: $('#filter-q'),
  filterTag: $('#filter-tag'),
  filterStatus: $('#filter-status'),
  filterSort: $('#filter-sort'),
  syncStatus: $('#sync-status'),
  syncNow: $('#sync-now'),
  template: $('#card-template'),
  settingsDialog: $('#settings-dialog'),
  settingsForm: $('#settings-form'),
  editDialog: $('#edit-dialog'),
  editForm: $('#edit-form'),
  deleteDialog: $('#delete-dialog'),
  toasts: $('#toasts'),
  announcer: $('#announcer'),
};

/* ---------- Dates ---------- */

const dateFmt = new Intl.DateTimeFormat('en', { dateStyle: 'medium' });
const fullFmt = new Intl.DateTimeFormat('en', { dateStyle: 'full', timeStyle: 'short' });
const relFmt = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });

function friendlyDate(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.valueOf())) return '';
  const days = Math.round((startOfDay(date) - startOfDay(new Date())) / 86400000);
  if (days === 0) return 'Today';
  if (days === -1) return 'Yesterday';
  if (days > -7) return relFmt.format(days, 'day');
  return dateFmt.format(date);
}

/** "today", "yesterday", "3 days ago" or "on Dec 1, 2026", to follow a verb. */
function phraseDate(iso) {
  const text = friendlyDate(iso);
  if (/^(Today|Yesterday)$/.test(text) || /ago$/.test(text)) return text.toLowerCase();
  return `on ${text}`;
}

function startOfDay(date) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).valueOf();
}

/* ---------- Rendering ---------- */

function visibleLinks() {
  const q = filters.q.trim().toLowerCase();
  let list = store.links();
  if (filters.tag) list = list.filter((link) => link.tags?.includes(filters.tag));
  if (filters.status) list = list.filter((link) => (link.status ?? 'to-read') === filters.status);
  if (q) {
    list = list.filter((link) =>
      [link.title, link.url, link.why, link.summary, ...(link.tags ?? [])]
        .filter(Boolean)
        .some((text) => text.toLowerCase().includes(q)),
    );
  }
  if (filters.sort === 'oldest') list = list.toReversed();
  return list;
}

function render() {
  const all = store.links();
  const list = visibleLinks();
  const pending = store.pendingIds();

  // Reuse existing cards by id so focus and open selects survive re-renders.
  const existing = new Map([...els.list.children].map((li) => [li.dataset.id, li]));
  const fragment = document.createDocumentFragment();
  for (const link of list) {
    const li = existing.get(link.id) ?? els.template.content.firstElementChild.cloneNode(true);
    fillCard(li, link, pending.has(link.id));
    existing.delete(link.id);
    fragment.append(li);
  }
  const focused = document.activeElement;
  for (const li of existing.values()) li.remove();
  els.list.append(fragment);
  if (focused && document.contains(focused) && focused !== document.activeElement) focused.focus({ preventScroll: true });

  els.count.textContent = all.length ? `(${list.length === all.length ? all.length : `${list.length} of ${all.length}`})` : '';
  els.empty.hidden = list.length > 0;
  if (!all.length) {
    els.empty.textContent = 'No links yet. Paste one above, add a few words on why, and it will show up here with a summary and tags.';
  } else if (!list.length) {
    els.empty.textContent = 'No links match these filters.';
  }
  renderTagOptions(all);
  renderSyncStatus();
}

function fillCard(li, link, unsynced) {
  li.dataset.id = link.id;
  const card = $('.card', li);
  const status = link.status ?? 'to-read';
  card.dataset.status = status;
  card.dataset.summary = summarizing.has(link.id) ? 'working' : (link.summaryStatus ?? 'pending');
  card.setAttribute('aria-busy', String(summarizing.has(link.id)));

  const titleId = `title-${link.id}`;
  const anchor = $('.card-link', li);
  anchor.id = titleId;
  anchor.href = /^https?:/i.test(link.url) ? link.url : '#';
  anchor.textContent = link.title || domainOf(link.url) || link.url;
  card.setAttribute('aria-labelledby', titleId);

  $('.domain', li).textContent = domainOf(link.url);
  const time = $('.saved-at', li);
  time.dateTime = link.savedAt;
  time.textContent = `Saved ${phraseDate(link.savedAt)}`;
  time.title = fullFmt.format(new Date(link.savedAt));
  $('.unsynced-badge', li).hidden = !unsynced;

  const why = $('.why', li);
  why.hidden = !link.why;
  $('.why-text', li).textContent = link.why ?? '';

  const summary = $('.summary', li);
  summary.textContent = summaryText(link);
  summary.classList.toggle('summary-note', card.dataset.summary !== 'done');

  const tags = $('.tags', li);
  tags.replaceChildren(
    ...(link.tags ?? []).map((tag) => {
      const item = document.createElement('li');
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'tag';
      button.dataset.tag = tag;
      button.textContent = tag;
      button.setAttribute('aria-pressed', String(filters.tag === tag));
      button.setAttribute('aria-label', `Show only links tagged ${tag}`);
      item.append(button);
      return item;
    }),
  );
  tags.hidden = !(link.tags?.length);

  const select = $('.status-select', li);
  if (document.activeElement !== select) select.value = status;

  const again = $('[data-action="summarize"]', li);
  again.hidden = summarizing.has(link.id);
  again.textContent = link.summaryStatus === 'done' ? 'Summarize again' : 'Summarize';
}

function summaryText(link) {
  if (summarizing.has(link.id)) return 'Reading the page and writing a summary…';
  switch (link.summaryStatus) {
    case 'done':
      return link.summary || 'No summary.';
    case 'unreadable':
      return "Couldn't read this page (it may need a login or block automated readers). Your note is saved; add a summary yourself with Edit.";
    case 'needs-key':
      return `No summary yet: add a ${aiName(settings)} API key in Settings, then use Summarize.`;
    case 'error':
      return `No summary yet. ${link.summaryError || 'Something went wrong.'}`;
    default:
      return 'Summary waiting…';
  }
}

function renderTagOptions(all) {
  const counts = new Map();
  for (const link of all) for (const tag of link.tags ?? []) counts.set(tag, (counts.get(tag) ?? 0) + 1);
  const tags = [...counts.entries()].toSorted((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const options = [new Option('All tags', '')];
  for (const [tag, n] of tags) options.push(new Option(`${tag} (${n})`, tag));
  if (filters.tag && !counts.has(filters.tag)) options.push(new Option(filters.tag, filters.tag));
  const signature = options.map((o) => `${o.value}:${o.text}`).join('|');
  if (els.filterTag.dataset.signature !== signature) {
    els.filterTag.replaceChildren(...options);
    els.filterTag.dataset.signature = signature;
  }
  els.filterTag.value = filters.tag;
}

function renderSyncStatus() {
  const s = store.syncState();
  let text;
  let stateName = s.phase;
  if (!s.configured) {
    text = 'Saved on this device only';
    stateName = 'local';
  } else if (s.phase === 'syncing') {
    text = 'Syncing…';
  } else if (s.phase === 'error') {
    text = s.error;
  } else if (s.pending) {
    text = `${s.pending} change${s.pending === 1 ? '' : 's'} waiting to sync`;
    stateName = 'pending';
  } else if (s.at) {
    text = friendlyDate(s.at) === 'Today'
      ? `Synced at ${new Intl.DateTimeFormat('en', { timeStyle: 'short' }).format(new Date(s.at))}`
      : `Synced ${phraseDate(s.at)}`;
    stateName = 'synced';
  } else {
    text = 'Not synced yet';
  }
  els.syncStatus.textContent = text;
  els.syncStatus.dataset.state = stateName;
  els.syncNow.hidden = !s.configured;
  els.syncNow.disabled = s.phase === 'syncing';
}

/* ---------- Notifications ---------- */

function announce(message) {
  if (typeof document.ariaNotify === 'function') {
    document.ariaNotify(message);
  } else {
    els.announcer.textContent = '';
    requestAnimationFrame(() => { els.announcer.textContent = message; });
  }
}

function toast(message, { tone = 'info', timeout = 5000 } = {}) {
  if ([...document.querySelectorAll('dialog')].some((d) => d.open)) {
    announce(message);
    return;
  }
  const el = document.createElement('div');
  el.className = `toast toast-${tone}`;
  const supportsPopover = 'popover' in HTMLElement.prototype;
  if (supportsPopover) el.popover = 'manual';
  const text = document.createElement('p');
  text.textContent = message;
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'toast-close';
  close.setAttribute('aria-label', 'Dismiss notification');
  close.textContent = '×';
  close.addEventListener('click', () => dismiss(true));
  el.append(text, close);
  els.toasts.append(el);
  if (supportsPopover) el.showPopover();
  layoutToasts();
  announce(message);

  let timer = setTimeout(tryAutoDismiss, timeout);
  function tryAutoDismiss() {
    if (el.contains(document.activeElement)) {
      timer = setTimeout(tryAutoDismiss, 2000);
      return;
    }
    dismiss(false);
  }
  function dismiss(byUser) {
    clearTimeout(timer);
    const hadFocus = el.contains(document.activeElement);
    if (supportsPopover && el.matches(':popover-open')) el.hidePopover();
    el.remove();
    layoutToasts();
    if (byUser && hadFocus) {
      const next = els.toasts.querySelector('.toast-close');
      (next ?? els.addUrl).focus();
    }
  }
}

function layoutToasts() {
  // Popovers live in the top layer, so stack them by hand.
  let offset = 0;
  for (const el of [...els.toasts.children].toReversed()) {
    el.style.setProperty('--toast-offset', `${offset}px`);
    offset += el.offsetHeight + 8;
  }
}

/* ---------- Saving and summarizing ---------- */

function newId() {
  return crypto.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function addLink({ url, why = '' }) {
  const href = normalizeUrl(url);
  if (!href) return { error: 'invalid' };
  const key = urlKey(href);
  const existing = store.links().find((link) => urlKey(link.url) === key);
  if (existing) return { duplicate: existing };

  const now = new Date().toISOString();
  const link = store.upsert({
    id: newId(),
    url: href,
    title: '',
    why: why.trim(),
    summary: '',
    tags: [],
    status: 'to-read',
    savedAt: now,
    summaryStatus: 'pending',
    summaryError: '',
  });
  queueSummary(link.id);
  return { link };
}

function queueSummary(id) {
  if (summarizing.has(id) || summaryQueue.includes(id)) return;
  summaryQueue.push(id);
  runSummaryQueue();
}

async function runSummaryQueue() {
  if (summaryRunning) return;
  summaryRunning = true;
  try {
    while (summaryQueue.length) {
      const id = summaryQueue.shift();
      if (!store.getLink(id)) continue;
      await summarize(id);
    }
  } finally {
    summaryRunning = false;
  }
}

async function summarize(id) {
  const link = store.getLink(id);
  if (!link) return;
  if (!aiReady(settings)) {
    store.upsert({ ...link, summaryStatus: 'needs-key', summaryError: '' });
    return;
  }
  summarizing.add(id);
  render();
  const knownTags = [...new Set(store.links().flatMap((l) => l.tags ?? []))];
  let patch;
  try {
    const result = await providerFor(settings).summarize({ url: link.url, why: link.why, knownTags }, settings);
    patch = result.readable
      ? { title: result.title || link.title, summary: result.summary, tags: mergeTags(link.tags, result.tags), summaryStatus: 'done', summaryError: '', model: result.model }
      // The page wasn't read, so a title or tags from the model would be guesses: keep none.
      : { summaryStatus: 'unreadable', summaryError: '', model: result.model };
  } catch (error) {
    const message = error instanceof AiError ? error.message : `Unexpected error: ${error?.message ?? error}`;
    patch = { summaryStatus: error?.needsKey ? 'needs-key' : 'error', summaryError: message };
  } finally {
    summarizing.delete(id);
  }
  const latest = store.getLink(id);
  if (latest) store.upsert({ ...latest, ...patch });
}

function mergeTags(current = [], incoming = []) {
  return cleanTags([...current, ...incoming]);
}

/* ---------- Add form ---------- */

function wireValidationAria(input) {
  // Mirror :user-invalid into aria-invalid and describe the error only while it shows.
  const errorId = input.dataset.error;
  const base = (input.getAttribute('aria-describedby') ?? '').split(' ').filter((id) => id && id !== errorId);
  const update = () => {
    const invalid = input.matches(':user-invalid') || input.dataset.forceInvalid === 'true';
    input.setAttribute('aria-invalid', String(invalid));
    const ids = invalid ? [...base, errorId] : base;
    if (ids.length) input.setAttribute('aria-describedby', ids.join(' '));
    else input.removeAttribute('aria-describedby');
  };
  input.addEventListener('input', () => {
    delete input.dataset.forceInvalid;
    input.closest('.field')?.classList.remove('is-invalid');
    update();
  });
  for (const type of ['blur', 'change', 'invalid']) input.addEventListener(type, () => queueMicrotask(update));
  return update;
}

const refreshUrlAria = wireValidationAria(els.addUrl);

els.addUrl.addEventListener('paste', (event) => {
  // Shared text often wraps the link in a sentence: keep just the link.
  const pasted = event.clipboardData?.getData('text') ?? '';
  const url = extractUrl(pasted);
  if (url && url !== pasted.trim()) {
    event.preventDefault();
    els.addUrl.value = url;
    els.addUrl.dispatchEvent(new Event('input', { bubbles: true }));
  }
});

els.addForm.addEventListener('submit', (event) => {
  event.preventDefault();
  els.addFeedback.replaceChildren();
  const result = addLink({ url: els.addUrl.value, why: els.addWhy.value });
  if (result.error) {
    els.addUrl.dataset.forceInvalid = 'true';
    els.addUrl.closest('.field').classList.add('is-invalid');
    refreshUrlAria();
    els.addUrl.focus();
    return;
  }
  if (result.duplicate) {
    showDuplicate(result.duplicate);
    return;
  }
  els.addForm.reset();
  els.addUrl.closest('.field').classList.remove('is-invalid');
  refreshUrlAria();
  els.addFeedback.textContent = aiReady(settings) ? 'Saved. Summary on its way.' : `Saved. Add a ${aiName(settings)} key in Settings to get summaries.`;
  setTimeout(() => { els.addFeedback.textContent = ''; }, 6000);
});

function showDuplicate(link) {
  const text = document.createTextNode(`You already saved this ${phraseDate(link.savedAt)}. `);
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'link-button';
  button.textContent = 'Show it';
  button.addEventListener('click', () => {
    Object.assign(filters, { q: '', tag: '', status: '' });
    els.filterQ.value = '';
    els.filterStatus.value = '';
    render();
    const anchor = document.getElementById(`title-${link.id}`);
    anchor?.closest('.card')?.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'center' });
    anchor?.focus({ preventScroll: true });
  });
  els.addFeedback.replaceChildren(text, button);
}

/* ---------- Filters ---------- */

let searchTimer = 0;
els.filterQ.addEventListener('input', () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    filters.q = els.filterQ.value;
    render();
  }, 120);
});
els.filterTag.addEventListener('change', () => { filters.tag = els.filterTag.value; render(); });
els.filterStatus.addEventListener('change', () => { filters.status = els.filterStatus.value; render(); });
els.filterSort.addEventListener('change', () => { filters.sort = els.filterSort.value; render(); });

/* ---------- Card actions ---------- */

els.list.addEventListener('click', (event) => {
  const target = event.target.closest('button');
  if (!target) return;
  const id = target.closest('li[data-id]')?.dataset.id;
  if (target.dataset.tag) {
    filters.tag = filters.tag === target.dataset.tag ? '' : target.dataset.tag;
    render();
    announce(filters.tag ? `Showing links tagged ${filters.tag}` : 'Showing all tags');
    return;
  }
  if (!id) return;
  switch (target.dataset.action) {
    case 'summarize':
      queueSummary(id);
      break;
    case 'edit':
      openEdit(id, target);
      break;
    case 'delete':
      openDelete(id, target);
      break;
  }
});

els.list.addEventListener('change', (event) => {
  if (!event.target.matches('.status-select')) return;
  const id = event.target.closest('li[data-id]')?.dataset.id;
  const link = store.getLink(id);
  if (link) store.upsert({ ...link, status: event.target.value });
});

/* ---------- Dialogs ---------- */

for (const dialog of document.querySelectorAll('dialog')) {
  dialog.addEventListener('click', (event) => {
    if (event.target.closest('[data-close]')) dialog.close();
  });
}

let editingId = null;
function openEdit(id) {
  const link = store.getLink(id);
  if (!link) return;
  editingId = id;
  const f = els.editForm.elements;
  f.title.value = link.title ?? '';
  f.why.value = link.why ?? '';
  f.tags.value = (link.tags ?? []).join(', ');
  f.summary.value = link.summary ?? '';
  els.editDialog.showModal();
  f.title.focus();
}

els.editForm.addEventListener('submit', (event) => {
  event.preventDefault();
  const link = store.getLink(editingId);
  if (link) {
    const f = els.editForm.elements;
    const summary = f.summary.value.trim();
    store.upsert({
      ...link,
      title: f.title.value.trim(),
      why: f.why.value.trim(),
      tags: cleanTags(f.tags.value),
      summary,
      summaryStatus: summary ? 'done' : link.summaryStatus,
      summaryError: summary ? '' : link.summaryError,
    });
  }
  els.editDialog.close();
});

let deletingId = null;
function openDelete(id) {
  const link = store.getLink(id);
  if (!link) return;
  deletingId = id;
  $('#delete-desc').textContent = `"${link.title || link.url}" and your note will be removed from every device.`;
  els.deleteDialog.returnValue = '';
  els.deleteDialog.showModal();
}

els.deleteDialog.addEventListener('close', () => {
  const choice = els.deleteDialog.returnValue;
  els.deleteDialog.returnValue = '';
  if (choice !== 'delete' || !deletingId) return;
  const link = store.getLink(deletingId);
  const li = els.list.querySelector(`li[data-id="${CSS.escape(deletingId)}"]`);
  const next = li?.nextElementSibling ?? li?.previousElementSibling;
  store.remove(deletingId);
  deletingId = null;
  // The browser returned focus to the deleted card's button; move it somewhere real.
  ($('.card-link', next ?? document) ?? $('#links-title')).focus();
  announce(`Deleted ${link?.title || 'link'}.`);
});

/* ---------- Settings ---------- */

$('#open-settings').addEventListener('click', () => {
  const f = els.settingsForm.elements;
  for (const key of SETTING_FIELDS) f[key].value = settings[key] ?? '';
  $('#check-ai-result').textContent = '';
  $('#check-github-result').textContent = '';
  els.settingsDialog.showModal();
});

function formSettings() {
  const f = els.settingsForm.elements;
  const draft = { ...settings };
  for (const key of SETTING_FIELDS) draft[key] = f[key].value.trim();
  draft.branch ||= 'main';
  draft.path ||= 'links.json';
  draft.model ||= 'gemini-2.5-flash';
  draft.claudeModel ||= 'claude-haiku-5-5';
  draft.provider ||= 'claude';
  return draft;
}

$('#check-ai').addEventListener('click', async () => {
  const out = $('#check-ai-result');
  const draft = formSettings();
  const provider = providerFor(draft);
  const model = provider.modelOf(draft);
  out.dataset.tone = '';
  if (!provider.hasKey(draft)) {
    out.dataset.tone = 'warn';
    out.textContent = `Paste your ${provider.label} API key first.`;
    return;
  }
  out.textContent = 'Checking…';
  try {
    const models = await provider.listModels(draft);
    const list = draft.provider === 'gemini' ? $('#model-options') : $('#claude-model-options');
    list.replaceChildren(...models.map((name) => new Option(name, name)));
    const hasModel = models.includes(model);
    const suggestion = models.find((m) => /haiku|flash/.test(m)) ?? models[0] ?? 'none found';
    out.dataset.tone = hasModel ? 'ok' : 'warn';
    out.textContent = hasModel
      ? `Key works. "${model}" is available.`
      : `Key works, but "${model}" isn't in your list. Pick one from the Model field (e.g. ${suggestion}).`;
  } catch (error) {
    out.dataset.tone = 'error';
    out.textContent = error.message;
  }
});

$('#check-github').addEventListener('click', async () => {
  const out = $('#check-github-result');
  const draft = saveSettingsPreview(formSettings());
  out.dataset.tone = '';
  if (!syncConfigured(draft)) {
    out.dataset.tone = 'warn';
    out.textContent = 'Fill in your username, the data repo name and a token first.';
    return;
  }
  out.textContent = 'Checking…';
  try {
    out.textContent = await checkConnection(draft);
    out.dataset.tone = 'ok';
  } catch (error) {
    out.dataset.tone = 'error';
    out.textContent = error instanceof SyncError ? error.message : String(error?.message ?? error);
  }
});

function saveSettingsPreview(draft) {
  // Same normalization as saving (accepts "owner/repo"), without storing anything.
  const copy = { ...draft };
  if (copy.repo.includes('/')) {
    const [owner, repo] = copy.repo.split('/').filter(Boolean).slice(-2);
    copy.owner ||= owner;
    copy.repo = repo ?? copy.repo;
  }
  return copy;
}

els.settingsForm.addEventListener('submit', (event) => {
  event.preventDefault();
  const before = settings;
  settings = saveSettings(formSettings());
  store.setSettings(settings);

  const wasSync = syncConfigured(before);
  const isSync = syncConfigured(settings);
  const sameTarget = ['owner', 'repo', 'branch', 'path'].every((k) => before[k] === settings[k]);
  if (isSync && !wasSync) store.adoptLocalLinksForSync();
  else if (isSync && wasSync && !sameTarget) store.resetBase([]);
  els.settingsDialog.close();

  if (isSync) store.sync().then(() => toast('Settings saved. Synced with GitHub.'), () => toast('Settings saved, but sync failed. See the message at the top.', { tone: 'error' }));
  else toast('Settings saved.');

  if (!$('#setup-banner').hidden) showSetupBanner();
  // A key was just added, or the AI service changed: retry links that have no summary yet.
  const newAi = aiReady(settings) && (!aiReady(before) || before.provider !== settings.provider);
  if (newAi) {
    for (const link of store.links()) if (['needs-key', 'error'].includes(link.summaryStatus)) queueSummary(link.id);
  }
  render();
});

$('#export-json').addEventListener('click', () => {
  const doc = { version: 1, exportedAt: new Date().toISOString(), links: store.links() };
  const blob = new Blob([`${JSON.stringify(doc, null, 2)}\n`], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `link-journal-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
});

$('#forget-keys').addEventListener('click', () => {
  const f = els.settingsForm.elements;
  f.geminiKey.value = '';
  f.claudeKey.value = '';
  f.token.value = '';
  settings = saveSettings({ ...settings, geminiKey: '', claudeKey: '', token: '' });
  store.setSettings(settings);
  removeStored('syncedAt');
  $('#check-github-result').textContent = 'Keys removed from this device. Your links are still on GitHub.';
  render();
});

/* ---------- Sync triggers ---------- */

els.syncNow.addEventListener('click', () => {
  store.sync().catch(() => {});
});

let lastAutoSync = 0;
function autoSync() {
  if (Date.now() - lastAutoSync < 30000) return;
  lastAutoSync = Date.now();
  store.sync().catch(() => {});
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') autoSync(); });
addEventListener('online', () => { lastAutoSync = 0; autoSync(); });

/* ---------- Incoming links (iOS Shortcut / share) ---------- */

function handleIncoming() {
  const params = new URLSearchParams(location.search);
  const raw = params.get('url') || extractUrl(params.get('text')) || extractUrl(params.get('title'));
  if (!raw) return;
  const why = params.get('why') ?? '';
  history.replaceState(null, '', location.pathname); // don't re-save on reload
  const result = addLink({ url: raw, why });
  showSetupBanner();
  if (result.link) toast(why ? 'Link saved with your note.' : 'Link saved. Add a note with Edit if you like.', { tone: 'ok' });
  else if (result.duplicate) showDuplicate(result.duplicate);
  else {
    els.addUrl.value = raw;
    els.addWhy.value = why;
    els.addFeedback.textContent = "That shared text didn't contain a link. Check it and save again.";
  }
}

/**
 * A link arrived from the Shortcut but this browser has no keys. Usually that means
 * the keys were set up elsewhere (Home Screen app vs Safari) or the browser cleared
 * them, so say it loudly instead of quietly keeping links on this phone only.
 */
function showSetupBanner() {
  const missing = [];
  if (!syncConfigured(settings)) missing.push('sync');
  if (!aiReady(settings)) missing.push('summaries');
  const banner = $('#setup-banner');
  if (!missing.length) {
    banner.hidden = true;
    return;
  }
  $('#setup-banner-text').textContent = missing.includes('sync')
    ? "Sync isn't set up in this browser, so this link is saved only on this device. Open Settings and add your GitHub details (and AI key) here."
    : `No ${aiName(settings)} key in this browser, so links get no summary. Open Settings and add your key.`;
  banner.hidden = false;
}

$('#setup-banner-open').addEventListener('click', () => $('#open-settings').click());

// Settings saved in another tab apply here too.
addEventListener('storage', (event) => {
  if (!event.key?.endsWith(':settings')) return;
  settings = loadSettings();
  store.setSettings(settings);
  if (!$('#setup-banner').hidden) showSetupBanner();
  render();
});

/* ---------- Start ---------- */

store.subscribe(render);
render();
handleIncoming();
store.sync().catch(() => {}).finally(() => {
  // Pick up summaries that were interrupted (page closed mid-request).
  if (!aiReady(settings)) return;
  for (const link of store.links()) if (link.summaryStatus === 'pending') queueSummary(link.id);
});
lastAutoSync = Date.now();

registerAgentTools({
  list: () => store.links(),
  add: (input) => addLink(input),
  setStatus: (id, status) => {
    const link = store.getLink(id);
    if (!link) return false;
    store.upsert({ ...link, status });
    return true;
  },
});

if ('serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register('./sw.js', { scope: './' }).catch(() => {});
}

// Keep relative dates ("Today") fresh if the app stays open past midnight.
setInterval(render, 10 * 60 * 1000);
