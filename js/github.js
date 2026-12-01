// Reads and writes links.json in a (private) GitHub repo through the Contents API.
import { base64ToUtf8, utf8ToBase64 } from './codec.js';

const API = 'https://api.github.com';
const TIMEOUT_MS = 20000;

export class SyncError extends Error {
  constructor(message, { status = 0, conflict = false } = {}) {
    super(message);
    this.name = 'SyncError';
    this.status = status;
    this.conflict = conflict;
  }
}

function contentsUrl(s, path = s.path) {
  const cleanPath = path.split('/').filter(Boolean).map(encodeURIComponent).join('/');
  return `${API}/repos/${encodeURIComponent(s.owner)}/${encodeURIComponent(s.repo)}/contents/${cleanPath}`;
}

async function request(s, url, init = {}) {
  let response;
  try {
    response = await fetch(url, {
      ...init,
      // GitHub's API responses are browser-cacheable; a stale read means a stale sha and a 409.
      cache: 'no-store',
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${s.token}`,
        'X-GitHub-Api-Version': '2022-11-28',
        ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      },
    });
  } catch (error) {
    const reason = error?.name === 'TimeoutError' ? 'GitHub took too long to answer' : "Couldn't reach GitHub";
    throw new SyncError(`${reason}. Check your connection and try again.`);
  }
  return response;
}

async function failure(response, s) {
  let detail = '';
  try {
    detail = (await response.json())?.message ?? '';
  } catch {
    // no JSON body
  }
  const { status } = response;
  if (status === 401) {
    return new SyncError('GitHub rejected the token. It may have expired: create a new one and paste it in Settings.', { status });
  }
  if (status === 403 && /rate limit/i.test(detail)) {
    return new SyncError('GitHub rate limit reached. Wait a few minutes, then sync again.', { status });
  }
  if (status === 403) {
    return new SyncError(`The token can't write to ${s.owner}/${s.repo}. Give it "Contents: Read and write" for that repo.`, { status });
  }
  if (status === 404) {
    return new SyncError(`Repo ${s.owner}/${s.repo} (branch "${s.branch}") wasn't found, or the token can't see it.`, { status });
  }
  if (status === 409 || status === 422) {
    return new SyncError('The file changed on GitHub while saving.', { status, conflict: true });
  }
  return new SyncError(`GitHub error ${status}${detail ? `: ${detail}` : ''}.`, { status });
}

export const EMPTY_DOC = Object.freeze({ version: 1, links: [] });

/** Load the links file. Returns {doc, sha}; sha is null when the file doesn't exist yet. */
export async function loadDoc(s) {
  const url = `${contentsUrl(s)}?ref=${encodeURIComponent(s.branch)}`;
  const response = await request(s, url);
  if (response.status === 404) {
    // Either the file isn't created yet (fine) or the repo/branch is wrong. Tell them apart.
    const repo = await request(s, `${API}/repos/${encodeURIComponent(s.owner)}/${encodeURIComponent(s.repo)}`);
    if (!repo.ok) throw await failure(repo, s);
    return { doc: structuredClone(EMPTY_DOC), sha: null };
  }
  if (!response.ok) throw await failure(response, s);

  const meta = await response.json();
  let text;
  if (meta.encoding === 'base64' && meta.content) {
    text = base64ToUtf8(meta.content);
  } else {
    // Files over 1 MB come back without content; fetch the blob instead.
    const blob = await request(s, `${API}/repos/${encodeURIComponent(s.owner)}/${encodeURIComponent(s.repo)}/git/blobs/${meta.sha}`);
    if (!blob.ok) throw await failure(blob, s);
    text = base64ToUtf8((await blob.json()).content);
  }

  let doc;
  try {
    doc = JSON.parse(text);
  } catch {
    throw new SyncError(`${s.path} in your data repo isn't valid JSON. Fix or remove it on GitHub, then sync again.`);
  }
  if (!doc || !Array.isArray(doc.links)) {
    throw new SyncError(`${s.path} doesn't look like a Link Journal file (no "links" list).`);
  }
  return { doc, sha: meta.sha };
}

/** Write the links file. Returns the new sha. Throws SyncError with conflict=true on a stale sha. */
export async function saveDoc(s, doc, sha, message) {
  const body = {
    message,
    content: utf8ToBase64(`${JSON.stringify(doc, null, 2)}\n`),
    branch: s.branch,
    ...(sha ? { sha } : {}),
  };
  const response = await request(s, contentsUrl(s), { method: 'PUT', body: JSON.stringify(body) });
  if (!response.ok) throw await failure(response, s);
  const result = await response.json();
  return result.content.sha;
}

/** Add a README beside the data file so any person or agent knows the format. Best effort. */
export async function ensureReadme(s) {
  const dir = s.path.split('/').slice(0, -1).join('/');
  const readmePath = dir ? `${dir}/README.md` : 'README.md';
  const url = contentsUrl(s, readmePath);
  const existing = await request(s, `${url}?ref=${encodeURIComponent(s.branch)}`);
  if (existing.ok) return;
  const text = `# Link Journal data

This repo holds the links saved with Link Journal. \`${s.path.split('/').pop()}\` is plain JSON:

\`\`\`json
{
  "version": 1,
  "updatedAt": "2026-12-01T10:00:00.000Z",
  "links": [
    {
      "id": "unique id",
      "url": "https://example.com/article",
      "title": "Page title",
      "why": "The note written when saving it",
      "summary": "2-3 sentence English summary",
      "tags": ["topic", "another topic"],
      "status": "to-read | read | useful",
      "savedAt": "ISO 8601 date the link was saved",
      "updatedAt": "ISO 8601 date of the last change",
      "summaryStatus": "done | pending | unreadable | error | needs-key",
      "summaryError": "why the summary failed, if it did",
      "model": "model that wrote the summary"
    }
  ]
}
\`\`\`

Links are sorted newest first. Any tool or agent can read or edit this file; keep the shape above.
`;
  await request(s, url, {
    method: 'PUT',
    body: JSON.stringify({ message: 'Describe the Link Journal data format', content: utf8ToBase64(text), branch: s.branch }),
  });
}

/** Quick check used by Settings. Returns a short description of what was found. */
export async function checkConnection(s) {
  const { doc, sha } = await loadDoc(s);
  return sha
    ? `Connected. ${doc.links.length} link${doc.links.length === 1 ? '' : 's'} in ${s.owner}/${s.repo}.`
    : `Connected to ${s.owner}/${s.repo}. ${s.path} will be created on the first save.`;
}
