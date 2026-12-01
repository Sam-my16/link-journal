// Summary providers. Each provider exposes the same interface, so another
// model (OpenAI, a local model…) can be added without touching the UI:
//   hasKey(settings) -> boolean
//   summarize({url, why, knownTags}, settings, signal) -> {readable, title, summary, tags, model}
//   listModels(settings, signal) -> string[]
//   modelOf(settings) -> string
import { parseModelJson } from './codec.js';

export class AiError extends Error {
  constructor(message, { needsKey = false } = {}) {
    super(message);
    this.name = 'AiError';
    this.needsKey = needsKey;
  }
}

export function buildPrompt({ url, why, knownTags = [] }) {
  const note = why?.trim() ? `"${why.trim().replaceAll('"', "'")}"` : '(no note)';
  const tagHint = knownTags.length
    ? `Prefer reusing these existing tags when they fit: ${knownTags.slice(0, 60).join(', ')}.`
    : '';
  return `You help someone remember why they saved a web link.

Open and read this page: ${url}
Their note about why they saved it: ${note}

Reply with only one JSON object and no other text, in this shape:
{"readable": true, "title": "…", "summary": "…", "tags": ["…"]}

Rules:
- "readable" is true only if you actually retrieved and read the page's content.
- If you could not read the page, set "readable" to false and "summary" to "". Do not guess the content from the URL or the note.
- "title": the page's real title, or "" if unknown.
- "summary": 2-3 plain sentences in English on what the page is and what is useful in it, connected to their note when it helps.
- "tags": 2-5 short lowercase English topic tags. ${tagHint}`.trim();
}

const GEMINI = 'https://generativelanguage.googleapis.com/v1beta';
const TIMEOUT_MS = 90000;

async function geminiFetch(path, settings, init = {}, signal) {
  if (!settings.geminiKey) {
    throw new AiError('Add a Gemini API key in Settings to get summaries.', { needsKey: true });
  }
  const signals = [AbortSignal.timeout(TIMEOUT_MS)];
  if (signal) signals.push(signal);
  let response;
  try {
    response = await fetch(`${GEMINI}/${path}`, {
      ...init,
      signal: AbortSignal.any(signals),
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': settings.geminiKey },
    });
  } catch (error) {
    if (error?.name === 'TimeoutError') throw new AiError('Gemini took too long to answer. Try again.');
    if (error?.name === 'AbortError') throw error;
    throw new AiError("Couldn't reach Gemini. Check your connection and try again.");
  }
  let data = null;
  try {
    data = await response.json();
  } catch {
    // non-JSON body
  }
  if (!response.ok) {
    const message = data?.error?.message || `HTTP ${response.status}`;
    if (response.status === 400 && /api key/i.test(message)) {
      throw new AiError('Gemini rejected the API key. Check it in Settings.', { needsKey: true });
    }
    if (response.status === 403) throw new AiError(`Gemini refused the request: ${message}`, { needsKey: true });
    if (response.status === 404) throw new AiError(`Model "${settings.model}" isn't available. Use "Check key" in Settings to pick another.`);
    if (response.status === 429) throw new AiError('Gemini rate limit reached. Wait a minute, then use "Summarize again".');
    throw new AiError(`Gemini error: ${message}`);
  }
  return data;
}

const gemini = {
  label: 'Gemini',
  hasKey: (settings) => Boolean(settings.geminiKey),
  modelOf: (settings) => settings.model || 'gemini-2.5-flash',

  async summarize(input, settings, signal) {
    const model = settings.model || 'gemini-2.5-flash';
    const data = await geminiFetch(
      `models/${encodeURIComponent(model)}:generateContent`,
      settings,
      {
        method: 'POST',
        body: JSON.stringify({
          contents: [{ role: 'user', parts: [{ text: buildPrompt(input) }] }],
          // URL context lets Gemini open the page itself, so no server is needed.
          tools: [{ url_context: {} }],
          generationConfig: { temperature: 0.2 },
        }),
      },
      signal,
    );

    const candidate = data?.candidates?.[0];
    if (!candidate) {
      const reason = data?.promptFeedback?.blockReason;
      throw new AiError(reason ? `Gemini declined this link (${reason}).` : 'Gemini returned no answer. Try again.');
    }
    const text = (candidate.content?.parts ?? []).map((part) => part.text ?? '').join('');
    const parsed = parseModelJson(text);
    if (!parsed) throw new AiError("Gemini's answer wasn't in the expected format. Try again.");

    // Trust the retrieval status over the model's own claim when Gemini reports it.
    const meta = candidate.urlContextMetadata?.urlMetadata ?? candidate.url_context_metadata?.url_metadata ?? [];
    if (meta.length) {
      const ok = meta.some((m) => /SUCCESS/i.test(m.urlRetrievalStatus ?? m.url_retrieval_status ?? ''));
      if (!ok) {
        parsed.readable = false;
        parsed.summary = '';
      }
    }
    return { ...parsed, model };
  },

  async listModels(settings, signal) {
    const data = await geminiFetch('models?pageSize=200', settings, {}, signal);
    return (data?.models ?? [])
      .filter((m) => (m.supportedGenerationMethods ?? []).includes('generateContent'))
      .map((m) => String(m.name).replace(/^models\//, ''))
      .filter((name) => /gemini/i.test(name) && !/(embedding|tts|image|audio|live)/i.test(name))
      .toSorted()
      .toReversed();
  },
};

// ---------- Claude (Anthropic) ----------
// The official SDK is bundled in js/vendor (no build step on GitHub Pages) and
// only loaded when Claude is the chosen provider.

let anthropicModule = null;
async function claudeClient(settings) {
  if (!settings.claudeKey) {
    throw new AiError('Add a Claude API key in Settings to get summaries.', { needsKey: true });
  }
  anthropicModule ??= import('./vendor/anthropic-sdk.js');
  const { default: Anthropic } = await anthropicModule;
  // The key is the user's own, typed into this page and kept on this device.
  const client = new Anthropic({ apiKey: settings.claudeKey, dangerouslyAllowBrowser: true, timeout: TIMEOUT_MS, maxRetries: 1 });
  return { Anthropic, client };
}

function claudeErrorMessage(Anthropic, error, settings) {
  if (error instanceof Anthropic.AuthenticationError) return new AiError('Claude rejected the API key. Check it in Settings.', { needsKey: true });
  if (error instanceof Anthropic.PermissionDeniedError) return new AiError(`Claude refused the request: ${error.message}`, { needsKey: true });
  if (error instanceof Anthropic.NotFoundError) return new AiError(`Model "${claudeModel(settings)}" isn't available. Use "Check key" in Settings to pick another.`);
  if (error instanceof Anthropic.RateLimitError) return new AiError('Claude rate limit reached. Wait a minute, then use "Summarize again".');
  if (error instanceof Anthropic.BadRequestError && /credit balance/i.test(error.message)) return new AiError('Your Claude account has no credits left. Add credits in the Claude Console (Billing).');
  if (error instanceof Anthropic.APIConnectionTimeoutError) return new AiError('Claude took too long to answer. Try again.');
  if (error instanceof Anthropic.APIConnectionError) return new AiError("Couldn't reach Claude. Check your connection and try again.");
  if (error instanceof Anthropic.APIError) return new AiError(`Claude error ${error.status ?? ''}: ${error.message}`.trim());
  return null;
}

const claudeModel = (settings) => settings.claudeModel || 'claude-haiku-5-5';

const claude = {
  label: 'Claude',
  hasKey: (settings) => Boolean(settings.claudeKey),
  modelOf: claudeModel,

  async summarize(input, settings, signal) {
    const { Anthropic, client } = await claudeClient(settings);
    const model = claudeModel(settings);
    const messages = [{ role: 'user', content: buildPrompt(input) }];
    const params = {
      model,
      max_tokens: 4000,
      // Summaries are routine work: low effort keeps it fast and cheap.
      output_config: { effort: 'low' },
      // Web fetch lets Claude open the page itself (no extra charge beyond tokens).
      // max_content_tokens caps what one long page can cost.
      tools: [{ type: 'web_fetch_20250910', name: 'web_fetch', max_uses: 2, max_content_tokens: 20000 }],
    };

    let response;
    const content = [];
    try {
      // A turn that uses server tools can pause; continue it a couple of times.
      for (let round = 0; round < 3; round += 1) {
        response = await client.messages.create({ ...params, messages }, { signal });
        content.push(...response.content);
        if (response.stop_reason !== 'pause_turn') break;
        messages.push({ role: 'assistant', content: response.content });
      }
    } catch (error) {
      if (error?.name === 'AbortError') throw error;
      throw claudeErrorMessage(Anthropic, error, settings) ?? error;
    }

    if (response.stop_reason === 'refusal') {
      throw new AiError('Claude declined to summarize this link. Add a summary yourself with Edit.');
    }

    const fetches = content.filter((block) => block.type === 'web_fetch_tool_result');
    const fetchedOk = fetches.some((block) => block.content?.type === 'web_fetch_result');
    const text = content.filter((block) => block.type === 'text').map((block) => block.text).join('');
    const parsed = parseModelJson(text);
    if (!parsed) {
      if (response.stop_reason === 'max_tokens') throw new AiError('Claude ran out of room before answering. Try again.');
      throw new AiError("Claude's answer wasn't in the expected format. Try again.");
    }
    // Trust the fetch result over the model's own claim: no page read, no summary.
    if (!fetchedOk) {
      parsed.readable = false;
      parsed.summary = '';
    }
    return { ...parsed, model };
  },

  async listModels(settings, signal) {
    const { Anthropic, client } = await claudeClient(settings);
    try {
      const ids = [];
      for await (const m of client.models.list({ limit: 100 }, { signal })) ids.push(m.id);
      return ids;
    } catch (error) {
      throw claudeErrorMessage(Anthropic, error, settings) ?? error;
    }
  },
};

export const providers = { claude, gemini };

export function providerFor(settings) {
  return providers[settings.provider] ?? claude;
}
