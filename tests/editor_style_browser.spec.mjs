// Browser test for the style checks, thesaurus, command palette, writing
// sprints, readability lens, account snapshots and modal focus handling.
// Usage: node tests/editor_style_browser.spec.mjs [screenshot-directory]
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";

const port = 4176;
const shots = process.argv[2] || "";
if (shots) mkdirSync(shots, { recursive: true });
const server = spawn("python", ["-m", "http.server", String(port), "--directory", "public"], { stdio: "ignore" });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const fail = (message) => { throw new Error(message); };

const content = [
  "<h1>Chapter One</h1>",
  "<p>It was a dark and stormy night. Mara felt the cold, dark, silent wind against the glass. She was very tired.</p>",
  "<p>The ethereal, luminous moon cast shimmering, gossamer threads across the verdant meadow, glistening resplendently.</p>",
  "<p>“Get out,” he hissed. “Fine,” she said softly. She looked at the door. She looked at the window. She looked at the lamp. She looked away.</p>",
  "<h1>Chapter Two</h1>",
  "<p>The lantern swung over the harbour, and the harbour lights blinked back at it as the ferry turned for home. Short one.</p>",
].join("");

let savedContent = "";
const serverSnapshots = [];
let serverNotes = { comments: [], notebook: "" };
try {
  await sleep(800);
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}) });
  const page = await browser.newPage({ viewport: { width: 1440, height: 950 } });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("dialog", (dialog) => dialog.accept());
  await page.route("**/api/account", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ email: "writer@example.test" }) }));
  await page.route(/\/api\/projects\/1\/snapshots(\/\d+)?$/, async (route) => {
    const request = route.request();
    const match = request.url().match(/snapshots\/(\d+)$/);
    if (request.method() === "POST") {
      const body = JSON.parse(request.postData() || "{}");
      const snapshot = { id: serverSnapshots.length + 1, label: body.label, content: body.content, word_count: body.word_count || 0, created_at: new Date().toISOString() };
      serverSnapshots.unshift(snapshot);
      await route.fulfill({ status: 201, contentType: "application/json", body: JSON.stringify({ snapshot: { ...snapshot, content: undefined } }) });
    } else if (request.method() === "DELETE") {
      const index = serverSnapshots.findIndex((s) => s.id === Number(match[1]));
      if (index >= 0) serverSnapshots.splice(index, 1);
      await route.fulfill({ status: 200, contentType: "application/json", body: "{\"status\":\"deleted\"}" });
    } else if (match) {
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ snapshot: serverSnapshots.find((s) => s.id === Number(match[1])) }) });
    } else {
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ snapshots: serverSnapshots.map((s) => ({ ...s, content: undefined })) }) });
    }
  });
  await page.route("**/api/projects/1/notes", async (route) => {
    if (route.request().method() === "PUT") serverNotes = JSON.parse(route.request().postData()).notes;
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ notes: serverNotes }) });
  });
  await page.route("**/api/projects/1", async (route) => {
    if (route.request().method() === "POST") {
      savedContent = JSON.parse(route.request().postData() || "{}").content || "";
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ status: "success", slug: "style", url: "/project/style/" }) });
      return;
    }
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ project: { id: 1, title: "Style", slug: "style", url: "/project/style/", content: savedContent || content, analysis: {} } }) });
  });
  await page.route("**/api/projects", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ projects: [{ id: 1, title: "Style", slug: "style", url: "/project/style/" }] }) }));
  await page.addInitScript(() => localStorage.clear());
  await page.goto(`http://127.0.0.1:${port}/editor.html`, { waitUntil: "domcontentloaded" });
  await page.locator(".mm-section").first().waitFor();
  await page.waitForFunction(() => window.styleChecker && window.thesaurus && document.getElementById("findToolButton"));

  // Style tab: purple prose, clichés, filter words, intensifier fix.
  await page.locator("#analyseButton").click();
  await page.waitForFunction(() => document.getElementById("analysisStatus").textContent.includes("found"));
  await page.locator("#styleTab").click();
  const styleTitles = await page.locator("#styleView .issue-word").allInnerTexts();
  for (const expected of ["Cliché", "Filter word", "Stacked adjectives", "Purple prose", "Showy dialogue tag", "Adverb in dialogue tag", "Weak intensifier", "Repetitive openings"]) {
    if (!styleTitles.includes(expected)) fail("Style note missing: " + expected + " in " + styleTitles.join(", "));
  }
  if (Number(await page.locator("#styleCount").innerText()) !== styleTitles.length) fail("Style count does not match the cards");
  await page.locator(".style-filter", { hasText: "Cliché" }).click();
  if (await page.locator("#styleView .issue-card").count() !== 1) fail("Style filter should show one cliché");
  if (shots) await page.locator(".issues-panel").screenshot({ path: shots + "/10-style-tab.png" });
  await page.locator(".style-filter", { hasText: "All" }).click();
  await page.locator("#styleView .issue-action", { hasText: "Use “exhausted”" }).click();
  await page.waitForFunction(() => document.getElementById("richEditor").textContent.includes("She was exhausted."));
  if (await page.locator("#styleView .issue-word", { hasText: "Weak intensifier" }).count()) fail("Applied fix should leave the list");

  // Synonyms on overused words, prefilled into Find & Replace.
  await page.locator(".issue-tab", { hasText: "Words" }).click();
  const lookedCard = page.locator("#wordsView .issue-card", { hasText: "looked" });
  await lookedCard.locator(".synonym-chip", { hasText: "glanced" }).click();
  if (await page.locator("#replaceInput").inputValue() !== "glanced") fail("Synonym chip should fill the replace box");
  if (await page.locator("#findInput").inputValue() !== "looked") fail("Synonym chip should search for the word");
  await page.keyboard.press("Escape");

  // Snapshots sync to the account and can be compared with the current text.
  await page.locator("#historyToolButton").click();
  await page.locator("#snapshotLabel").fill("Clean copy");
  await page.locator("#snapshotSave").click();
  await page.waitForFunction(() => document.getElementById("snapshotStatus").textContent.includes("Synced"));
  await page.waitForFunction(() => Array.from(document.querySelectorAll(".snapshot-row")).some((row) => row.textContent.includes("Clean copy") && row.querySelector(".snapshot-badge.synced")));
  if (!serverSnapshots.some((s) => s.label === "Clean copy" && s.content.includes("She was exhausted."))) fail("Snapshot should be uploaded to the account");
  await page.keyboard.press("Escape");
  await page.locator(".mm-section-active p").last().click();
  await page.keyboard.press("End");
  await page.keyboard.type(" A brand new ending.");
  await page.locator("#historyToolButton").click();
  await page.locator(".snapshot-row", { hasText: "Clean copy" }).locator(".issue-action", { hasText: "Compare" }).click();
  await page.locator("#compareBackdrop.open").waitFor();
  if (!(await page.locator("#compareBody ins").allInnerTexts()).join(" ").includes("ending.")) fail("Compare should highlight the added words");
  if (!(await page.locator("#compareSummary").innerText()).includes("1 paragraph changed")) fail("Compare summary wrong: " + await page.locator("#compareSummary").innerText());
  if (!(await page.locator("#compareSummary").innerText()).includes("+4 words")) fail("Compare should count the four new words: " + await page.locator("#compareSummary").innerText());
  if (shots) await page.locator("#compareBackdrop .tool-modal").screenshot({ path: shots + "/11-compare.png" });
  await page.locator("#compareRestore").click();
  await page.waitForFunction(() => !document.getElementById("richEditor").textContent.includes("A brand new ending."));
  await page.keyboard.press("Escape");

  // Command palette: open with Ctrl+K, filter, run a command.
  await page.locator("#richEditor h1").first().click();
  await page.keyboard.press("Control+k");
  await page.locator("#paletteBackdrop.open").waitFor();
  await page.keyboard.type("go chapter two");
  if (!(await page.locator(".palette-item.active").innerText()).includes("Chapter Two")) fail("Palette should rank the chapter first");
  if (shots) await page.locator(".palette").screenshot({ path: shots + "/12-palette.png" });
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => document.querySelector(".mm-section-active").textContent.includes("Chapter Two"));
  if (await page.locator("#paletteBackdrop.open").count()) fail("Palette should close after running a command");

  // Insights: writing streak grid and the focus trap inside the dialog.
  await page.keyboard.press("Control+k");
  await page.keyboard.type("insights");
  await page.keyboard.press("Enter");
  await page.locator("#insightsBackdrop.open").waitFor();
  if (await page.locator("#activityGrid .activity-cell").count() !== 84) fail("Streak grid should show 12 weeks");
  const csv = await page.evaluate(() => window.mmActivity.csv());
  if (!/^date,words at start,words at end,net words\r\n\d{4}-\d{2}-\d{2},\d+,\d+,-?\d+\r\n/.test(csv)) fail("Writing log CSV wrong: " + JSON.stringify(csv));
  const [logFile] = await Promise.all([page.waitForEvent("download"), page.locator("#activityCsv").click()]);
  if (!logFile.suggestedFilename().endsWith("-writing-log.csv")) fail("Writing log file name: " + logFile.suggestedFilename());
  await page.locator("#targetInput").fill("1000");
  await page.locator("#targetInput").press("Enter");
  await page.locator("#targetInput").blur();
  await page.waitForFunction(() => document.getElementById("targetLine") && /of 1,000 words \(\d+%\)/.test(document.getElementById("targetLine").textContent));
  if (await page.evaluate(() => localStorage.getItem("mm.target.1")) !== "1000") fail("Manuscript target should be saved");
  // A deadline turns the target into words per day.
  const inTen = await page.evaluate(() => { const d = new Date(Date.now() + 9 * 86400000); return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); });
  await page.locator("#deadlineInput").fill(inTen);
  await page.locator("#deadlinePlan").waitFor({ timeout: 3000 }).catch(() => fail("Deadline plan missing"));
  if (!/words a day for (9|10) days/.test(await page.locator("#deadlinePlan").innerText())) fail("Deadline plan wrong: " + await page.locator("#deadlinePlan").innerText());
  for (let i = 0; i < 25; i += 1) await page.keyboard.press("Tab");
  if (!await page.evaluate(() => document.getElementById("insightsBackdrop").contains(document.activeElement))) fail("Tab should stay inside the open dialog: " + await page.evaluate(() => { const a = document.activeElement; return a.tagName + "#" + a.id + "." + a.className + " | open: " + Array.from(document.querySelectorAll(".modal-backdrop.open,.palette-backdrop.open")).map((n) => n.id).join(",") + " | parent: " + (a.closest("[id]") || {}).id; }));
  await page.keyboard.press("Shift+Tab");
  if (!await page.evaluate(() => document.getElementById("insightsBackdrop").contains(document.activeElement))) fail("Shift+Tab should stay inside the open dialog");
  await page.keyboard.press("Escape");
  await page.locator("#insightsBackdrop.open").waitFor({ state: "detached" });

  // Synonym bubble on a selected word, replacing it in place.
  await page.locator(".outline-item", { hasText: "Chapter One" }).click();
  await page.evaluate(() => {
    const walker = document.createTreeWalker(document.querySelector(".mm-section-active"), NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      const at = node.nodeValue.indexOf("looked");
      if (at >= 0) {
        const range = document.createRange();
        range.setStart(node, at); range.setEnd(node, at + 6);
        document.getElementById("richEditor").focus();
        const selection = getSelection(); selection.removeAllRanges(); selection.addRange(range);
        return;
      }
    }
  });
  await page.locator("#synonymBubble:not([hidden])").waitFor();
  if (shots) await page.screenshot({ path: shots + "/13-synonym-bubble.png" });
  await page.locator("#synonymBubble .bubble-chip", { hasText: "peered" }).click();
  await page.waitForFunction(() => document.getElementById("richEditor").textContent.includes("She peered at the door."));

  // View menu: lenses paint highlights, typewriter mode adds its class.
  await page.locator("#viewToolButton").click();
  await page.locator("#view-dialogue").check();
  await page.locator("#view-typewriter").check();
  await page.waitForFunction(() => CSS.highlights.get("mm-dialogue") && CSS.highlights.get("mm-dialogue").size >= 2);
  if (!await page.evaluate(() => document.body.classList.contains("typewriter-mode"))) fail("Typewriter mode should be on");
  if (!JSON.parse(await page.evaluate(() => localStorage.getItem("mm.view"))).dialogue) fail("View settings should persist");
  await page.locator("#view-dialogue").uncheck();
  await page.locator("#view-typewriter").uncheck();
  if (await page.evaluate(() => CSS.highlights.has("mm-dialogue"))) fail("Dialogue highlight should clear");
  await page.keyboard.press("Escape");

  // Smart typography: curly quotes and em dashes while typing.
  await page.locator("#viewToolButton").click();
  await page.locator("#view-smart").check();
  await page.keyboard.press("Escape");
  await page.locator(".mm-section-active p").last().click();
  await page.keyboard.press("End");
  await page.keyboard.type(' "It\'s late--too late," she said.');
  await page.waitForFunction(() => document.getElementById("richEditor").textContent.includes("“It’s late—too late,” she said."));
  await page.locator("#viewToolButton").click();
  await page.locator("#view-smart").uncheck();
  await page.keyboard.press("Escape");

  // Read aloud shows its control bar (when the browser can speak).
  if (await page.evaluate(() => "speechSynthesis" in window)) {
    // Headless browsers may have no voices; then reading stops with a message.
    const started = await page.evaluate(() => { window.mmReader.start(); return !document.getElementById("readerBar").hidden; });
    if (!started) fail("Reader bar should show when reading starts");
    await sleep(300);
    if (await page.locator("#readerBar").isVisible()) {
      await page.locator("#readerStop").click();
      if (!await page.locator("#readerBar").isHidden()) fail("Reader bar should hide after stopping");
    } else if (!(await page.locator("#toast").innerText()).includes("Read aloud")) fail("A failed reading should explain itself");
  }

  // Writing sprint: start, write, finish early, see the result and history.
  await page.locator("#sprintToolButton").click();
  await page.locator("#sprintTarget").fill("3");
  await page.locator(".sprint-duration[data-minutes=\"5\"]").click();
  await page.locator("#sprintChip:not([hidden])").waitFor();
  await page.locator(".mm-section-active p").last().click();
  await page.keyboard.press("End");
  await page.keyboard.type(" Four more words here.");
  await page.waitForFunction(() => document.getElementById("sprintWords").textContent.startsWith("+4"));
  await page.evaluate(() => window.mmSprint.finish(true));
  await page.locator("#sprintResultBackdrop.open").waitFor();
  if ((await page.locator(".sprint-big").innerText()) !== "4") fail("Sprint should count four words");
  if (!(await page.locator("#sprintResultBackdrop").innerText()).includes("You hit your target")) fail("Sprint target message missing");
  if (shots) await page.locator("#sprintResultBackdrop .tool-modal").screenshot({ path: shots + "/14-sprint.png" });
  await page.locator("#sprintDone").click();
  if (!await page.locator("#sprintChip").isHidden()) fail("Sprint chip should hide after the sprint");

  // Chapters can be dragged into a new order in Contents, and moved back with Undo.
  // The word-count badge sits inside each item; compare the titles only.
  const outlineOrder = () => page.locator(".outline-item").evaluateAll((items) => items.map((item) => [...item.childNodes].filter((node) => !(node.classList && node.classList.contains("outline-words"))).map((node) => node.textContent).join("").trim()));
  if ((await outlineOrder()).join("|") !== "Chapter One|Chapter Two") fail("Unexpected outline: " + (await outlineOrder()).join("|"));
  await page.locator(".outline-item", { hasText: "Chapter Two" }).dragTo(page.locator(".outline-item", { hasText: "Chapter One" }));
  await page.waitForFunction(() => Array.from(document.querySelectorAll(".outline-item")).map((n) => { const c = n.cloneNode(true); c.querySelectorAll(".outline-words").forEach((b) => b.remove()); return c.textContent.trim(); }).join("|") === "Chapter Two|Chapter One");
  const firstSection = await page.locator(".mm-section").first().innerText();
  if (!firstSection.startsWith("Chapter Two") || firstSection.includes("Chapter One")) fail("Chapter Two should now be its own first section");
  await page.locator("#undoToast .undo-button").click();
  await page.waitForFunction(() => Array.from(document.querySelectorAll(".outline-item")).map((n) => { const c = n.cloneNode(true); c.querySelectorAll(".outline-words").forEach((b) => b.remove()); return c.textContent.trim(); }).join("|") === "Chapter One|Chapter Two");
  await page.locator(".outline-item", { hasText: "Chapter One" }).focus();
  await page.keyboard.press("Alt+Shift+ArrowDown");
  await page.waitForFunction(() => Array.from(document.querySelectorAll(".outline-item")).map((n) => { const c = n.cloneNode(true); c.querySelectorAll(".outline-words").forEach((b) => b.remove()); return c.textContent.trim(); }).join("|") === "Chapter Two|Chapter One");
  if (!(await page.evaluate(() => document.activeElement.textContent)).includes("Chapter One")) fail("Focus should follow the moved chapter");

  // Comments: select a passage, comment on it, see it highlighted, synced and listed.
  await page.locator(".outline-item", { hasText: "Chapter One" }).click();
  await page.evaluate(() => {
    const walker = document.createTreeWalker(document.querySelector(".mm-section-active"), NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      const at = node.nodeValue.indexOf("silent wind");
      if (at >= 0) {
        const range = document.createRange();
        range.setStart(node, at); range.setEnd(node, at + 11);
        document.getElementById("richEditor").focus();
        const selection = getSelection(); selection.removeAllRanges(); selection.addRange(range);
        return;
      }
    }
  });
  await page.locator("#bubbleComment").click();
  await page.locator("#commentBackdrop.open").waitFor();
  if ((await page.locator("#commentQuote").innerText()) !== "silent wind") fail("Comment should quote the selection");
  await page.locator("#commentText").fill("Is the wind really silent?");
  await page.locator("#commentSave").click();
  await page.waitForFunction(() => CSS.highlights.get("mm-comment") && CSS.highlights.get("mm-comment").size === 1);
  if ((await page.locator("#notesBadge").innerText()) !== "1") fail("Notes badge should count open comments");
  await page.waitForFunction(() => true);
  await sleep(900);
  if (serverNotes.comments.length !== 1 || serverNotes.comments[0].quote !== "silent wind" || !serverNotes.comments[0].prefix.endsWith("dark, ")) fail("Comment should sync with its anchor: " + JSON.stringify(serverNotes));
  await page.locator("#notesToolButton").click();
  if (!(await page.locator("#commentsPane .comment-text").innerText()).includes("really silent")) fail("Comment should be listed");
  if (shots) await page.locator("#notesBackdrop .tool-modal").screenshot({ path: shots + "/15-notes.png" });
  await page.locator("#commentsPane .issue-action", { hasText: "Resolve" }).click();
  if (await page.evaluate(() => CSS.highlights.has("mm-comment"))) fail("Resolved comments should not be highlighted");
  await page.locator("#notebookTab").click();
  await page.locator("#notebookText").fill("Mara: 34, left-handed.");
  await sleep(900);
  if (serverNotes.notebook !== "Mara: 34, left-handed." || !serverNotes.comments[0].resolved) fail("Notebook and resolve should sync");
  await page.keyboard.press("Escape");

  // Stuck? prompts can be cycled and saved to the notebook.
  await page.locator("#viewToolButton").click();
  await page.locator("#nudgeButton").click();
  await page.locator("#nudgeBackdrop.open").waitFor();
  const firstPrompt = await page.locator("#nudgeText").innerText();
  if (firstPrompt.length < 20 || firstPrompt.includes("{name}")) fail("Prompt should be filled in: " + firstPrompt);
  await page.locator("#nudgeAnother").click();
  if ((await page.locator("#nudgeText").innerText()) === firstPrompt) fail("Another prompt should change the text");
  const kept = await page.locator("#nudgeText").innerText();
  await page.locator("#nudgeKeep").click();
  await sleep(900);
  if (!serverNotes.notebook.endsWith("Prompt: " + kept) || !serverNotes.notebook.startsWith("Mara: 34")) fail("Prompt should be appended to the notebook: " + serverNotes.notebook);
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => !document.querySelector("#nudgeBackdrop.open"));

  // Corkboard: chapters as cards, statuses and keyboard reordering.
  await page.keyboard.press("Control+Alt+KeyB");
  await page.locator("#corkBackdrop.open").waitFor();
  const cardTitles = async () => page.locator("#corkGrid .cork-title").allInnerTexts();
  const corkBefore = await cardTitles();
  if (corkBefore.length !== await page.evaluate(() => editor.querySelectorAll(":scope > .mm-section").length)) fail("Corkboard should show one card per chapter");
  const firstStatus = page.locator("#corkGrid .cork-card").first().locator(".cork-status");
  await firstStatus.click();
  if ((await page.locator("#corkGrid .cork-card").first().locator(".cork-status").innerText()) !== "Draft") fail("Status should cycle to Draft");
  if (!(await page.locator("#corkSummary").innerText()).includes("1 in draft")) fail("Summary should count statuses");
  if ((await page.locator('#outlineList .outline-item[data-status="draft"]').count()) !== 1) fail("Outline should show the chapter's status");
  if (corkBefore.length > 1) {
    await page.locator("#corkGrid .cork-card.movable").first().locator(".cork-open").focus();
    await page.keyboard.press("Alt+Shift+ArrowRight");
    const corkAfter = await cardTitles();
    const movableStart = corkBefore.length - await page.locator("#corkGrid .cork-card.movable").count();
    if (corkAfter[movableStart] !== corkBefore[movableStart + 1] || corkAfter[movableStart + 1] !== corkBefore[movableStart]) fail("Alt+Shift+Arrow should reorder chapters: " + corkAfter.join("|"));
    if (shots) await page.locator("#corkBackdrop .tool-modal").screenshot({ path: shots + "/16-corkboard.png" });
    await page.keyboard.press("Control+z");
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => !document.querySelector("#corkBackdrop.open"));
    await page.keyboard.press("Control+Alt+KeyB");
    await page.locator("#corkBackdrop.open").waitFor();
  }
  await page.locator("#corkGrid .cork-card").last().locator(".cork-open").click();
  await page.waitForFunction(() => !document.querySelector("#corkBackdrop.open"));
  const lastIndex = await page.evaluate(() => editor.querySelectorAll(":scope > .mm-section").length - 1);
  if (!(await page.evaluate((i) => editor.querySelectorAll(":scope > .mm-section")[i].classList.contains("mm-section-active"), lastIndex))) fail("Open should jump to the chapter");

  // Heading shortcuts turn the current paragraph into a heading and back.
  const headingsBefore = await page.locator("#richEditor h2").count();
  await page.locator(".mm-section-active p").last().click();
  await page.keyboard.press("Control+Alt+Digit2");
  if ((await page.locator("#richEditor h2").count()) !== headingsBefore + 1) fail("Ctrl+Alt+2 should make a heading");
  await page.keyboard.press("Control+Alt+Digit0");
  if ((await page.locator("#richEditor h2").count()) !== headingsBefore) fail("Ctrl+Alt+0 should restore a paragraph");

  // Dropping a file imports it into the open project (after a confirm), keeps
  // only real chapter markers as sections, and can be undone.
  let createdProject = false;
  await page.route("**/api/projects/import", (route) => { createdProject = true; return route.fulfill({ status: 500, body: "{}" }); });
  const beforeImport = await page.evaluate(() => serializeEditorContent());
  const dropped = "Chapter One\nThe Lantern Keeper\n\nIt was dark. The Morning After was quiet.\n\nThe Long Night\n\nShe waited.\n\nChapter Two\n\nMorning came.";
  await page.evaluate((text) => {
    const transfer = new DataTransfer();
    transfer.items.add(new File([text], "dropped.txt", { type: "text/plain" }));
    window.dispatchEvent(new DragEvent("dragenter", { dataTransfer: transfer, bubbles: true }));
  }, dropped);
  if (await page.locator("#dropOverlay").isHidden()) fail("Drop overlay should appear while dragging a file");
  await page.evaluate((text) => {
    const transfer = new DataTransfer();
    transfer.items.add(new File([text], "dropped.txt", { type: "text/plain" }));
    window.dispatchEvent(new DragEvent("drop", { dataTransfer: transfer, bubbles: true, cancelable: true }));
  }, dropped);
  await page.waitForFunction(() => document.querySelector("#undoToast.show") && document.querySelector("#undoToast").textContent.includes("2 chapters found"));
  if (createdProject) fail("Import should not create a new project");
  if (await page.evaluate(() => activeProjectId) !== 1) fail("Import should stay in the open project");
  const importedSections = await page.evaluate(() => Array.from(editor.querySelectorAll(":scope > .mm-section")).map((section) => section.firstElementChild.tagName + ":" + section.firstElementChild.textContent));
  if (importedSections.join("|") !== "H1:Chapter One|H1:Chapter Two") fail("Only chapter markers should become sections: " + importedSections.join("|"));
  if (await page.locator("#richEditor h2, #richEditor h3").count()) fail("Title-case lines must stay paragraphs");
  if (!savedContent.includes("The Long Night") || !savedContent.includes("<h1>Chapter Two</h1>")) fail("Imported text should be saved to the open project");
  if (!(await page.evaluate(() => window.mmSnapshots.list().some((item) => /Before importing dropped.txt/.test(item.label))))) fail("A snapshot should be kept before importing");
  if (await page.locator("#dropOverlay").isVisible()) fail("Drop overlay should hide after the drop");
  await page.locator("#undoToast button", { hasText: "Undo" }).click();
  if ((await page.evaluate(() => serializeEditorContent())) !== beforeImport) fail("Undo should restore the text from before the import");

  if (errors.length) fail("Page errors: " + errors.join(" | "));
  await browser.close();
  console.log("Editor style browser tests passed.");
} finally {
  server.kill("SIGTERM");
}
