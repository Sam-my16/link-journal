// Exposes the journal to browser AI agents through WebMCP, where the browser
// supports it. Any agent (not one vendor's) can then search, add and update links.
// Without WebMCP this does nothing.

const STATUSES = ['to-read', 'read', 'useful'];

export function registerAgentTools({ list, add, setStatus }) {
  const mc = document.modelContext;
  if (!mc || typeof mc.registerTool !== 'function') return;

  const pick = (link) => ({
    id: link.id,
    url: link.url,
    title: link.title,
    why: link.why,
    summary: link.summary,
    tags: link.tags,
    status: link.status,
    savedAt: link.savedAt,
  });

  const tools = [
    {
      name: 'search_links',
      description: "Searches the user's saved links by words in the title, note, summary, tags or URL. Use it to find something the user saved earlier.",
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Words to look for. Empty returns the most recent links.' },
          tag: { type: 'string', description: 'Only links with this tag.' },
          status: { type: 'string', enum: STATUSES, description: 'Only links with this reading status.' },
          limit: { type: 'number', minimum: 1, maximum: 100, default: 20, description: 'Most links to return.' },
        },
      },
      execute({ query = '', tag = '', status = '', limit = 20 } = {}) {
        const q = String(query).toLowerCase().trim();
        const max = Math.min(100, Math.max(1, Number(limit) || 20));
        return list()
          .filter((l) => !tag || l.tags?.includes(String(tag).toLowerCase()))
          .filter((l) => !status || l.status === status)
          .filter((l) => !q || [l.title, l.url, l.why, l.summary, ...(l.tags ?? [])].some((t) => t?.toLowerCase().includes(q)))
          .slice(0, max)
          .map(pick);
      },
      annotations: { readOnlyHint: true },
    },
    {
      name: 'save_link',
      description: "Saves a new link to the user's journal and starts a summary. Use when the user asks to keep a link for later.",
      inputSchema: {
        type: 'object',
        properties: {
          url: { type: 'string', description: 'The link to save.' },
          why: { type: 'string', description: "The user's reason for saving it, in their words." },
        },
        required: ['url'],
      },
      execute({ url, why = '' } = {}) {
        const result = add({ url: String(url ?? ''), why: String(why ?? '') });
        if (result.error) return { error: 'That is not a valid http(s) link.' };
        if (result.duplicate) return { alreadySaved: pick(result.duplicate) };
        return { saved: pick(result.link) };
      },
    },
    {
      name: 'set_link_status',
      description: 'Marks a saved link as to read, read, or useful.',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'The link id from search_links.' },
          status: { type: 'string', enum: STATUSES, description: 'The new status.' },
        },
        required: ['id', 'status'],
      },
      execute({ id, status } = {}) {
        if (!STATUSES.includes(status)) return { error: 'Unknown status.', statuses: STATUSES };
        return setStatus(String(id), status) ? { ok: true } : { error: 'No link with that id.' };
      },
    },
  ];

  const ready = Promise.all(tools.map((tool) => mc.registerTool(tool))).catch(() => {});
  mc.waitForToolsUntil?.(ready);
}
