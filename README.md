<p align="center">
<img width="1366" height="768" alt="magnolia margin" src="https://github.com/user-attachments/assets/c44ed85e-837e-45b6-9aa9-ec8302d95e4e" />
    </p>
    
# Magnolia Margin | Manuscript Analyser & Editor

A professional manuscript analysis and editing web application for writers who want editorial help without generative writing.

**Live Web App:** [Magnolia Margin](https://magnoliamargin.ozturk05samira.workers.dev/) *(Hosted via Cloudflare)*
**GitHub Repository:** [ozturksamira/manuscript_app](https://www.google.com/search?q=https://github.com/ozturksamira/manuscript_app)

## Interactive Interface & User Experience

The application features a modern, full-screen **snap-scrolling slideshow layout** utilizing a custom warm color palette (Pearl, Platinum, Tuscany, Raw Umber, Old Burgundy, and Eerie Black):

1. **Welcome Slide (Hero Section):** A light, welcoming introduction screen featuring a smooth animated down arrow (`↓`) that snaps users directly into the core editor.
2. **Main Editor Slide:** Houses the multi-format file uploader (`.txt`, `.docx`, `.pdf`) and raw text pasting interface, connected to a dynamic tabbed dashboard:
* **Overused Words Tab:** Displays word frequencies, count totals, and direct context-location sentence links, enhanced with a live custom search bar and multi-sorting filters (Most/Least Used, A-Z, Z-A).
* **Passive Voice Tab:** Dynamically flags and isolates sentences containing passive constructions.
* **Pacing Issues Tab:** Spots overly long sentences and consecutive dragging segments.

## What's new in v2

**Editorial issues**
- **Overused Words** has a search box, ignores character names (words capitalised mid-sentence that never appear in lowercase, plus common first names), lists the detected names separately, and can underline every overused word in the text ("Show in text").
- **Passive Voice** suggests an active rewrite when the sentence names who acts ("The ball was thrown by John." → "John threw the ball.") and applies it in one click. Ctrl+Z undoes it.
- **Pacing** also flags sentences over 40 words, lists findings in reading order, and explains each one with something to try.
- Any issue can be dismissed and restored. Editing no longer clears the list: it is marked as out of date until you re-analyse.
- **Style** (new tab) flags purple prose, stacked adjectives, clichés, filter words ("she felt", "he noticed"), weak intensifiers ("very tired" → "exhausted"), adverbs in dialogue tags, showy dialogue tags ("he hissed"), adverb-heavy sentences, repetitive sentence openings, echoed words, doubled words, stray spaces, unclosed quotations and names spelled two ways. Notes can be filtered by kind; many have a one-click fix.
- **Synonyms**: overused words show alternatives from a built-in thesaurus (verbs keep their tense: "looked" → "glanced"). Selecting any single word in the text pops up suggestions too.

**Writing tools**
- **Find & replace** (Ctrl/⌘+F, Ctrl/⌘+H) across every chapter, with match case, whole word, replace and replace all (undoable).
- **Rewrite** changes past ↔ present tense or first ↔ third person for a selection, a chapter or the whole manuscript. You see a before/after preview per paragraph and choose what to apply; dialogue in quotation marks is left alone.
- **Insights** shows reading time, Flesch reading ease, average sentence length, dialogue share, word variety, a sentence-length chart and per-chapter word counts.
- **Insights** also has a 12-week writing streak, a manuscript word target with a projected finish date at your recent pace, and a characters-by-chapter table.
- **History** saves snapshots to your account (and the browser): automatically before bulk changes and once a day, or manually with a label. **Compare** shows what changed since a snapshot, word by word, before you restore it.
- **Draft recovery**: if a save fails, the text is kept locally and offered back next time.
- **Comments and notebook**: select any passage and choose "＋ Comment" (or Ctrl/⌘+Alt+M). Commented text is highlighted; Notes lists comments in reading order with Show, Resolve and Delete, and has a per-project notebook for characters, timelines and research. Both are saved to your account, with a browser copy if offline.
- **Command palette** (Ctrl/⌘+K): every action, export and chapter, searchable.
- **Corkboard** (View menu or Ctrl/⌘+Alt+B): every chapter as a pinned index card with its opening lines and word count. Drag cards (or Alt+Shift+Arrow) to reorder chapters and mark each one Draft, Revising or Done.
- **Stuck? prompts** (View menu or the command palette): a craft nudge for the next paragraph, using your own character names, which you can save to the notebook.
- **Heading shortcuts**: Ctrl/⌘+Alt+1/2/3 turn a paragraph into a heading, Ctrl/⌘+Alt+0 back into a paragraph.
- **Drag-and-drop import**: drop a .docx, .pdf or .txt file anywhere on the editor.
- **Writing sprints**: 5–45 minute timed sessions with an optional word target, live countdown, results and personal bests.
- **View** menu: typewriter scrolling, a readability lens (long sentences tinted), dialogue highlighting, smart quotes and dashes, and **read aloud** with the current sentence highlighted.
- **Reorder chapters** by dragging them in Contents (or Alt+Shift+↑/↓); one Undo puts them back.
- **Export** to DOCX, PDF, **EPUB** (one chapter per heading, with contents), **Markdown** and TXT, plus a **Submission PDF** in standard manuscript format (12 pt, double spaced, title page with your name and rounded word count, "Surname / TITLE / page" header, chapters on new pages, `#` scene breaks).
- **Focus mode**, **night theme**, a **daily word goal**, undo/redo buttons and keyboard shortcuts (press **?** in the editor). Keyboard focus stays inside open dialogs.
- The night theme follows you to the sign-in and projects pages. The sign-in page has a show-password button and a Caps Lock warning.

**Projects page**: search (press **/**), sort (including longest first), approximate word counts, "edited 2 hours ago", Duplicate, and a 14-day sparkline of words written on this device.

**Beta readers** (Project ▾ Share with beta readers, or the **Beta readers** tab on the projects page)
- Each reader gets a personal invitation. The link is shown once and stored only as a SHA-256 hash; the first device to open it claims it with a secret in an HttpOnly cookie (also stored as a hash), and any other device is refused.
- No text is sent until the reader agrees to keep the draft confidential. Invitations can expire (7, 30 or 90 days), cover only the first 1, 3, 5 or 10 chapters (the server cuts the rest before sending), be paused while you revise, re-issued (the old link dies) or removed.
- The reader page turns off selecting, copying, printing, saving and right-click, blurs the text when the window loses focus or a screenshot shortcut is pressed, and tiles a watermark (which comes back if deleted) with the reader's name and a trace code. Every paragraph also carries an invisible per-reader mark; **Trace a leak** names the reader from pasted text or a screenshot's code. Responses are `no-store`, `noindex`, unframeable, with a strict Content-Security-Policy.
- If another device tries a reader's link, the roster says so (the link was probably passed on) and **New link** locks the old one out.
- **Copy invitation message** gives a ready-to-send note that asks the reader to open the link on the device they'll read on. **Preview what readers see** opens the reader page for your own project, marked Preview, with nothing recorded.
- Readers react or comment with the ✎ button beside each paragraph; feedback arrives in Notes (filter by reader) and Insights, with per-reader progress.
- No web page can stop someone photographing their screen. These measures make copying hard and make any leak traceable to one reader.

**Fixes**
- The Cloudflare Worker now exports DOCX and PDF (previously only the Flask app could), and rejects HTML like Flask.
- `POST /logout` is handled by the Worker, and Bearer-token sign-in works.
- Nested headings continue their chapter instead of becoming separate pages.
- The jump arrows work on the mobile Issues tab.
- The Flask sanitizer drops the contents of `<script>` and `<style>` instead of keeping them as text.

## Extended Vision
- ~~Add a general search feature and search in Overused Words.~~ Done in v2.
- ~~Extend Passive Voice feature to show users replacement/fixing options.~~ Done in v2.
- ~~Develop Pacing feature flag better issues.~~ Overlong sentences and guidance added in v2; more signals welcome.
- ~~Find a way for Overused Words feature not to flag names.~~ Done.
- ~~Add feature which allows users to modify their scripts' tense (e.g. first to third, past to present).~~ Done in v2 (heuristic, with preview).
- ~~Fix jumping arrows to work on Editorial Issues tab mobile UI.~~ Done in v2.
- ~~Nested headings in Editorial should act as continuations, not separate sections.~~ Done in v2.
- ~~Synonym suggestions for overused words.~~ Done in v2 (built-in thesaurus).
- ~~Purple-prose detection (adverb and adjective stacking).~~ Done in v2 (Style tab).
- ~~Sync snapshots to the account rather than only the browser.~~ Done in v2.
- ~~Margin comments and notes attached to passages.~~ Done in v2 (Notes).
- A larger thesaurus, or one that understands context.

## Testing

```
pip install -r requirements.txt && npm install
python -m unittest discover -s tests -p "test_*.py"
node tests/test_analysis.js
node tests/test_writing_tools.js
node tests/test_style_check.js
node tests/test_importer.mjs
node --no-warnings tests/worker_api.mjs          # Worker against an in-memory D1
node tests/editor_browser.spec.mjs               # browser tests (Playwright)
node tests/editor_features_browser.spec.mjs
node tests/projects_browser.spec.mjs
node tests/editor_style_browser.spec.mjs
node tests/login_browser.spec.mjs
node --no-warnings tests/live_routes_browser.spec.mjs   # real Worker routes in a browser
```

## Production

Magnolia Margin is designed to run globally without requiring the developer's computer to stay online and without a paid application server.

**Production stack**
- Cloudflare Workers — globally serves the application and API.
- Cloudflare D1 — persistent SQL storage for accounts, projects and manuscripts.
- Cloudflare Workers static assets — serves the editor, login page and browser-side analysis engine.
- GitHub — source control and optional automatic deployment through GitHub Actions.

The production Worker is `src/index.js`. The original Flask application remains in `app.py` for local development and backwards compatibility, but Cloudflare is the production target.

### Why this meets the project goal

```
Writer anywhere in the world
        |
        v
Cloudflare global network
        |
        +--> Static Magnolia Margin interface
        |
        +--> Worker API
                |
                v
             Cloudflare D1
                |
                +--> Users
                +--> Projects
                +--> Manuscripts
```

Nothing depends on the developer's PC being switched on. Manuscript data is stored in D1 rather than on a local disk.

**Database migrations.** `migrations/0002`–`0009` add snapshots, notes, reader comments, reactions and progress, personal reader invitations (`0007`, which also retires the old open share links), the sign-out-everywhere column (`0008`) and sign-in throttling (`0009`). The Worker also creates or upgrades these on first use, so existing deployments keep working without a manual step; to apply them explicitly run `npx wrangler d1 migrations apply magnoliamargin-db --remote`.

## Account security

Passwords are never stored as plaintext. The Cloudflare Worker hashes passwords with PBKDF2-SHA-256 using Web Crypto and stores only the derived hash. Login sessions use a signed, HttpOnly, Secure, SameSite=Lax cookie. **Settings ▸ Sign out everywhere else** turns away every other session (cookie or bearer token) at once. Five wrong passwords for an email lock it for 15 minutes (emails are kept only as hashes for this, and unknown emails behave the same).

## Manuscript analysis

The core analysis runs in the browser rather than consuming Worker CPU on every analysis request. `public/analysis.js` provides:
- word count;
- words used more than 3 times, excluding pronouns, prepositions, conjunctions and auxiliary verbs;
- passive-voice heuristics;
- too-fast pacing heuristics;
- too-slow/dragging passage heuristics;
- flat-dynamics heuristics.

This is deliberately a diagnostic heuristic system, not an infallible literary judgement engine. A flagged passage is a suggestion for editorial attention, not proof that the writing is wrong.

## Document import/export

Document parsing happens in the browser to keep the hosted Worker lightweight:
- TXT import uses the browser File API.
- DOCX import uses pinned Mammoth JS.
- PDF import uses pinned PDF.js.
- TXT, DOCX and PDF export are generated by the Worker (`src/exporters.js`, no dependencies).

## About the developer

Built by **Samira Ozturk**.
GitHub: https://github.com/ozturksamira
