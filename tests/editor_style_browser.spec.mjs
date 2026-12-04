// Browser test for the style checks, thesaurus, command palette, writing
// sprints, readability lens, account snapshots and modal focus handling.
// Usage: node tests/editor_style_browser.spec.mjs [screenshot-directory]
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";

const port = 4175;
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

  if (errors.length) fail("Page errors: " + errors.join(" | "));
  await browser.close();
  console.log("Editor style browser tests passed.");
} finally {
  server.kill("SIGTERM");
}
