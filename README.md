# Link Journal

Save links you find, with a short summary, tags, the date you saved them, and a note on **why** you saved them, so you still know a few weeks later.

- Runs as a static site on GitHub Pages. No server.
- Summaries come from **Claude** (default: Claude Haiku 5.5) or **Gemini**, your choice in Settings. Both open the page themselves. Other providers can be added in `js/ai.js`.
- Your links live in `links.json` in a **private** GitHub repo, so your iPhone and PC stay in sync and the data is plain JSON that any tool or agent can read.
- On iPhone, an iOS Shortcut adds "Save to Link Journal" to the Share menu (WhatsApp, Safari, YouTube…) and asks for your note right away.

Built with the [Modern Web Guidance](https://github.com/GoogleChrome/modern-web-guidance-src) patterns: native `<dialog>`, `:user-invalid` validation, `<search>`, `light-dark()` theming, container-query cards, popover toasts, `textContent`-only rendering (no `innerHTML`), a network-first service worker, and WebMCP tools for browser agents.

---

## Setup (about 15 minutes, once)

### 1. Make the private data repo

1. On GitHub, create a new repository named `link-journal-data`.
2. Set it to **Private**. Leave it empty (no README needed; the app adds one).

### 2. Make a GitHub token that can only touch that repo

1. Go to **GitHub → Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token**.
2. Name: `Link Journal`. Expiration: your choice (1 year is fine). When it expires, sync stops and the app shows "GitHub rejected the token"; make a new one and paste it in Settings.
3. **Repository access → Only select repositories →** `link-journal-data`.
4. **Permissions → Repository permissions → Contents → Read and write.** Nothing else.
5. Generate and copy the token. You'll paste it into the app, never anywhere else.

### 3. Get an AI key (Claude or Gemini)

**Claude (default):**

1. Sign in at the [Claude Console](https://platform.claude.com/) and add credits under **Settings → Billing** (minimum $5; the API has no free tier). A Claude Max, Ultra or Team plan includes monthly API credits you can claim instead.
2. Under **API keys**, create a key and copy it.
3. With Claude Haiku 5.5, a summary costs roughly a tenth of a cent, so $5 lasts a few thousand links. You can set a monthly spend limit in the Console.

**Gemini (alternative):** go to [Google AI Studio → API keys](https://aistudio.google.com/apikey) and create a key.

### 4. Publish the app on GitHub Pages

1. Create a **public** repository named `link-journal` (GitHub Pages on private repos needs a paid plan; the app code has no secrets in it).
2. Upload everything in this folder to it.
3. **Repo → Settings → Pages → Build and deployment → Deploy from a branch →** `main` / `(root)` → Save.
4. After a minute the app is live at `https://YOUR-USERNAME.github.io/link-journal/`.

### 5. Enter your keys (on each device)

1. Open the app and tap **Settings**.
2. Under **Summaries**, pick the AI service, paste its key and tap **Check key**. Pick a model if it suggests one.
3. Fill in your GitHub username, `link-journal-data`, and the token. Tap **Check connection**.
4. Tap **Save settings**.

> **iPhone:** Safari and a Home Screen app keep **separate** storage. The Shortcut below opens links in **Safari**, so enter your keys in Safari. If you also add the app to your Home Screen, enter them there too.
>
> Safari may also clear a site's stored data if you don't open it for a while. If that happens, the next shared link shows a yellow "Sync isn't set up in this browser" banner: paste your keys into Settings again. Links saved meanwhile stay on the phone and upload once sync is back.

### 6. Add "Save to Link Journal" to the iPhone Share menu

In the **Shortcuts** app:

1. Tap **+** to make a new shortcut. Rename it **Save to Link Journal**.
2. Tap the **ⓘ** (details) button and turn on **Show in Share Sheet**. Set the accepted types to **URLs**, **Text** and **Safari web pages**.
3. At the top, set "If there's no input" to **Get Clipboard**. This lets you also run it after copying a link.
4. Add the action **Get URLs from Input** (input: *Shortcut Input*).
5. Add **Get Item from List** → *First Item* (in case the text has several links).
6. Add **Ask for Input** → Text, prompt: `Why are you saving it?` You can leave the answer empty.
7. Add **URL Encode** → *Encode* → input: *Provided Input* (the note).
8. Add another **URL Encode** → *Encode* → input: *Item from List* (the link).
9. Add **Text** and type, inserting the two encoded results as variables:
   `https://YOUR-USERNAME.github.io/link-journal/?url=` *[URL Encoded Text (link)]* `&why=` *[URL Encoded Text (note)]*
10. Add **Open URLs** with the Text as input.

Now in WhatsApp: long-press the message with the link → **Share…** (or **Forward → Share**) → **Save to Link Journal**, type a few words, done. The link is saved and summarized in the background.

---

## Security notes

- Your AI key and GitHub token are stored only in the browser on each device (`localStorage`). They're never in the code or the repo.
- All GitHub Pages sites under one account share the same web origin (`your-username.github.io`), so another Pages site you publish could read that storage. That's why the token should be **fine-grained, limited to the data repo, with Contents only**. If a token leaks, delete it on GitHub and make a new one.
- **Settings → Remove keys from this device** clears both keys from that browser.
- The page has a strict Content Security Policy: it only loads its own files and talks only to `api.github.com`, `api.anthropic.com` and Gemini.
- Your Claude or Gemini key is sent only to that service, straight from your browser.

## Your data, for any tool or agent

`links.json` in your data repo looks like this (the app writes a README with the full field list):

```json
{
  "version": 1,
  "updatedAt": "2026-12-01T10:00:00.000Z",
  "links": [
    {
      "id": "…",
      "url": "https://arxiv.org/abs/1706.03762",
      "title": "Attention Is All You Need",
      "why": "Transformer paper for chapter 2",
      "summary": "Introduces the Transformer…",
      "tags": ["deep learning", "transformers"],
      "status": "to-read",
      "savedAt": "2026-12-01T09:58:00.000Z"
    }
  ]
}
```

Every change is a commit, so you have full history. **Settings → Download a copy (JSON)** gives you a backup anytime.

In browsers that support [WebMCP](https://github.com/webmachinelearning/webmcp), the page also offers `search_links`, `save_link` and `set_link_status` tools to browser AI agents.

### Use a different AI model

`js/ai.js` keeps providers behind one interface (`hasKey`, `summarize`, `listModels`, `modelOf`). Claude and Gemini are built in. To add another (OpenAI, a local model), add an object to `providers` and an option to the AI service list in Settings. The service needs a way to open web pages itself (Claude uses its web fetch tool, Gemini its URL context), since the app has no server.

The Claude provider uses the official Anthropic SDK, bundled into `js/vendor/anthropic-sdk.js` because GitHub Pages has no build step. To update it: `npm install`, then `npm run vendor`.

## Develop locally

```powershell
python -m http.server 8765
```

Then open http://localhost:8765. Run the unit tests with:

```powershell
node --test tests/codec.test.mjs
```

## Files

| File | What it does |
|---|---|
| `index.html` | Page structure, dialogs, card template |
| `styles.css` | Theme tokens (light and dark), layout, components |
| `js/app.js` | UI: saving, filters, dialogs, settings, Shortcut links |
| `js/store.js` | Local-first store with a sync queue (works offline) |
| `js/github.js` | Reads and writes `links.json` through the GitHub API |
| `js/ai.js` | Summary providers (Claude, Gemini) |
| `js/vendor/anthropic-sdk.js` | Bundled Anthropic SDK (loaded only when Claude is selected) |
| `js/codec.js` | Pure helpers (base64, URL parsing, JSON parsing), unit tested |
| `js/webmcp.js` | Agent tools for browsers with WebMCP |
| `sw.js` | Offline support, network-first so updates show up right away |
