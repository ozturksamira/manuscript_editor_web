// Browser test against the real Worker (src/index.js), served the way
// Cloudflare serves it: paths listed in wrangler.jsonc's run_worker_first go to
// the Worker, other paths that match a file in public/ are served directly, and
// everything else falls through to the Worker. Uses an in-memory SQLite
// database in place of D1. Catches routing bugs that page-only tests miss,
// such as a script URL being answered with an HTML page.
// Usage: node tests/live_routes_browser.spec.mjs
import { chromium } from "playwright";
import { createServer } from "node:http";
import { readFileSync, existsSync, statSync } from "node:fs";
import { extname, join, normalize } from "node:path";
import { DatabaseSync } from "node:sqlite";
import worker from "../src/index.js";

const port = 4178;
const root = new URL("..", import.meta.url).pathname;
const fail = (message) => { throw new Error(message); };

const sqlite = new DatabaseSync(":memory:");
for (const file of ["0001_initial.sql", "0002_snapshots_and_notes.sql", "0003_shares.sql", "0004_reader_comments.sql", "0005_reader_reactions.sql", "0006_reader_progress.sql", "0007_reader_invites.sql"]) sqlite.exec(readFileSync(join(root, "migrations", file), "utf8"));
const DB = {
  prepare(sql) {
    let values = [];
    const statement = {
      bind(...args) { values = args; return statement; },
      async first() { return sqlite.prepare(sql).get(...values) ?? null; },
      async all() { return { results: sqlite.prepare(sql).all(...values) }; },
      async run() {
        const info = sqlite.prepare(sql).run(...values);
        return { meta: { last_row_id: Number(info.lastInsertRowid), changes: Number(info.changes) } };
      },
    };
    return statement;
  },
};

const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css", ".png": "image/png", ".svg": "image/svg+xml" };
function staticFile(pathname) {
  const file = normalize(join(root, "public", decodeURIComponent(pathname)));
  if (!file.startsWith(join(root, "public")) || !existsSync(file) || !statSync(file).isFile()) return null;
  return new Response(readFileSync(file), { headers: { "Content-Type": TYPES[extname(file)] || "application/octet-stream" } });
}
const ASSETS = { fetch: async (request) => staticFile(new URL(request.url).pathname) || new Response("Not found", { status: 404 }) };
const env = { DB, ASSETS, SESSION_SECRET: "live-routes-test-secret" };

// run_worker_first patterns from wrangler.jsonc ("*" matches anything).
const config = JSON.parse(readFileSync(join(root, "wrangler.jsonc"), "utf8").replace(/^\s*\/\/.*$/gm, ""));
const patterns = config.assets.run_worker_first.map((pattern) => new RegExp("^" + pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*") + "$"));
const workerFirst = (pathname) => patterns.some((re) => re.test(pathname));

const server = createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${port}`);
  const body = ["GET", "HEAD"].includes(req.method) ? undefined : await new Promise((resolve) => { const chunks = []; req.on("data", (c) => chunks.push(c)); req.on("end", () => resolve(Buffer.concat(chunks))); });
  const request = new Request(url, { method: req.method, headers: req.headers, body });
  const response = (!workerFirst(url.pathname) && staticFile(url.pathname)) || await worker.fetch(request, env);
  const headers = {};
  response.headers.forEach((value, key) => { if (key !== "set-cookie") headers[key] = value; });
  const cookies = response.headers.getSetCookie ? response.headers.getSetCookie() : [];
  if (cookies.length) headers["set-cookie"] = cookies.map((cookie) => cookie.replace(/;\s*Secure/i, ""));
  res.writeHead(response.status, headers);
  res.end(Buffer.from(await response.arrayBuffer()));
});
await new Promise((resolve) => server.listen(port, "127.0.0.1", resolve));

try {
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}) });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("response", (response) => {
    const type = response.headers()["content-type"] || "";
    if (/\.m?js$/.test(new URL(response.url()).pathname) && response.url().startsWith(`http://localhost:${port}`) && !type.includes("javascript")) errors.push("Script served as " + type + ": " + response.url());
  });
  page.on("dialog", (dialog) => dialog.accept("Harbour Lights"));
  const base = `http://localhost:${port}`;

  await page.goto(base + "/login", { waitUntil: "domcontentloaded" });
  await page.locator("#authToggle").click();
  await page.locator("#emailInput").fill("routes@example.test");
  await page.locator("#passwordInput").fill("a-long-password");
  await page.locator("#authSubmit").click();
  await page.waitForURL(/\/projects/);
  await page.locator(".new").click();
  await page.waitForURL(/\/project\/harbour-lights\/$/);
  await page.waitForFunction(() => window.mmTools && window.mmPalette && window.mmCorkboard && window.mmNotes && window.styleChecker && window.thesaurus, null, { timeout: 10000 });

  // Writing tools are grouped; palette, theme and help sit in the top bar.
  const groups = await page.evaluate(() => Array.from(document.querySelectorAll(".utility-actions .tool-group")).map((group) => group.dataset.group + ":" + Array.from(group.querySelectorAll("button")).map((b) => b.id.replace("ToolButton", "")).join(",")));
  if (groups.join(" ") !== "edit:find,rewrite,history review:insights,view,notes write:sprint,focus") fail("Tool groups wrong: " + groups.join(" "));
  // Every tool is the same pill, and at desktop width they sit in one row.
  const toolShape = await page.evaluate(() => {
    const buttons = Array.from(document.querySelectorAll(".utility-actions button"));
    return { heights: new Set(buttons.map((b) => Math.round(b.getBoundingClientRect().height))).size, rows: new Set(buttons.map((b) => Math.round(b.getBoundingClientRect().top))).size };
  });
  if (toolShape.heights !== 1 || toolShape.rows !== 1) fail("Tool bar is uneven: " + JSON.stringify(toolShape));
  const topbarIcons = await page.evaluate(() => Array.from(document.querySelectorAll(".topbar .topbar-tools button")).map((b) => b.id).join(","));
  if (topbarIcons !== "paletteToolButton,themeToolButton,shortcutsToolButton") fail("Top bar icons wrong: " + topbarIcons);

  // Typing a heading with the shortcut keeps the caret in the new chapter.
  await page.locator("#richEditor").click();
  await page.keyboard.type("Chapter One");
  await page.keyboard.press("Control+Alt+Digit1");
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Mara felt the cold wind.");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Chapter Two");
  await page.keyboard.press("Control+Alt+Digit1");
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await page.keyboard.type("The lantern swung over the harbour.");
  const chapters = await page.evaluate(() => Array.from(editor.querySelectorAll(":scope > .mm-section")).map((section) => Array.from(section.children).map((node) => node.tagName + ":" + node.textContent).join("|")));
  if (chapters.join(" / ") !== "H1:Chapter One|P:Mara felt the cold wind. / H1:Chapter Two|P:The lantern swung over the harbour.") fail("Chapters built wrongly: " + chapters.join(" / "));

  // Scene breaks go after the paragraph, with the caret in a new paragraph.
  await page.locator('button[aria-label="Insert scene break"]').click();
  await page.keyboard.type("Later that night.");
  const withBreak = await page.evaluate(() => serializeEditorContent());
  if (!withBreak.endsWith("<p>The lantern swung over the harbour.</p><hr><p>Later that night.</p>")) fail("Scene break inserted wrongly: " + withBreak);

  // Sections follow the chapter level: a lone title above H2 chapters, and
  // subheads inside chapters, never start sections of their own.
  const sectionHeads = async (html) => page.evaluate((value) => { window.mmTools.setManuscriptHtml(value); return Array.from(editor.querySelectorAll(":scope > .mm-section")).map((section) => section.firstElementChild.tagName + ":" + section.firstElementChild.textContent); }, html);
  let heads = await sectionHeads("<h1>The Harbour</h1><p>A novel.</p><h2>One</h2><p>a</p><h3>Scene</h3><p>b</p><h2>Two</h2><p>c</p>");
  if (heads.join("|") !== "H1:The Harbour|H2:One|H2:Two") fail("Title should stay in the opening, H2 chapters should be sections: " + heads.join("|"));
  heads = await sectionHeads("<h1>One</h1><p>a</p><h2>Scene A</h2><p>b</p><h2>Scene B</h2><p>c</p><h1>Two</h1><p>d</p>");
  if (heads.join("|") !== "H1:One|H1:Two") fail("Subheads should stay inside their chapter: " + heads.join("|"));
  // Word count chip: words added this session, and the selection's count.
  const chip = () => page.locator("#wordCount").innerText();
  if (!/^\d[\d,]* words · \+\d+ this session$/.test(await chip())) fail("Session count missing: " + await chip());
  await page.evaluate(() => { const p = editor.querySelector("p"); const r = document.createRange(); r.selectNodeContents(p); getSelection().removeAllRanges(); getSelection().addRange(r); });
  await page.waitForFunction(() => /^1 of \d+ words selected$/.test(document.getElementById("wordCount").textContent), null, { timeout: 2000 }).catch(async () => fail("Selection count wrong: " + await chip()));
  if (!/manuscript page/.test(await page.locator("#wordCount").getAttribute("title") || "")) fail("Page estimate tooltip missing");

  // Tidy headings turns sentences marked as headings back into text.
  await sectionHeads("<h1>Chapter One</h1><p>a</p><h1>She looked at the sea and wondered if he would come.</h1><p>b</p><h1>Chapter Two</h1><p>c</p>");
  const tidied = await page.evaluate(() => window.mmTidyHeadings());
  heads = await page.evaluate(() => Array.from(editor.querySelectorAll(":scope > .mm-section")).map((section) => section.firstElementChild.textContent));
  if (tidied !== 1 || heads.join("|") !== "Chapter One|Chapter Two") fail("Tidy headings failed: " + tidied + " " + heads.join("|"));
  await page.locator("#undoToast .undo-button").click();
  if (await page.evaluate(() => editor.querySelectorAll(":scope > .mm-section").length) !== 3) fail("Tidy headings undo failed");
  // Replace all from an issue card clears that card without a re-analyse.
  await page.evaluate(() => window.mmTools.setManuscriptHtml("<h1>One</h1><p>" + "She looked at the sea. She looked away. She looked back. She looked down. ".repeat(3) + "</p>"));
  await page.locator("#analyseButton").click();
  const lookedCard = page.locator("#wordsView .issue-card", { hasText: "looked" });
  await lookedCard.first().waitFor();
  await lookedCard.first().locator("button", { hasText: "Replace" }).click();
  await page.locator("#replaceInput").fill("gazed");
  await page.locator("#replaceAll").click();
  await page.waitForFunction(() => !/looked/.test(document.getElementById("wordsView").textContent), null, { timeout: 3000 }).catch(() => fail("The replaced word's issue card stayed: " + "looked"));
  if (await page.locator("#staleBanner:not([hidden]), .stale-banner:not([hidden])").count()) fail("Stale banner shown after a refreshed analysis");
  await page.keyboard.press("Escape");

  // Watch words: the writer's own list is flagged, and Remove word deletes
  // the word with its space.
  await page.evaluate(() => window.mmTools.setManuscriptHtml("<h1>One</h1><p>She just knew. It was just late.</p>"));
  await page.locator("#analyseButton").click();
  await page.locator(".issue-tab", { hasText: "Style" }).click();
  await page.locator("#watchToggle").click();
  await page.locator("#watchInput").fill("Just, suddenly");
  await page.locator("#watchInput").press("Enter");
  const watchCards = page.locator("#styleView .style-kind-watch");
  await watchCards.first().waitFor({ timeout: 3000 });
  if (await watchCards.count() !== 2) fail("Watch words should flag both uses of just: " + await watchCards.count());
  if (!(await page.locator("#watchToggle").innerText()).includes("just, suddenly")) fail("Watch words summary missing");
  await watchCards.first().locator("button", { hasText: "Remove word" }).click();
  if (await page.evaluate(() => editor.querySelector("p").textContent) !== "She knew. It was just late.") fail("Remove word left: " + await page.evaluate(() => editor.querySelector("p").textContent));
  await page.evaluate(() => localStorage.removeItem("mm.watchWords"));
  await page.evaluate(() => document.execCommand("undo"));
  await page.evaluate((html) => window.mmTools.setManuscriptHtml(html), "<h1>Chapter One</h1><p>Mara felt the cold wind.</p><h1>Chapter Two</h1><p>The lantern swung over the harbour.</p>");

  await page.locator(".outline-item", { hasText: "Chapter Two" }).click();
  await page.waitForTimeout(800);
  await page.keyboard.press("Control+s");
  await page.locator("#saveStatus", { hasText: /Saved/ }).waitFor();
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => editor.querySelectorAll(":scope > .mm-section").length === 2, null, { timeout: 10000 });
  // The project reopens at the chapter you were last in.
  await page.waitForFunction(() => editor.querySelectorAll(":scope > .mm-section")[1].classList.contains("mm-section-active"), null, { timeout: 5000 }).catch(() => fail("Project should reopen at Chapter Two"));
  await page.locator(".toast, #toast", { hasText: "Picked up where you left off — Chapter Two" }).first().waitFor({ timeout: 5000 });
  // Corkboard synopsis: saved per chapter and shown in Contents.
  await page.evaluate(() => window.mmCorkboard.open());
  const synopsis = page.locator('.cork-card[data-chapter-index="1"] .cork-synopsis');
  await synopsis.fill("The lantern reveals the smugglers.");
  await synopsis.press("Enter");
  if ((await page.locator(".outline-item", { hasText: "Chapter Two" }).getAttribute("title")) !== "Chapter Two — The lantern reveals the smugglers.") fail("Synopsis not shown in Contents");
  // Synopses are saved to the account with the project's notes.
  await page.waitForFunction(async () => {
    const response = await fetch("/api/projects/" + activeProjectId + "/notes");
    const data = await response.json();
    return data.notes.synopses["Chapter Two"] === "The lantern reveals the smugglers.";
  }, null, { timeout: 5000, polling: 300 }).catch(() => fail("Synopsis was not synced to the account"));
  await page.evaluate(() => window.mmCorkboard.open());
  if (await synopsis.inputValue() !== "The lantern reveals the smugglers.") fail("Synopsis not kept");
  // Point of view and story time per chapter, synced and shown in Insights.
  await page.locator('.cork-card[data-chapter-index="1"] .cork-pov').fill("Mara");
  await page.locator('.cork-card[data-chapter-index="1"] .cork-when').fill("Day 3, night");
  await page.waitForFunction(async () => {
    const data = await (await fetch("/api/projects/" + activeProjectId + "/notes")).json();
    return data.notes.chapters["Chapter Two"] && data.notes.chapters["Chapter Two"].pov === "Mara" && data.notes.chapters["Chapter Two"].when === "Day 3, night";
  }, null, { timeout: 6000, polling: 300 }).catch(() => fail("Chapter POV was not synced"));
  await page.locator('.cork-card[data-chapter-index="1"] .cork-pov').press("Enter");
  await page.locator("#corkPovFilter .cork-pov-chip", { hasText: "Mara" }).click();
  if (!(await page.locator('.cork-card[data-chapter-index="0"]').getAttribute("class")).includes("pov-dimmed")) fail("POV filter should dim other chapters");
  if ((await page.locator('.cork-card[data-chapter-index="1"]').getAttribute("class")).includes("pov-dimmed")) fail("POV filter should keep Mara's chapter");
  if (process.env.SHOTS) await page.screenshot({ path: process.env.SHOTS + "/14b-cork-pov.png" });
  await page.locator("#corkPovFilter .cork-pov-chip", { hasText: "Mara" }).click();
  // Story order: cards sorted by their "When" rather than by the book.
  await page.locator('.cork-card[data-chapter-index="0"] .cork-when').fill("Day 5");
  await page.locator('#corkOrder [data-order="story"]').click();
  if (await page.locator("#corkGrid .cork-card").first().getAttribute("data-chapter-index") !== "1") fail("Story order should put Day 3 before Day 5");
  if (await page.locator("#corkGrid .cork-card.movable").count() !== 0) fail("Cards should not be draggable in story order");
  await page.locator('#corkOrder [data-order="book"]').click();
  if (await page.locator("#corkGrid .cork-card").first().getAttribute("data-chapter-index") !== "0") fail("Book order should come back");
  await page.keyboard.press("Escape");
  await page.evaluate(() => window.mmTools.showInsights());
  await page.locator("#povBalance .rhythm-label", { hasText: "Mara" }).waitFor({ timeout: 5000 }).catch(() => fail("POV balance missing from Insights"));
  await page.keyboard.press("Escape");

  await page.keyboard.press("Control+k");
  await page.locator("#paletteBackdrop.open").waitFor();
  await page.keyboard.press("Escape");
  // Submission check: finds problems, jumps to them and fixes quotes in one go.
  await page.evaluate(() => window.mmTools.setManuscriptHtml('<h1>Chapter One</h1><p>"Wait," she said. “Fine.” She met TK at the dock.</p><h1>Chapter Three</h1><p>' + "Words here. ".repeat(30) + "</p>"));
  await page.locator("#projectMenuButton").click();
  await page.locator('#projectMenu [data-action="readiness"]').click();
  await page.locator("#readinessBackdrop.open").waitFor();
  const failing = await page.locator(".readiness-item.warn").evaluateAll((items) => items.map((item) => item.dataset.check).join(","));
  if (failing !== "placeholders,empty,numbering,quotes") fail("Submission check found: " + failing);
  await page.locator('.readiness-item[data-check="quotes"] button', { hasText: "Make all quotes curly" }).click();
  await page.waitForFunction(() => !document.querySelector('.readiness-item[data-check="quotes"].warn'), null, { timeout: 3000 }).catch(() => fail("Quote fix did not clear the check"));
  if (!(await page.evaluate(() => editor.textContent)).includes("“Wait,” she said.")) fail("Quotes were not made curly: " + await page.evaluate(() => editor.textContent));
  await page.locator('.readiness-item[data-check="numbering"] button', { hasText: "Renumber chapters" }).click();
  await page.waitForFunction(() => !document.querySelector('.readiness-item[data-check="numbering"].warn'), null, { timeout: 3000 }).catch(() => fail("Renumbering did not clear the check"));
  if (await page.evaluate(() => Array.from(editor.querySelectorAll("h1")).map((h) => h.textContent).join("|")) !== "Chapter One|Chapter Two") fail("Chapters were not renumbered");
  await page.locator('.readiness-item[data-check="placeholders"] button', { hasText: "Show" }).click();
  await page.waitForFunction(() => Array.from(CSS.highlights.values()).some((highlight) => Array.from(highlight).some((range) => range.toString() === "TK")), null, { timeout: 3000 }).catch(() => fail("Show should highlight the placeholder"));
  await page.locator("#undoToast .undo-button").click().catch(() => {});

  // Story bible: entries with kinds, aliases, mentions, synced with notes.
  await page.evaluate(() => window.mmTools.setManuscriptHtml("<h1>Chapter One</h1><p>He saw Mara at the dock.</p><h1>Chapter Two</h1><p>The ferry was late. The Ferry’s horn sounded.</p>"));
  await page.locator("#projectMenuButton").click();
  await page.locator('#projectMenu [data-action="bible"]').click();
  await page.locator("#bibleBackdrop.open").waitFor();
  await page.locator("#bibleName").fill("ferry");
  await page.locator("#bibleKind").selectOption("object");
  await page.locator("#bibleAdd").click();
  const ferryCard = page.locator('.bible-card[data-name="ferry"]');
  if (await ferryCard.locator(".bible-meta").innerText() !== "2 mentions · first in “Chapter Two”") fail("Bible mentions wrong: " + await ferryCard.locator(".bible-meta").innerText());
  await ferryCard.locator(".bible-aliases").fill("the dock");
  await ferryCard.locator(".bible-aliases").press("Tab");
  if (await page.locator('.bible-card[data-name="ferry"] .bible-meta').innerText() !== "3 mentions · first in “Chapter One”") fail("Aliases should count: " + await page.locator('.bible-card[data-name="ferry"] .bible-meta').innerText());
  await page.locator('.bible-card[data-name="ferry"] .cast-note').fill("Runs twice a day.");
  await page.locator("#bibleName").fill("Saltmarsh");
  await page.locator("#bibleKind").selectOption("place");
  await page.locator("#bibleName").press("Enter");
  if (await page.locator(".bible-card").count() !== 2) fail("Two bible entries expected");
  await page.locator('#bibleTabs [data-kind="place"]').click();
  if (await page.locator(".bible-card").count() !== 1) fail("Kind filter should show one entry");
  if (process.env.SHOTS) await page.screenshot({ path: process.env.SHOTS + "/22b-bible.png" });
  await page.waitForFunction(async () => {
    const bible = (await (await fetch("/api/projects/" + activeProjectId + "/notes")).json()).notes.bible;
    return bible.length === 2 && bible.some((item) => item.name === "ferry" && item.kind === "object" && item.aliases === "the dock" && item.notes === "Runs twice a day.");
  }, null, { timeout: 6000, polling: 300 }).catch(() => fail("Story bible was not synced"));
  const bibleDoc = await page.evaluate(() => window.mmBible.markdown());
  for (const piece of ["# Harbour Lights — story bible", "### Objects", "- **ferry** (also: the dock): Runs twice a day.", "### Places", "- **Saltmarsh**", "## Outline", "- 2. Chapter Two"]) if (!bibleDoc.includes(piece)) fail("Story bible document missing " + piece + ":\n" + bibleDoc);
  const [bibleFile] = await Promise.all([page.waitForEvent("download"), page.locator("#bibleDownload").click()]);
  if (bibleFile.suggestedFilename() !== "harbour-lights-story-bible.md") fail("Bible file name: " + bibleFile.suggestedFilename());
  await page.keyboard.press("Escape");
  // Resting the pointer on a term with notes shows them.
  await page.evaluate(() => setActiveSection(1, true));
  const ferryBox = await page.evaluate(() => {
    const walker = document.createTreeWalker(document.querySelector(".mm-section-active"), NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      const at = node.nodeValue.indexOf("ferry");
      if (at < 0) continue;
      const range = document.createRange();
      range.setStart(node, at + 1);
      range.setEnd(node, at + 4);
      const rect = range.getBoundingClientRect();
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    }
    return null;
  });
  if (!ferryBox) fail("Could not find “ferry” to hover");
  await page.mouse.move(ferryBox.x, ferryBox.y);
  await page.locator("#nameNote:not([hidden])").waitFor({ timeout: 4000 }).catch(() => fail("Hovering a bible term should show its notes"));
  if (!(await page.locator("#nameNote").innerText()).includes("Runs twice a day.")) fail("Name note text wrong: " + await page.locator("#nameNote").innerText());
  await page.mouse.move(5, 5);
  await page.locator("#nameNote").waitFor({ state: "hidden", timeout: 3000 }).catch(() => fail("Name note should hide when the pointer leaves"));

  // Story structure: beats placed on the manuscript, with notes per beat.
  await page.evaluate(() => window.mmTools.setManuscriptHtml("<h1>Chapter One</h1><p>" + "Alpha word here. ".repeat(25) + "</p><h1>Chapter Two</h1><p>" + "Beta word there. ".repeat(25) + "</p><h1>Chapter Three</h1><p>" + "Gamma word again. ".repeat(100) + "</p>"));
  await page.locator("#projectMenuButton").click();
  await page.locator('#projectMenu [data-action="structure"]').click();
  await page.locator("#structureBackdrop.open").waitFor();
  await page.locator("#structureTemplate").selectOption("three-act");
  const midpoint = page.locator('.structure-beat[data-beat="midpoint"]');
  if (await midpoint.locator(".structure-where").innerText() !== "50% · Chapter Three") fail("Midpoint should fall in Chapter Three: " + await midpoint.locator(".structure-where").innerText());
  if (!(await midpoint.locator(".structure-snippet").innerText()).startsWith("“Gamma word again.")) fail("Midpoint snippet wrong: " + await midpoint.locator(".structure-snippet").innerText());
  if (await page.locator("#structureTimeline .structure-marker").count() !== 6) fail("Six beat markers expected");
  await midpoint.locator(".structure-beat-note").fill("The lantern shows the drowned.");
  await page.evaluate(() => localStorage.setItem("mm.target." + activeProjectId, "800"));
  await page.locator("#structureBasis").selectOption("target");
  if (await page.locator('.structure-beat[data-beat="climax"] .structure-where').innerText() !== "90% · not written yet") fail("Climax should not be written yet against an 800-word target");
  if (process.env.SHOTS) await page.screenshot({ path: process.env.SHOTS + "/22c-structure.png" });
  await page.waitForFunction(async () => {
    const structure = (await (await fetch("/api/projects/" + activeProjectId + "/notes")).json()).notes.structure;
    return structure.template === "three-act" && structure.basis === "target" && structure.notes.midpoint === "The lantern shows the drowned.";
  }, null, { timeout: 6000, polling: 300 }).catch(() => fail("Story structure was not synced"));
  await page.evaluate(() => localStorage.removeItem("mm.target." + activeProjectId));
  await midpoint.locator(".structure-snippet").click();
  await page.locator("#structureBackdrop.open").waitFor({ state: "detached" });

  // Milestones: passing 1,000 words is celebrated once, with a snapshot.
  if (JSON.stringify(await page.evaluate(() => [0, 999, 1000, 4999, 5000, 12500, 30001].map(window.mmMilestones.milestoneFor))) !== JSON.stringify([0, 0, 1000, 1000, 5000, 10000, 30000])) fail("Milestone steps wrong");
  await page.evaluate(() => { window.mmTools.setManuscriptHtml("<h1>Chapter One</h1><p>" + "The tide came in. ".repeat(260) + "</p>"); return saveProject(); });
  await page.locator(".toast", { hasText: "You've passed 1,000 words" }).first().waitFor({ timeout: 5000 }).catch(() => fail("Milestone toast missing"));
  await page.waitForFunction(() => window.mmSnapshots.list().some((item) => item.label === "Milestone: 1,000 words"), null, { timeout: 5000 }).catch(() => fail("Milestone snapshot missing"));

  // Offline: the status says so, the text is kept in this browser, and it
  // saves on its own when the connection comes back.
  await page.context().setOffline(true);
  await page.locator("#richEditor .mm-section-active p").last().click();
  await page.keyboard.press("End");
  await page.keyboard.type(" Written on a train.");
  await page.locator("#saveStatus", { hasText: "Offline" }).waitFor({ timeout: 8000 }).catch(async () => fail("Offline status missing: " + await page.locator("#saveStatus").innerText()));
  if (!(await page.evaluate(() => localStorage.getItem("mm.draft." + activeProjectId) || "")).includes("Written on a train.")) fail("Offline text should be kept in this browser");
  await page.context().setOffline(false);
  await page.locator("#saveStatus", { hasText: "Saved" }).waitFor({ timeout: 8000 }).catch(async () => fail("Should save when back online: " + await page.locator("#saveStatus").innerText()));
  if (!(await page.evaluate(async () => (await (await fetch("/api/projects/" + activeProjectId)).json()).project.content || "")).includes("Written on a train.")) fail("Offline text did not reach the server");
  // The writing log syncs with the account and merges across devices.
  const merged = await page.evaluate(() => window.mmActivity.merge(
    { "2026-01-02": { start: 10, last: 50, first: 100, at: 500 } },
    { "2026-01-02": { start: 5, last: 40, first: 50, at: 900 }, "2026-01-01": { start: 0, last: 5, first: 1, at: 2 } }));
  if (JSON.stringify(merged) !== JSON.stringify({ "2026-01-01": { start: 0, last: 5, first: 1, at: 2 }, "2026-01-02": { start: 5, last: 40, first: 50, at: 900 } })) fail("Writing log merge wrong: " + JSON.stringify(merged));
  await page.evaluate(() => window.mmActivity.sync(true));
  await page.waitForFunction(async () => {
    const activity = (await (await fetch("/api/projects/" + activeProjectId + "/notes")).json()).notes.activity;
    const d = new Date();
    const key = d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
    return activity[key] && activity[key].last > 0 && activity[key].at > 0;
  }, null, { timeout: 6000, polling: 300 }).catch(() => fail("Writing log was not synced to the account"));

  // Insights: repeated phrases across the manuscript, each one findable.
  await page.evaluate(() => window.mmTools.setManuscriptHtml("<h1>Chapter One</h1><p>She took a deep breath. He took a deep breath and waited.</p><h1>Chapter Two</h1><p>They took a deep breath. The sea was calm.</p>"));
  await page.evaluate(() => window.mmTools.showInsights());
  await page.locator("#phraseList .phrase-chip", { hasText: "took a deep breath" }).waitFor();
  if (await page.locator("#phraseList .phrase-chip").first().innerText() !== "took a deep breath\n×3" && (await page.locator("#phraseList .phrase-chip").first().innerText()).replace(/\s+/g, " ") !== "took a deep breath ×3") fail("Phrase chip wrong: " + await page.locator("#phraseList .phrase-chip").first().innerText());
  await page.locator("#phraseList .phrase-chip").first().click();
  if (await page.locator("#findInput").inputValue() !== "took a deep breath") fail("Phrase should open in Find");
  await page.keyboard.press("Escape");

  // Character notes kept only in this browser by an older version are adopted
  // into the account's notes once, and the browser copy is cleared.
  await page.evaluate(() => { localStorage.setItem("mm.cast." + activeProjectId, JSON.stringify({ notes: { Mara: "Legacy note." }, hidden: [], added: [] })); document.dispatchEvent(new CustomEvent("mm:project-loaded")); });
  await page.waitForFunction(async () => {
    const data = await (await fetch("/api/projects/" + activeProjectId + "/notes")).json();
    return data.notes.cast.notes.Mara === "Legacy note." && localStorage.getItem("mm.cast." + activeProjectId) === null;
  }, null, { timeout: 5000, polling: 300 }).catch(() => fail("Browser-only character notes were not adopted"));
  // Characters: names found in the text, notes kept per character, hide and add.
  await page.evaluate(() => window.mmTools.setManuscriptHtml("<h1>Chapter One</h1><p>Then Mara left. He saw Mara at the dock, and Mara waved.</p><h1>Chapter Two</h1><p>The ferry was late, and Jonas waited. Later Jonas and Mara spoke. Then Jonas left.</p>"));
  await page.locator("#projectMenuButton").click();
  await page.locator('#projectMenu [data-action="cast"]').click();
  await page.locator("#castBackdrop.open").waitFor();
  if ((await page.locator(".cast-name").allInnerTexts()).join("|") !== "Mara|Jonas") fail("Characters found: " + (await page.locator(".cast-name").allInnerTexts()).join("|"));
  if (await page.locator('.cast-card[data-name="Jonas"] .cast-cell.on').count() !== 1) fail("Jonas should be marked in one chapter");
  if (!(await page.locator('.cast-card[data-name="Mara"] .cast-meta').innerText()).startsWith("4 mentions · first in “Chapter One”")) fail("Mara meta wrong");
  // Lines of dialogue are attributed to the character named beside them.
  await page.evaluate(() => window.mmTools.setManuscriptHtml("<h1>Chapter One</h1><p>Then Mara left. He saw Mara at the dock, and Mara waved.</p><p>Mara set the cup down. “Not tonight.”</p><h1>Chapter Two</h1><p>The ferry was late, and Jonas waited. Later Jonas and Mara spoke. Then Jonas left.</p><p>“Why not?” Jonas asked.</p>"));
  await page.evaluate(() => window.mmCast.render());
  await page.locator('.cast-card[data-name="Mara"] .cast-lines-toggle', { hasText: "Their lines (1)" }).click();
  if (await page.locator('.cast-card[data-name="Mara"] .cast-line').innerText() !== "“Not tonight.”") fail("Mara's line wrong");
  if (!(await page.locator('.cast-card[data-name="Mara"] .cast-meta').innerText()).includes("· 1 line ·")) fail("Meta should count lines");
  await page.locator('.cast-card[data-name="Mara"] .cast-note').fill("Harbourmaster's daughter, 34.");
  await page.locator("#castAddInput").fill("The Ferryman");
  await page.keyboard.press("Enter");
  await page.locator('.cast-card[data-name="The Ferryman"]').waitFor();
  await page.locator('.cast-card[data-name="Jonas"] button', { hasText: "Hide" }).click();
  await page.locator("#castShowHidden", { hasText: "Show 1 hidden name" }).waitFor();
  await page.keyboard.press("Escape");
  await page.evaluate(() => window.mmCast.open());
  if (await page.locator('.cast-card[data-name="Mara"] .cast-note').inputValue() !== "Harbourmaster's daughter, 34.") fail("Character note should be kept");
  if (await page.locator('.cast-card[data-name="Jonas"]').count() !== 0) fail("Hidden name should stay hidden");
  // Rename a character everywhere: text, notes and all, as one undoable change.
  await page.evaluate(() => { window.__prompt = window.prompt; window.prompt = () => "Marla"; });
  await page.locator('.cast-card[data-name="Mara"] .cast-rename').click();
  await page.locator('.cast-card[data-name="Marla"]').waitFor({ timeout: 4000 }).catch(() => fail("Renamed character should be listed"));
  if (await page.locator('.cast-card[data-name="Marla"] .cast-note').inputValue() !== "Harbourmaster's daughter, 34.") fail("Notes should follow the new name");
  const renamedText = await page.evaluate(() => document.getElementById("richEditor").textContent);
  if (/\bMara\b/.test(renamedText) || (renamedText.match(/\bMarla\b/g) || []).length !== 5) fail("Rename should replace every mention: " + renamedText);
  await page.locator(".toast", { hasText: "Renamed 5 mentions to “Marla”" }).first().waitFor({ timeout: 3000 }).catch(() => fail("Rename toast missing"));
  await page.evaluate(() => { window.prompt = () => "Mara"; });
  await page.locator('.cast-card[data-name="Marla"] .cast-rename').click();
  await page.locator('.cast-card[data-name="Mara"]').waitFor({ timeout: 4000 });
  await page.evaluate(() => { window.prompt = window.__prompt; });
  await page.locator('.cast-card[data-name="Mara"] button', { hasText: "First mention" }).click();
  await page.waitForFunction(() => Array.from(CSS.highlights.values()).some((highlight) => Array.from(highlight).some((range) => range.toString() === "Mara")), null, { timeout: 3000 }).catch(() => fail("First mention should highlight the name"));
  if (process.env.SHOTS) { await page.evaluate(() => window.mmCast.open()); await page.locator("#castBackdrop.open").waitFor(); await page.screenshot({ path: process.env.SHOTS + "/22-characters.png" }); }
  await page.keyboard.press("Escape");

  // Two tabs: saving over a newer version asks first, keeps this window's
  // text in History, and Cancel opens the newer version.
  await page.keyboard.press("Control+s");
  await page.locator("#saveStatus", { hasText: /Saved/ }).waitFor();
  const otherContext = await browser.newContext();
  await otherContext.addCookies(await page.context().cookies());
  const other = await otherContext.newPage();
  await other.goto(page.url(), { waitUntil: "domcontentloaded" });
  await other.waitForFunction(() => window.mmTools && editor.querySelector("p"), null, { timeout: 10000 });
  await other.evaluate(() => { window.mmTools.setManuscriptHtml("<h1>Chapter One</h1><p>Written in the other tab.</p>"); return saveProject(); });
  await otherContext.close();
  await page.evaluate(() => window.mmTools.setManuscriptHtml("<h1>Chapter One</h1><p>Written in this tab.</p>"));
  let conflictMessage = "";
  page.removeAllListeners("dialog");
  page.once("dialog", (dialog) => { conflictMessage = dialog.message(); dialog.dismiss(); });
  const savedHere = await page.evaluate(() => saveProject());
  if (savedHere !== false || !conflictMessage.includes("changed in another tab")) fail("Conflict should ask before overwriting: " + conflictMessage);
  await page.waitForFunction(() => editor.textContent.includes("Written in the other tab."), null, { timeout: 5000 }).catch(() => fail("Cancel should open the newer version"));
  const kept = await page.evaluate(() => window.mmSnapshots.list().some((snap) => /save conflict/.test(snap.label || "") && /Written in this tab/.test(snap.content || snap.html || "")));
  if (!kept) fail("This window's text should be kept in History");
  page.on("dialog", (dialog) => dialog.accept("Harbour Lights"));

  // Split a chapter at the caret, then merge it back; numbering follows.
  await page.evaluate(() => window.mmTools.setManuscriptHtml("<h1>Chapter 1</h1><p>Morning.</p><p>Evening.</p><h1>Chapter 2</h1><p>Night.</p>"));
  await page.evaluate(() => { const p = editor.querySelectorAll("p")[1]; const r = document.createRange(); r.setStart(p.firstChild, 2); r.collapse(true); getSelection().removeAllRanges(); getSelection().addRange(r); });
  await page.evaluate(() => window.mmChapterTools.split());
  const afterSplit = await page.evaluate(() => Array.from(editor.querySelectorAll(":scope > .mm-section")).map((s) => s.textContent).join(" | "));
  if (afterSplit !== "Chapter 1Morning. | Chapter 2Evening. | Chapter 3Night.") fail("Split chapter wrong: " + afterSplit);
  await page.evaluate(() => window.mmChapterTools.merge());
  const afterMerge = await page.evaluate(() => Array.from(editor.querySelectorAll(":scope > .mm-section")).map((s) => s.textContent).join(" | "));
  if (afterMerge !== "Chapter 1Morning.Evening. | Chapter 2Night.") fail("Merge chapter wrong: " + afterMerge);

  // Cuts: a selected passage leaves the manuscript, waits in Notes ▸ Cuts,
  // and can be put back at the cursor.
  await page.evaluate(() => window.mmTools.setManuscriptHtml("<h1>Chapter One</h1><p>Keep this. Cut this darling sentence.</p><p>Last line.</p>"));
  await page.evaluate(() => {
    const node = Array.from(editor.querySelectorAll("p"))[0].firstChild;
    const start = node.nodeValue.indexOf("Cut this");
    const range = document.createRange();
    range.setStart(node, start);
    range.setEnd(node, node.nodeValue.length);
    editor.focus();
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  });
  await page.keyboard.press("Control+Alt+x");
  await page.waitForFunction(() => !editor.textContent.includes("darling"), null, { timeout: 3000 }).catch(() => fail("Cut passage should leave the manuscript"));
  await page.evaluate(() => window.mmNotes.open("cuts"));
  await page.locator(".cut-row .cut-text", { hasText: "Cut this darling sentence." }).waitFor();
  if (!(await page.locator(".cut-row .comment-meta").innerText()).startsWith("From “Chapter One” · 4 words")) fail("Cut meta wrong: " + await page.locator(".cut-row .comment-meta").innerText());
  if (await page.locator("#cutsTabCount").textContent() !== "1" || !await page.locator("#commentsTabCount").evaluate((node) => node.hidden)) fail("Notes tabs should count cuts, and hide a zero count");
  await page.waitForFunction(async () => (await (await fetch("/api/projects/" + activeProjectId + "/notes")).json()).notes.cuts.length === 1, null, { timeout: 5000, polling: 300 }).catch(() => fail("Cut should sync to the account"));
  await page.keyboard.press("Escape");
  await page.evaluate(() => {
    const node = Array.from(editor.querySelectorAll("p"))[1].firstChild;
    const range = document.createRange();
    range.setStart(node, node.nodeValue.length);
    editor.focus();
    window.getSelection().removeAllRanges();
    window.getSelection().addRange(range);
  });
  await page.evaluate(() => window.mmNotes.open("cuts"));
  await page.locator(".cut-row button", { hasText: "Put back at cursor" }).click();
  await page.waitForFunction(() => Array.from(editor.querySelectorAll("p"))[1].textContent.includes("Last line. Cut this darling sentence."), null, { timeout: 3000 }).catch(async () => fail("Put back should insert at the cursor: " + await page.evaluate(() => editor.innerHTML)));
  if (await page.evaluate(() => window.mmNotes.state().cuts.length) !== 0) fail("Put back should remove the cut");

  // Text above the first heading gets its own Contents entry, so it can't hide.
  await page.evaluate(() => window.mmTools.setManuscriptHtml("<p>A prologue with no heading.</p><h1>Chapter One</h1><p>One.</p><h1>Chapter Two</h1><p>Two.</p>"));
  await page.locator("#outlineList .outline-opening").waitFor({ timeout: 3000 }).catch(() => fail("Text before the first heading needs a Contents entry"));
  if (!(await page.locator("#outlineList .outline-opening").innerText()).startsWith("Opening (no heading)")) fail("Opening entry label wrong");
  await page.locator("#outlineList .outline-item", { hasText: "Chapter Two" }).click();
  if (await page.locator(".mm-section-active").innerText().then((t) => t.includes("prologue"))) fail("Chapter Two should be showing");
  await page.locator("#outlineList .outline-opening").click();
  await page.waitForFunction(() => document.querySelector(".mm-section-active") && document.querySelector(".mm-section-active").textContent.includes("A prologue with no heading."), null, { timeout: 3000 }).catch(() => fail("The opening should be reachable from Contents"));
  if (!(await page.locator("#outlineList .outline-opening").getAttribute("class")).includes("active")) fail("The opening entry should be marked active");
  { const navLabel = await page.locator("#sectionNavLabel").textContent(); if (!navLabel.startsWith("Opening (no heading)")) fail("Section nav should name the opening, got: " + navLabel); }
  // The browser's saved details stay out of the app's own boxes.
  const autofillable = await page.evaluate(() => Array.from(document.querySelectorAll("input, textarea")).filter((field) => !["password", "email", "file", "checkbox", "radio", "range", "hidden", "date", "color"].includes(field.type) && !["off", "name"].includes(field.getAttribute("autocomplete"))).map((field) => field.id || field.className));
  if (autofillable.length) fail("These boxes still invite autofill: " + autofillable.join(", "));

  // Beta readers: a personal invitation that opens on one device only, with
  // copying turned off, a watermark, and a note box beside each paragraph.
  await page.evaluate(() => window.mmTools.setManuscriptHtml("<h1>Chapter One</h1><p>The harbour was quiet.</p><hr><p>Morning came.</p><h1>Chapter Two</h1><p>The ferry was late.</p>"));
  await page.locator("#projectMenuButton").click();
  await page.locator('#projectMenu [data-action="share"]').click();
  await page.locator("#readerName").fill("Priya");
  await page.locator("#readerInvite").click();
  await page.locator("#inviteUrl").waitFor();
  const shareUrl = await page.locator("#inviteUrl").inputValue();
  if (!/\/read\/[A-Za-z0-9_-]{24}$/.test(shareUrl)) fail("Invitation link looks wrong: " + shareUrl);
  await page.locator(".reader-row .reader-status", { hasText: "Not opened yet" }).waitFor({ timeout: 5000 }).catch(() => fail("Roster should list the new reader"));
  if (process.env.SHOTS) await page.screenshot({ path: process.env.SHOTS + "/22b-invite.png" });
  // The author can preview the reader page; nothing is recorded.
  const previewHref = await page.locator("#readerPreview").getAttribute("href");
  const previewContext = await browser.newContext({ storageState: await page.context().storageState() });
  const previewPage = await previewContext.newPage();
  await previewPage.goto(new URL(previewHref, page.url()).toString(), { waitUntil: "domcontentloaded" });
  await previewPage.locator(".cover h1").waitFor({ timeout: 5000 }).catch(() => fail("Preview should show the manuscript"));
  if (!(await previewPage.locator("#privacyNote").innerText()).startsWith("Preview:")) fail("Preview should say so");
  if (!(await previewPage.locator("#watermark").count())) fail("Preview shows the watermark too");
  await previewPage.locator(".book p .para-note").first().click();
  await previewPage.locator("#commentText").fill("Testing");
  await previewPage.locator("#commentSend").click();
  await previewPage.locator(".toast", { hasText: "notes aren't sent" }).waitFor({ timeout: 3000 }).catch(() => fail("Preview notes should not be sent"));
  await previewContext.close();
  await page.keyboard.press("Escape");
  const readerContext = await browser.newContext();
  const reader = await readerContext.newPage();
  const readerErrors = [];
  reader.on("pageerror", (error) => readerErrors.push(error.message));
  reader.on("console", (message) => { if (message.type() === "error" && /Content Security Policy/.test(message.text())) readerErrors.push(message.text()); });
  await reader.goto(shareUrl, { waitUntil: "domcontentloaded" });
  // First the reader agrees to keep the draft confidential; no text until then.
  await reader.locator("#agreeButton").waitFor();
  if (await reader.locator(".book").count()) fail("No text before the agreement");
  if (!(await reader.locator(".agreement").innerText()).includes("in confidence with Priya")) fail("Agreement should name the reader");
  if (process.env.SHOTS) await reader.screenshot({ path: process.env.SHOTS + "/22c-agreement.png" });
  await reader.locator("#agreeButton").click();
  await reader.locator(".cover h1").waitFor();
  if (await reader.locator(".cover h1").innerText() !== "Harbour Lights") fail("Reader should show the title");
  if ((await reader.locator(".book h1").allInnerTexts()).join("|") !== "Chapter One|Chapter Two") fail("Reader should show the chapters");
  if (await reader.locator(".book hr").count() !== 1) fail("Scene break should carry over");
  if (await reader.locator("#chapterSelect option").count() !== 3) fail("Reader should offer a chapter menu");
  // Protection: a watermark with the reader's name, no copying, no selecting.
  if (!(await reader.locator("#watermark").count())) fail("Reader page needs a watermark");
  if (!(await reader.locator("#watermark").evaluate((node) => decodeURIComponent(getComputedStyle(node).backgroundImage))).includes("Priya")) fail("Watermark should carry the reader's name");
  await reader.evaluate(() => document.getElementById("watermark").remove());
  await reader.waitForFunction(() => document.getElementById("watermark"), null, { timeout: 2000 }).catch(() => fail("A deleted watermark should come back"));
  await reader.evaluate(() => { document.getElementById("watermark").style.display = "none"; });
  await reader.waitForFunction(() => getComputedStyle(document.getElementById("watermark")).display !== "none", null, { timeout: 2000 }).catch(() => fail("A hidden watermark should come back"));
  if (!(await reader.evaluate(() => getComputedStyle(document.querySelector(".book")).backgroundImage)).includes("svg")) fail("The text block carries the mark too");
  if (await reader.evaluate(() => getComputedStyle(document.querySelector(".book p")).userSelect) !== "none") fail("Text should not be selectable");
  if (await reader.evaluate(() => document.dispatchEvent(new Event("copy", { bubbles: true, cancelable: true })))) fail("Copy should be blocked");
  if (await reader.evaluate(() => document.querySelector(".book p").dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })))) fail("Right-click should be blocked");
  await reader.evaluate(() => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Shift", metaKey: true, shiftKey: true, bubbles: true })));
  if (!(await reader.evaluate(() => document.body.classList.contains("shielded")))) fail("Screenshot shortcut should hide the text");
  await reader.waitForFunction(() => !document.body.classList.contains("shielded"), null, { timeout: 4000 }).catch(() => fail("Text should come back after the shortcut"));
  await reader.locator("#larger").click();
  if (await reader.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--size").trim()) !== "21px") fail("Text size should grow");
  if (await reader.locator("#timeLeft").textContent() !== "") fail("Time left should wait until reading starts");
  await reader.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
  await reader.waitForFunction(() => document.getElementById("timeLeft").textContent === "Almost done", null, { timeout: 3000 }).catch(() => fail("Time left should say almost done at the end"));
  await reader.evaluate(() => scrollTo(0, 0));
  if (process.env.SHOTS) await reader.screenshot({ path: process.env.SHOTS + "/23-reader.png" });
  // Text pulled out of the page (say, through developer tools) still carries the reader's invisible mark.
  const leaked = await reader.evaluate(() => Array.from(document.querySelectorAll(".book p")).map((p) => p.firstChild.nodeValue).join("\n"));
  if (!/\u2060[\u200b\u200c]{16}\u2060/.test(leaked)) fail("Reader text should carry a trace mark");
  // The forwarded link is useless on another device.
  const thiefContext = await browser.newContext();
  const thief = await thiefContext.newPage();
  await thief.goto(shareUrl, { waitUntil: "domcontentloaded" });
  await thief.locator(".message h1", { hasText: "Open on another device" }).waitFor({ timeout: 5000 }).catch(() => fail("A second device should be refused"));
  if (await thief.locator(".book p").count()) fail("A second device should see no text");
  await thiefContext.close();
  // A note beside the paragraph; the author sees it in Notes, under the invite's name.
  await reader.locator(".book p .para-note").first().click();
  await reader.locator("#commentBox").waitFor();
  await reader.locator("#commentText").fill("I'd like more of the harbour here.");
  if (process.env.SHOTS) await reader.screenshot({ path: process.env.SHOTS + "/24-reader-comment.png" });
  await reader.locator("#commentSend").click();
  await reader.locator(".toast", { hasText: "Sent to the author" }).waitFor();
  if (!(await reader.locator(".book p .para-note").first().getAttribute("class")).includes("noted")) fail("Noted paragraph should be marked");
  await reader.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await reader.waitForFunction(() => { try { return JSON.parse(localStorage.getItem("mm.readReported." + location.pathname.split("/")[2])).finished === true; } catch { return false; } }, null, { timeout: 6000 }).catch(() => fail("Reader progress was not reported"));
  // A one-tap reaction, no note needed; the author sees it in Insights.
  await reader.locator(".toast", { hasText: "Sent to the author" }).waitFor({ state: "detached", timeout: 8000 }).catch(() => {});
  await reader.locator(".book p .para-note").first().click();
  await reader.locator('.reaction-chip[data-reaction="slow"]').click();
  if (await reader.locator('.reaction-chip[data-reaction="slow"]').getAttribute("aria-pressed") !== "true") fail("Reaction chip should toggle on");
  if (process.env.SHOTS) await reader.screenshot({ path: process.env.SHOTS + "/24b-reader-reaction.png" });
  await reader.locator("#commentSend").click();
  await reader.locator(".toast", { hasText: "Sent to the author" }).waitFor();
  await page.evaluate(() => window.mmNotes.reloadReaderComments());
  await page.waitForFunction(() => document.getElementById("notesBadge").textContent === "1", null, { timeout: 3000 }).catch(async () => fail("Notes badge should count the reader comment: " + await page.locator("#notesBadge").innerText()));
  if (await page.locator("#commentsTabCount").textContent() !== "1") fail("Comments tab should count the reader comment");
  await page.evaluate(() => window.mmNotes.open());
  await page.locator(".comment-row.reader .reader-tag", { hasText: "Reader · Priya" }).waitFor();
  if (await page.locator(".comment-row.reader .comment-quote").innerText() !== "The harbour was quiet.") fail("Reader comment should quote the paragraph");
  // With the writer's own comments too, Notes filters by who wrote them.
  await page.evaluate(() => { window.mmNotes.state().comments.push({ id: "own-1", quote: "Morning came.", prefix: "", suffix: "", text: "Mine", created_at: new Date().toISOString(), resolved: false }); window.mmNotes.open(); });
  await page.locator("#commentVoice").waitFor({ timeout: 3000 }).catch(() => fail("Notes should offer a filter by voice"));
  if (await page.locator(".comment-row").count() !== 2) fail("Both comments should show by default");
  await page.locator("#commentVoice").selectOption("Priya");
  if (await page.locator(".comment-row").count() !== 1 || await page.locator(".comment-row:not(.reader)").count()) fail("Filter should show only Priya's comments");
  await page.locator("#commentVoice").selectOption("");
  if (await page.locator(".comment-row.reader").count() || await page.locator(".comment-row").count() !== 1) fail("Filter should show only your comments");
  await page.evaluate(() => { const state = window.mmNotes.state(); state.comments = state.comments.filter((c) => c.id !== "own-1"); window.mmNotes.open(); });
  if (await page.locator("#commentVoice").count()) fail("One voice needs no filter");
  await page.locator(".comment-row.reader button", { hasText: "Show" }).click();
  await page.waitForFunction(() => Array.from(CSS.highlights.values()).some((highlight) => Array.from(highlight).some((range) => range.toString() === "The harbour was quiet.")), null, { timeout: 3000 }).catch(() => fail("Show should find the reader's paragraph"));
  await page.evaluate(() => window.mmNotes.open());
  await page.locator(".comment-row.reader button", { hasText: "Resolve" }).click();
  await page.waitForFunction(() => document.getElementById("notesBadge").hidden, null, { timeout: 3000 }).catch(() => fail("Resolving should clear the badge"));
  await page.keyboard.press("Escape");
  await page.evaluate(() => window.mmTools.showInsights());
  await page.locator("#reactionTable .reaction-cell.has.slow", { hasText: "1" }).waitFor({ timeout: 5000 }).catch(() => fail("Reader reaction missing from Insights"));
  if (!(await page.locator("#readerFunnelSummary").innerText()).includes("1 reader has started reading · 1 reached the end")) fail("Funnel summary wrong: " + await page.locator("#readerFunnelSummary").innerText());
  if (await page.locator("#readerFunnel .rhythm-row").count() !== 2) fail("Funnel should list both chapters");
  if (!(await page.locator("#reactionTrouble li").first().innerText()).includes("The harbour was quiet.")) fail("Slow passage should be listed");
  if (process.env.SHOTS) await page.screenshot({ path: process.env.SHOTS + "/24c-reactions-insights.png" });
  await page.locator("#clearReactions").click();
  await page.waitForFunction(() => window.mmNotes.readerReactions().length === 0 && window.mmNotes.readerProgress().length === 0, null, { timeout: 5000 }).catch(() => fail("Clearing reactions failed"));
  await page.keyboard.press("Escape");
  // Overall thoughts at the end of the book, not tied to a paragraph.
  await reader.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await reader.locator("#overallButton").click();
  if (await reader.locator("#commentBox h2").innerText() !== "Your overall thoughts") fail("Overall box title wrong");
  if (await reader.locator("#reactionRow").isVisible()) fail("Reactions need a paragraph, so they're hidden for overall thoughts");
  await reader.locator("#commentText").fill("Loved the ending; the middle dragged a little.");
  await reader.locator("#commentSend").click();
  await reader.locator(".toast", { hasText: "Sent to the author" }).waitFor();
  await page.evaluate(() => window.mmNotes.reloadReaderComments());
  await page.evaluate(() => window.mmNotes.open());
  await page.locator(".comment-row.overall .reader-tag", { hasText: "Reader · Priya · overall thoughts" }).waitFor({ timeout: 5000 }).catch(() => fail("Overall thoughts missing from Notes"));
  const commentsDoc = await page.evaluate(() => window.mmNotes.commentsMarkdown());
  for (const piece of ["# Harbour Lights — comments", "## Chapter One", "> The harbour was quiet.", "**Reader (Priya)** · resolved: I'd like more of the harbour here.", "## Overall", "**Reader (Priya)**: Loved the ending; the middle dragged a little."]) if (!commentsDoc.includes(piece)) fail("Comments document missing " + piece + ":\n" + commentsDoc);
  const [commentsFile] = await Promise.all([page.waitForEvent("download"), page.locator("#commentsDownload").click()]);
  if (commentsFile.suggestedFilename() !== "harbour-lights-comments.md") fail("Comments file name: " + commentsFile.suggestedFilename());
  await page.locator(".comment-row.overall button", { hasText: "Resolve" }).click();
  await page.keyboard.press("Escape");
  // Removing the reader ends the invitation at once.
  await page.evaluate(() => window.mmShare.open());
  await page.locator(".reader-row .reader-status", { hasText: "Reading on one device" }).waitFor({ timeout: 5000 }).catch(() => fail("Roster should show the claimed device"));
  if (!(await page.locator(".reader-row .reader-status").innerText()).includes("1 attempt to open it on another device")) fail("Roster should warn about the other device: " + await page.locator(".reader-row .reader-status").innerText());
  await page.locator(".br-trace summary").click();
  await page.locator("#traceText").fill(leaked);
  await page.locator("#traceCheck").click();
  if (!(await page.locator("#traceResult").innerText()).includes("came from Priya's copy")) fail("Trace should name the reader: " + await page.locator("#traceResult").innerText());
  await page.locator("#traceText").fill("The harbour was quiet.");
  await page.locator("#traceCheck").click();
  if (!(await page.locator("#traceResult").innerText()).startsWith("No trace marks found")) fail("Clean text has no marks");
  await page.locator(".reader-row .reader-pause").click();
  await page.locator(".reader-row .reader-status", { hasText: "Paused" }).waitFor({ timeout: 5000 }).catch(() => fail("Roster should show the pause"));
  await reader.reload({ waitUntil: "domcontentloaded" });
  await reader.locator(".message h1", { hasText: "Reading is paused" }).waitFor({ timeout: 5000 }).catch(() => fail("A paused reader should see the pause note"));
  await page.locator(".reader-row .reader-pause", { hasText: "Resume" }).click();
  await page.locator(".reader-row .reader-status", { hasText: "Reading on one device" }).waitFor({ timeout: 5000 }).catch(() => fail("Resume should restore reading"));
  await page.locator(".reader-row .reader-remove").click();
  await page.locator("#readersNote", { hasText: "No readers yet" }).waitFor({ timeout: 5000 }).catch(() => fail("Removed reader should leave the roster"));
  await reader.reload({ waitUntil: "domcontentloaded" });
  await reader.locator(".message h1", { hasText: "withdrawn" }).waitFor();
  if (readerErrors.length) fail("Reader errors: " + readerErrors.join(" | "));
  await readerContext.close();
  await page.keyboard.press("Escape");

  // Pitch kit: word counts against the usual lengths, saved with the notes.
  await page.locator("#projectMenuButton").click();
  await page.locator('#projectMenu [data-action="pitch"]').click();
  await page.locator("#pitchBackdrop.open").waitFor();
  if (!(await page.locator("#pitchFacts").innerText()).includes("complete at about")) fail("Pitch kit should state the rounded length");
  await page.locator("#pitch-logline").fill("When a lighthouse keeper finds a lantern that shows the drowned, she must choose between the living and the lost.");
  if (await page.locator("#pitchCount-logline").innerText() !== "20 words · aim for 15–35") fail("Logline count wrong: " + await page.locator("#pitchCount-logline").innerText());
  if (!(await page.locator("#pitchCount-logline").getAttribute("class")).includes("ok")) fail("A 20-word logline is in range");
  await page.locator("#pitch-query").fill("Too short.");
  if (process.env.SHOTS) await page.screenshot({ path: process.env.SHOTS + "/25-pitch.png" });
  if (!(await page.locator("#pitchCount-query").getAttribute("class")).includes("under")) fail("A two-word query is too short");
  await page.waitForFunction(async () => (await (await fetch("/api/projects/" + activeProjectId + "/notes")).json()).notes.pitch.logline.startsWith("When a lighthouse keeper"), null, { timeout: 5000, polling: 300 }).catch(() => fail("Pitch kit should sync"));
  await page.keyboard.press("Escape");

  // Account menu: Settings can sign out every other device; this one stays.
  await page.locator("#accountButton").click();
  await page.locator("#accountMenu .settings-button").click();
  await page.locator("#signOutOthers").click();
  await page.locator("#signOutOthersStatus", { hasText: "Every other browser and device" }).waitFor({ timeout: 5000 }).catch(() => fail("Sign out everywhere else failed"));
  if (await page.evaluate(async () => (await fetch("/api/account")).status) !== 200) fail("This device should stay signed in");
  await page.keyboard.press("Escape");
  await page.evaluate(() => typeof closeSettings === "function" && closeSettings());
  await page.locator("#accountButton").click();
  await Promise.all([page.waitForURL(/\/projects\/\?tab=readers&project=\d+/), page.locator("#accountMenu a", { hasText: "Beta readers" }).click()]);
  await page.locator("#readersPanel").waitFor();
  if (await page.locator("#readersProject").inputValue() !== String(await page.evaluate(() => new URLSearchParams(location.search).get("project")))) fail("Beta readers tab should open on the edited project");
  await page.goBack();
  await page.waitForFunction(() => window.mmTools && window.mmNotes, null, { timeout: 10000 });

  // Project menu: duplicate, then delete the copy.
  const projectCount = await page.locator("#projectSelect option").count();
  await page.locator("#projectMenuButton").click();
  if (process.env.SHOTS) await page.screenshot({ path: process.env.SHOTS + "/26-menu.png" });
  for (let i = 0; i < 9; i += 1) await page.keyboard.press("ArrowDown");
  if (await page.evaluate(() => document.activeElement.dataset.action) !== "duplicate") fail("Arrow keys should move through the project menu");
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => /\(copy\)$/.test(document.getElementById("titleInput").value), null, { timeout: 5000 }).catch(() => fail("Duplicate from the project menu failed"));
  if (await page.locator("#projectSelect option").count() !== projectCount + 1) fail("Duplicate should add a project: " + (await page.locator("#projectSelect option").allInnerTexts()).join("|"));
  await page.locator("#projectMenuButton").click();
  await page.locator('#projectMenu [data-action="delete"]').click();
  await page.waitForFunction((count) => document.querySelectorAll("#projectSelect option").length === count, projectCount, { timeout: 5000 }).catch(() => fail("Delete from the project menu failed"));
  await page.waitForFunction(() => document.getElementById("titleInput").value === "Harbour Lights", null, { timeout: 5000 }).catch(() => fail("After deleting the copy, the original should open"));

  // Search inside every manuscript from the projects page; a snippet opens
  // the project with the passage found.
  await page.evaluate(() => saveProject());
  await page.goto(new URL("/projects", page.url()).toString(), { waitUntil: "domcontentloaded" });
  // The writing log reached the server on the way out, so the cards show
  // today's words even in a browser that has never seen this project.
  await page.evaluate(() => Object.keys(localStorage).filter((key) => key.startsWith("mm.activity.")).forEach((key) => localStorage.removeItem(key)));
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.locator(".card-spark").first().waitFor({ timeout: 5000 }).catch(() => fail("Cards should show the synced writing log"));
  await page.locator("#projectSearch").fill("ferry wa");
  await page.locator(".text-snippet", { hasText: "ferry was late" }).waitFor({ timeout: 5000 }).catch(() => fail("Text search found nothing"));
  if (await page.locator(".text-snippet .snippet-chapter").first().innerText() !== "CHAPTER TWO" && await page.locator(".text-snippet .snippet-chapter").first().textContent() !== "Chapter Two") fail("Snippet should name its chapter");
  if (process.env.SHOTS) await page.screenshot({ path: process.env.SHOTS + "/27-text-search.png" });
  await page.locator(".text-snippet").first().click();
  await page.waitForURL(/\/project\//);
  await page.waitForFunction(() => { const bar = document.getElementById("findInput"); return bar && bar.value === "ferry wa" && !location.search.includes("find="); }, null, { timeout: 8000 }).catch(() => fail("Opening a search result should find the passage"));
  if (errors.length) fail("Page errors: " + errors.join(" | "));
  await browser.close();
  console.log("Live routes browser tests passed.");
} finally {
  server.close();
}
