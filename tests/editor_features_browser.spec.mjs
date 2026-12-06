// Browser test for the v2 editor features: nested-heading sections, issue
// suggestions and dismissals, Find & Replace, tense/POV rewriting, insights,
// snapshots, focus mode, night theme and mobile jump arrows.
// Usage: node tests/editor_features_browser.spec.mjs [screenshot-directory]
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { readFileSync, mkdirSync } from "node:fs";

const port = 4174;
const shots = process.argv[2] || "";
if (shots) mkdirSync(shots, { recursive: true });
const server = spawn("python", ["-m", "http.server", String(port), "--directory", "public"], { stdio: "ignore" });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const editorHtml = readFileSync("public/editor.html", "utf8");
const fail = (message) => { throw new Error(message); };

const content = [
  "<p>A short preface.</p>",
  "<h1>Chapter One</h1>",
  "<p>The ball was thrown by Eleanor. She walked to the door and opened it. Eleanor smiled at the lantern.</p>",
  "<h2>The Garden</h2>",
  "<p>The lantern swung. The lantern glowed. Later Eleanor found the lantern by the gate.</p>",
  "<h1>Chapter Two</h1>",
  "<p>“I was there,” she said. She waited by the window while Eleanor slept.</p>",
].join("");

let savedContent = "";
let saveCount = 0;
try {
  await sleep(800);
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}) });
  const page = await browser.newPage({ viewport: { width: 1440, height: 950 } });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("dialog", (dialog) => dialog.accept(dialog.type() === "prompt" ? "200" : undefined));
  await page.route("**/api/account", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ email: "writer@example.test" }) }));
  await page.route("**/api/projects/1", async (route) => {
    if (route.request().method() === "POST") {
      savedContent = JSON.parse(route.request().postData() || "{}").content || "";
      saveCount += 1;
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ status: "success", slug: "features", url: "/project/features/" }) });
      return;
    }
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ project: { id: 1, title: "Features", slug: "features", url: "/project/features/", content: savedContent || content, analysis: {} } }) });
  });
  await page.route("**/api/projects", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ projects: [{ id: 1, title: "Features", slug: "features", url: "/project/features/" }] }) }));
  await page.addInitScript(() => localStorage.clear());
  await page.goto(`http://127.0.0.1:${port}/editor.html`, { waitUntil: "domcontentloaded" });
  await page.locator(".mm-section").first().waitFor();
  await page.waitForFunction(() => window.writingTools && document.getElementById("findToolButton"));

  // Nested headings continue their chapter instead of starting new pages.
  if (await page.locator(".mm-section").count() !== 3) fail("Expected preface + two chapter sections, got " + await page.locator(".mm-section").count());
  if (await page.locator(".outline-item:not(.outline-opening)").count() !== 3) fail("Contents should list both chapters and the nested heading");
  await page.locator(".outline-item", { hasText: "The Garden" }).click();
  const active = await page.locator(".mm-section-active").innerText();
  if (!active.includes("Chapter One") || !active.includes("The Garden")) fail("Nested heading should open inside its parent chapter");

  // Analyse: names are excluded from overused words, passive gets a rewrite.
  await page.locator("#analyseButton").click();
  await page.waitForFunction(() => document.getElementById("analysisStatus").textContent.includes("found"));
  const flaggedWords = await page.locator("#wordsView .issue-word").allInnerTexts();
  if (flaggedWords.includes("eleanor")) fail("Character name was flagged as an overused word");
  if (!flaggedWords.includes("lantern")) fail("Overused word missing: " + flaggedWords.join(", "));
  if (!(await page.locator(".names-box summary").innerText()).includes("Names detected (1)")) fail("Detected names box missing");
  await page.locator(".words-filter").fill("zzz");
  if (await page.locator("#wordsView .issue-card").count() !== 0) fail("Word filter did not filter");
  await page.locator(".words-filter").fill("lant");
  if (await page.locator("#wordsView .issue-card").count() !== 1) fail("Word filter hid a match");
  if (shots) await page.screenshot({ path: shots + "/01-desktop-words.png" });

  await page.locator(".issue-tab", { hasText: "Passive" }).click();
  const suggestion = await page.locator("#passiveView .issue-suggestion").first().innerText();
  if (!suggestion.includes("Eleanor threw the ball.")) fail("Passive rewrite suggestion missing: " + suggestion);
  if (shots) await page.locator(".issues-panel").screenshot({ path: shots + "/02-passive-suggestion.png" });
  await page.locator("#passiveView .issue-action", { hasText: "Apply rewrite" }).first().click();
  await page.waitForFunction(() => document.getElementById("richEditor").textContent.includes("Eleanor threw the ball."));
  if (await page.locator("#richEditor").innerText().then((t) => t.includes("was thrown"))) fail("Passive sentence was not replaced");
  if (!await page.locator("#staleBanner").isVisible()) fail("Stale analysis banner should appear after an edit");
  if (await page.locator("#wordsCount").innerText() === "0") fail("Edits should not wipe the issue list");

  // Dismiss and restore a pacing issue.
  await page.locator(".issue-tab", { hasText: "Pacing" }).click();
  const pacingBefore = Number(await page.locator("#pacingCount").innerText());
  if (pacingBefore > 0) {
    await page.locator("#pacingView .issue-action", { hasText: "Dismiss" }).first().click();
    if (Number(await page.locator("#pacingCount").innerText()) !== pacingBefore - 1) fail("Dismiss did not hide the issue");
    await page.locator("#pacingView .issue-dismissed .link-button").click();
    if (Number(await page.locator("#pacingCount").innerText()) !== pacingBefore) fail("Restore did not bring the issue back");
  }

  // Find & Replace across chapters, with undo.
  await page.keyboard.press("Control+f");
  await page.locator("#findBar").waitFor();
  await page.locator("#findInput").fill("lantern");
  await page.waitForFunction(() => document.getElementById("findCount").textContent.endsWith("of 4"));
  await page.locator("#findInput").press("Enter");
  if (!(await page.locator("#findCount").innerText()).startsWith("2 of")) fail("Enter should advance to the next match");
  await page.locator("#replaceInput").fill("lamp");
  if (shots) await page.screenshot({ path: shots + "/03-find-replace.png" });
  await page.locator("#replaceAll").click();
  await page.waitForFunction(() => !document.getElementById("richEditor").textContent.includes("lantern"));
  if ((await page.locator("#richEditor").textContent()).split("lamp").length - 1 !== 4) fail("Replace all should replace every match");
  await page.locator("#undoToast .undo-button").click();
  await page.waitForFunction(() => document.getElementById("richEditor").textContent.includes("lantern"));
  await page.keyboard.press("Escape");
  if (await page.locator("#findBar").isVisible()) fail("Escape should close the find bar");

  // Tense rewrite with preview for the current chapter only.
  await page.locator(".outline-item", { hasText: "Chapter Two" }).click();
  await page.locator("#rewriteToolButton").click();
  await page.locator("#rewriteMode").selectOption("past-to-present");
  await page.locator("#rewriteScope").selectOption("chapter");
  await page.locator("#rewritePreview").click();
  await page.locator(".rewrite-item").first().waitFor();
  if (shots) await page.screenshot({ path: shots + "/04-rewrite-preview.png" });
  await page.locator("#rewriteApply").click();
  const chapterTwo = await page.locator(".mm-section-active").innerText();
  if (!chapterTwo.includes("“I was there,” she says.")) fail("Tense rewrite should change narration and keep dialogue: " + chapterTwo);
  if (!chapterTwo.includes("She waits by the window while Eleanor sleeps.")) fail("Tense rewrite missed narration: " + chapterTwo);
  if (!(await page.locator("#richEditor").textContent()).includes("She walked to the door")) fail("Chapter scope should not touch other chapters");

  // Snapshots were recorded for the bulk changes and can be restored.
  await page.locator("#historyToolButton").click();
  if (await page.locator(".snapshot-row").count() < 2) fail("Bulk changes should create snapshots");
  if (shots) await page.screenshot({ path: shots + "/05-history.png" });
  await page.keyboard.press("Escape");

  // Insights.
  await page.locator("#insightsToolButton").click();
  await page.locator(".insight-stat").first().waitFor();
  if (await page.locator(".chapter-row").count() !== 3) fail("Insights should list every section");
  // Pacing: switch the chapter chart to dialogue share and sentence length.
  await page.locator('.pacing-option[data-metric="dialogue"]').click();
  if (await page.locator('.pacing-option[data-metric="dialogue"]').getAttribute("aria-pressed") !== "true") fail("Dialogue metric should be selected");
  if (!(await page.locator(".chapter-row .rhythm-count").allInnerTexts()).every((value) => /^\d+%$/.test(value))) fail("Dialogue shares should be percentages");
  await page.locator('.pacing-option[data-metric="sentence"]').click();
  if (!(await page.locator(".chapter-row .rhythm-count").allInnerTexts()).every((value) => /^[\d.]+ w$/.test(value))) fail("Sentence lengths should be shown");
  if (await page.locator(".chapter-row").count() !== 3) fail("Switching metric should keep every section");
  await page.locator('.pacing-option[data-metric="ease"]').click();
  if (!(await page.locator(".chapter-row .rhythm-count").allInnerTexts()).every((value) => /^\d{1,3}$/.test(value) && Number(value) <= 100)) fail("Reading ease should be 0–100: " + (await page.locator(".chapter-row .rhythm-count").allInnerTexts()).join(","));
  if (shots) await page.screenshot({ path: shots + "/06-insights.png" });
  await page.locator('.pacing-option[data-metric="words"]').click();
  await page.keyboard.press("Escape");

  // Word goal, focus mode and night theme.
  await page.locator("#goalChip").click();
  await page.waitForFunction(() => document.getElementById("goalText").textContent.includes("/ 200"));
  await page.locator("#focusToolButton").click();
  if (await page.locator(".issues-screen").isVisible()) fail("Focus mode should hide the issues panel");
  await page.keyboard.press("Escape");
  if (!await page.locator(".issues-screen").isVisible()) fail("Escape should exit focus mode");
  await page.locator("#themeToolButton").click();
  if (!await page.evaluate(() => document.body.classList.contains("theme-night"))) fail("Night theme did not apply");
  await page.mouse.move(5, 5);
  await sleep(400);
  if (shots) await page.screenshot({ path: shots + "/07-night.png" });
  await page.locator("#themeToolButton").click();

  // Content saved to the server is still canonical.
  await page.evaluate(() => saveProject());
  if (savedContent.includes("mm-section") || savedContent.includes("issue-focus")) fail("Runtime markup leaked into saved content");
  if (!saveCount) fail("Project never saved");

  // Mobile: jump arrows work on the Issues pane.
  await page.setViewportSize({ width: 390, height: 800 });
  await page.locator("#mobileIssuesTab").click();
  await page.locator(".issue-tab", { hasText: "Words" }).click();
  // Issue tabs are a tablist: arrow keys move along it and End wraps to Style.
  await page.keyboard.press("ArrowRight");
  const tabState = await page.evaluate(() => [document.activeElement.textContent, Array.from(document.querySelectorAll(".issue-tab")).map((tab) => tab.getAttribute("aria-selected")).join(",")]);
  if (!/^Passive/.test(tabState[0]) || tabState[1] !== "false,true,false,false") fail("Arrow keys should move along the issue tabs: " + tabState.join(" "));
  await page.keyboard.press("End");
  if (!await page.locator("#styleView.active").count()) fail("End should open the last issue tab");
  await page.keyboard.press("Home");
  await page.locator("#writingJumpBottom").click();
  await sleep(700);
  const scrolled = await page.evaluate(() => window.scrollY + document.querySelector(".issue-list").scrollTop);
  if (scrolled <= 0) fail("Bottom jump arrow did nothing on the mobile Issues pane");
  await page.locator("#writingJumpTop").click();
  await sleep(700);
  if (await page.evaluate(() => window.scrollY + document.querySelector(".issue-list").scrollTop) !== 0) fail("Top jump arrow did not return to the top");
  if (shots) await page.screenshot({ path: shots + "/08-mobile-issues.png" });

  // "Show in text" underlines every overused word.
  await page.setViewportSize({ width: 1440, height: 950 });
  await page.locator("#mobileWritingTab").click().catch(() => {});
  await page.locator(".issue-tab", { hasText: "Words" }).click();
  await page.locator(".words-filter").fill("");
  await page.locator("#showOverusedToggle").click();
  const painted = await page.evaluate(() => CSS.highlights.get("mm-overused")?.size || 0);
  if (painted < 4) fail("Show in text should highlight every overused word, got " + painted);
  await page.locator("#showOverusedToggle").click();
  if (await page.evaluate(() => CSS.highlights.has("mm-overused") ? CSS.highlights.get("mm-overused").size : 0)) fail("Hide in text should clear highlights");

  // Draft recovery: a failed save leaves a local draft that is offered back.
  const draftPage = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  draftPage.on("pageerror", (error) => errors.push(error.message));
  const serverCopy = "<h1>Draft Test</h1><p>Server copy.</p>";
  let failSaves = true;
  await draftPage.route("**/api/account", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ email: "writer@example.test" }) }));
  await draftPage.route("**/api/projects", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ projects: [{ id: 2, title: "Draft", slug: "draft", url: "/project/draft/" }] }) }));
  await draftPage.route("**/api/projects/2", async (route) => {
    if (route.request().method() === "POST") {
      if (failSaves) { await route.fulfill({ status: 503, contentType: "application/json", body: "{}" }); return; }
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ status: "success", slug: "draft", url: "/project/draft/" }) });
      return;
    }
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ project: { id: 2, title: "Draft", slug: "draft", url: "/project/draft/", content: serverCopy, analysis: {} } }) });
  });
  await draftPage.goto(`http://127.0.0.1:${port}/editor.html`, { waitUntil: "domcontentloaded" });
  await draftPage.locator(".mm-section").first().waitFor();
  await draftPage.waitForFunction(() => document.getElementById("recoveryBanner"));
  if (await draftPage.locator("#recoveryBanner").isVisible()) fail("Recovery banner should not show without a draft");
  await draftPage.locator("#richEditor p").first().click();
  await draftPage.keyboard.press("End");
  await draftPage.keyboard.type(" Words typed while offline.");
  await draftPage.waitForFunction(() => document.getElementById("saveStatus").textContent.includes("Save failed"), null, { timeout: 5000 });
  await draftPage.reload({ waitUntil: "domcontentloaded" });
  await draftPage.locator("#recoveryBanner").waitFor({ state: "visible", timeout: 5000 });
  failSaves = false;
  await draftPage.locator("#recoveryRestore").click();
  if (!(await draftPage.locator("#richEditor").innerText()).includes("Words typed while offline.")) fail("Draft restore did not bring back the offline words");
  await draftPage.waitForFunction(() => document.getElementById("saveStatus").textContent === "Saved just now", null, { timeout: 5000 });
  if (await draftPage.evaluate(() => localStorage.getItem("mm.draft.2"))) fail("Draft should be cleared once the server save succeeds");
  await draftPage.close();

  if (errors.length) fail("Page errors: " + errors.join(" | "));
  await browser.close();
  console.log("Editor feature browser tests passed.");
} finally {
  server.kill("SIGTERM");
}
