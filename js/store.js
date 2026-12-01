// Local-first link store. Changes are queued as idempotent ops (upsert/delete by id),
// shown at once, and pushed to GitHub when sync is set up. A failed push keeps the
// queue, so nothing is lost offline.
//
// Several tabs can be open at once (every iOS Shortcut share opens a new one), so
// device storage, not this tab's memory, is the source of truth: every write
// re-reads it first, syncs run one at a time across tabs, and pushed ops are
// removed by id.
import { applyOps } from './codec.js';
import { readJson, writeJson, syncConfigured } from './storage.js';
import { loadDoc, saveDoc, ensureReadme, SyncError } from './github.js';

const listeners = new Set();

const state = {
  base: [], // last known copy of the remote (or local-only) list
  ops: [], // changes not yet written to GitHub
  sync: { phase: 'idle', at: readJson('syncedAt', null), error: '' },
};

let settingsRef = null;
let flushing = null;

function reload() {
  state.base = readJson('cache', []);
  state.ops = readJson('ops', []);
}

function opId() {
  return crypto.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function init(settings) {
  settingsRef = settings;
  reload();
  if (!syncConfigured(settings) && state.ops.length) {
    // Local-only mode keeps everything in the cache.
    state.base = applyOps(state.base, state.ops);
    state.ops = [];
    writeJson('cache', state.base);
    writeJson('ops', state.ops);
  }
  // Another tab changed the data: show it here too.
  addEventListener('storage', (event) => {
    if (event.key?.endsWith(':cache') || event.key?.endsWith(':ops')) {
      reload();
      emit();
    }
  });
}

export function setSettings(settings) {
  settingsRef = settings;
}

export function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function emit() {
  for (const fn of listeners) fn();
}

export function links() {
  return applyOps(state.base, state.ops);
}

export function getLink(id) {
  return links().find((link) => link.id === id);
}

export function pendingIds() {
  return new Set(state.ops.map((op) => op.link?.id ?? op.id));
}

export function syncState() {
  return {
    ...state.sync,
    pending: state.ops.length,
    configured: syncConfigured(settingsRef ?? {}),
  };
}

export function upsert(link) {
  const next = { ...link, updatedAt: new Date().toISOString() };
  queue({ kind: 'upsert', link: next });
  return next;
}

export function remove(id) {
  queue({ kind: 'delete', id });
}

function queue(op) {
  reload();
  const stamped = { ...op, opId: opId() };
  if (syncConfigured(settingsRef ?? {})) {
    state.ops.push(stamped);
    writeJson('ops', state.ops);
  } else {
    state.base = applyOps(state.base, [stamped]);
    writeJson('cache', state.base);
  }
  emit();
  scheduleFlush();
}

let flushTimer = 0;
function scheduleFlush(delay = 800) {
  clearTimeout(flushTimer);
  // Batch quick edits (save, then summary a moment later) into fewer commits.
  flushTimer = setTimeout(() => sync().catch(() => {}), delay);
}

/** Pull the latest from GitHub and push queued changes. Safe to call any time. */
export function sync() {
  if (!syncConfigured(settingsRef ?? {})) {
    state.sync = { phase: 'local', at: null, error: '' };
    emit();
    return Promise.resolve();
  }
  flushing ??= withLock(runSync).finally(() => {
    flushing = null;
    // Changes made while we were syncing go out in the next round.
    if (state.ops.length && !['error', 'waiting'].includes(state.sync.phase)) scheduleFlush(300);
  });
  return flushing;
}

function withLock(fn) {
  // One sync at a time across all tabs of this app. If another tab is mid-sync
  // (or suspended mid-sync on iOS), don't wait on it: try again shortly. Queued
  // ops stay in device storage either way, so whichever tab syncs next pushes them.
  if (!navigator.locks?.request) return fn();
  return navigator.locks.request('link-journal-sync', { ifAvailable: true }, (lock) => {
    if (lock) return fn();
    state.sync = { ...state.sync, phase: 'waiting' };
    clearTimeout(flushTimer);
    flushTimer = setTimeout(() => sync().catch(() => {}), 5000);
    emit();
    return undefined;
  });
}

async function runSync() {
  const s = settingsRef;
  state.sync = { ...state.sync, phase: 'syncing', error: '' };
  emit();
  try {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const { doc, sha } = await loadDoc(s);
      const batch = readJson('ops', []);
      if (!batch.length) {
        state.base = applyOps(doc.links, []);
        writeJson('cache', state.base);
        break;
      }
      const nextLinks = applyOps(doc.links, batch);
      const nextDoc = { ...doc, version: 1, updatedAt: new Date().toISOString(), links: nextLinks };
      try {
        await saveDoc(s, nextDoc, sha, commitMessage(batch));
      } catch (error) {
        if (error instanceof SyncError && error.conflict && attempt < 2) continue;
        throw error;
      }
      if (!sha) ensureReadme(s).catch(() => {});
      // Remove exactly the ops that were pushed; other tabs may have added more meanwhile.
      const pushed = new Set(batch.map((op) => op.opId));
      writeJson('ops', readJson('ops', []).filter((op) => !pushed.has(op.opId)));
      writeJson('cache', nextLinks);
      reload();
      if (!state.ops.length) break;
    }
    const at = new Date().toISOString();
    writeJson('syncedAt', at);
    state.sync = { phase: 'synced', at, error: '' };
  } catch (error) {
    state.sync = {
      ...state.sync,
      phase: 'error',
      error: error instanceof SyncError ? error.message : `Sync failed: ${error?.message ?? error}`,
    };
    throw error;
  } finally {
    reload();
    emit();
  }
}

function commitMessage(batch) {
  if (batch.length === 1) {
    const op = batch[0];
    if (op.kind === 'delete') return 'Delete a link';
    return `Save ${op.link.title || op.link.url}`.slice(0, 120);
  }
  return `Update ${batch.length} link changes`;
}

/** Forget the cached copy (used when sync points at a different repo or file). */
export function resetBase(list = []) {
  writeJson('cache', list);
  reload();
  emit();
}

/** When sync gets switched on, move local-only links into the queue so they upload. */
export function adoptLocalLinksForSync() {
  reload();
  if (!state.base.length) return;
  for (const link of state.base) state.ops.push({ kind: 'upsert', link, opId: opId() });
  writeJson('ops', state.ops);
  writeJson('cache', []);
  reload();
  emit();
}
