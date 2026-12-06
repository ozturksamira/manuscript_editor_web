// Browser test for the Projects page: search, sorting, edited times and duplicate.
// Usage: node tests/projects_browser.spec.mjs [screenshot-directory]
import { chromium } from "playwright";
import { spawn } from "node:child_process";

const port = 4175;
const shots = process.argv[2] || "";
const server = spawn("python", ["-m", "http.server", String(port), "--directory", "public"], { stdio: "ignore" });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const fail = (message) => { throw new Error(message); };
const hoursAgo = (h) => new Date(Date.now() - h * 3600000).toISOString();

const dayKeyAgo = (offset) => { const d = new Date(); d.setDate(d.getDate() - offset); return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); };
let projects = [
  { id: 1, title: "The Lantern Keeper", slug: "the-lantern-keeper", url: "/project/the-lantern-keeper/", source_filename: "lantern.docx", updated_at: hoursAgo(2), word_count: 84213 },
  // recent_activity: the synced writing log from the server (another device).
  { id: 2, title: "Autumn Letters", slug: "autumn-letters", url: "/project/autumn-letters/", source_filename: "", updated_at: hoursAgo(50), word_count: 1234, shared: true, reader_feedback: 2, readers: 3, readers_finished: 1, recent_activity: { [dayKeyAgo(1)]: 300, [dayKeyAgo(2)]: 120 } },
  { id: 3, title: "Night Train", slug: "night-train", url: "/project/night-train/", source_filename: "", updated_at: hoursAgo(0.1) },
];
try {
  await sleep(800);
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}) });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/api/account", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ email: "writer@example.test" }) }));
  await page.route("**/api/projects", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ projects }) }));
  await page.route("**/api/projects/*/duplicate", async (route) => {
    const id = Number(route.request().url().match(/projects\/(\d+)\/duplicate/)[1]);
    const source = projects.find((item) => item.id === id);
    const copy = { ...source, id: 99, title: source.title + " (copy)", slug: "copy", url: "/project/copy/", updated_at: new Date().toISOString() };
    projects = [copy, ...projects];
    await route.fulfill({ status: 201, contentType: "application/json", body: JSON.stringify({ project: copy }) });
  });
  await page.addInitScript(() => {
    const key = (offset) => { const d = new Date(); d.setDate(d.getDate() - offset); return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); };
    localStorage.setItem("mm.place.3", JSON.stringify({ section: 1, title: "Chapter Two" }));
    localStorage.setItem("mm.activity.1", JSON.stringify({ [key(3)]: { start: 1000, last: 1600 }, [key(0)]: { start: 1600, last: 2000 }, [key(40)]: { start: 0, last: 900 } }));
  });
  await page.goto(`http://127.0.0.1:${port}/projects.html`, { waitUntil: "domcontentloaded" });
  await page.locator(".card").first().waitFor();

  // Continue writing: the most recently edited project and its last chapter.
  if (await page.locator("#continueTitle").innerText() !== "Night Train") fail("Continue card should show the latest project");
  if (!(await page.locator("#continueMeta").innerText()).startsWith("Last in “Chapter Two” · edited")) fail("Continue card meta wrong: " + await page.locator("#continueMeta").innerText());
  // Streak: today and three days ago here, yesterday and the day before on
  // another device: four days in a row.
  if (await page.locator("#continueStreak").textContent() !== " · 4-day streak") fail("Streak wrong: " + await page.locator("#continueStreak").textContent());
  if (!await page.locator(".card", { hasText: "Autumn Letters" }).locator(".card-spark").count()) fail("Synced activity should draw a sparkline");

  const titles = async () => page.locator(".card h2").allInnerTexts();
  if ((await titles())[0] !== "Night Train") fail("Most recently edited project should come first");
  if (!(await page.locator(".card-edited").first().innerText()).startsWith("Edited")) fail("Edited time missing");
  await page.locator("#projectSort").selectOption("az");
  if ((await titles()).join("|") !== "Autumn Letters|Night Train|The Lantern Keeper") fail("A–Z sort failed");
  await page.keyboard.press("/");
  await page.keyboard.type("lantern");
  if ((await titles()).join("|") !== "The Lantern Keeper") fail("Search failed: " + (await titles()).join("|"));
  if (await page.locator("#projectCount").innerText() !== "1 of 3 projects · about 85.4k words in total") fail("Count label wrong: " + await page.locator("#projectCount").innerText());
  if (await page.locator(".card .card-meta").innerText() !== "lantern.docx · about 84.2k words") fail("Card word count wrong");
  await page.locator("#projectSearch").fill("zzz");
  if (!(await page.locator(".empty").innerText()).includes("No project titles match")) fail("Empty search message missing");
  await page.locator("#projectSearch").fill("");
  await page.locator("#projectSort").selectOption("longest");
  if ((await titles()).join("|") !== "The Lantern Keeper|Autumn Letters|Night Train") fail("Longest sort failed");
  const spark = page.locator(".card", { hasText: "The Lantern Keeper" }).locator(".card-spark");
  if ((await spark.locator(".spark-label").innerText()) !== "1,000 words in the last 14 days") fail("Sparkline total wrong: " + await spark.innerText());
  if ((await spark.locator(".spark-bars span").count()) !== 14) fail("Sparkline should have 14 days");
  if ((await page.locator(".card", { hasText: "Night Train" }).locator(".card-spark").count()) !== 0) fail("Projects without activity should have no sparkline");
  const autumn = page.locator(".card", { hasText: "Autumn Letters" });
  if (await autumn.locator(".card-kicker").textContent() !== "Shared · 3 readers, 1 finished") fail("Shared projects should say so");
  if (await autumn.locator(".card-feedback").innerText() !== "2 reader comments to read") fail("Open reader feedback should be shown");
  if (await page.locator(".card", { hasText: "Night Train" }).locator(".card-feedback").count() !== 0) fail("No feedback badge without reader comments");
  if (shots) await page.screenshot({ path: shots + "/09-projects.png" });

  await page.locator(".card", { hasText: "Autumn Letters" }).locator(".more-button").click();
  await page.locator(".project-menu.open button", { hasText: "Duplicate" }).click();
  await page.locator(".card h2", { hasText: "Autumn Letters (copy)" }).waitFor();
  if (await page.locator(".card").count() !== 4) fail("Duplicate did not add a card");

  // Account menu: one button holds the email, Settings and Log out.
  await page.waitForFunction(() => document.querySelector(".account-initial").textContent === "w");
  if (await page.locator("#accountMenu").isVisible()) fail("Account menu should start closed");
  await page.locator("#accountButton").click();
  const menuItems = await page.locator("#accountMenu .account-item").allInnerTexts();
  if (!menuItems.some((t) => /Settings/.test(t)) || !menuItems.some((t) => /Log out/.test(t)) || !menuItems.includes("Beta readers")) fail("Account menu items wrong: " + menuItems.join("|"));
  if (await page.locator("#accountMenu .account-menu-email").innerText() !== "writer@example.test") fail("Account menu should show the email");
  if (shots) await page.screenshot({ path: shots + "/projects-account-menu.png" });
  await page.keyboard.press("Escape");
  if (await page.locator("#accountMenu").isVisible()) fail("Escape should close the account menu");

  // Beta readers tab: pick a project, see and invite its readers.
  let invited = null;
  await page.route("**/api/projects/*/readers", async (route) => {
    if (route.request().method() === "POST") {
      invited = { url: route.request().url(), body: route.request().postDataJSON() };
      return route.fulfill({ status: 201, contentType: "application/json", body: JSON.stringify({ reader: { id: 5, name: invited.body.name }, url: "http://127.0.0.1/read/abcdefghijklmnopqrstuvwx" }) });
    }
    const readers = route.request().url().includes("/projects/2/") ? [{ id: 4, name: "Priya", claimed: true, agreed_at: hoursAgo(3), expired: false, last_seen_at: hoursAgo(1), expires_at: hoursAgo(-24 * 20), progress: { furthest: 2, chapters: 5, finished: false } }] : [];
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ readers }) });
  });
  await page.locator("#tabReaders").click();
  if (!(await page.locator("#readersPanel").isVisible()) || await page.locator("#projectGrid").isVisible()) fail("Beta readers tab should replace the project grid");
  if (!/tab=readers/.test(page.url())) fail("Tab should be in the URL: " + page.url());
  if (!(await page.locator("#readersProject option:checked").innerText()).endsWith("· shared")) fail("A shared project should be picked first");
  await page.locator("#readersProject").selectOption("2");
  await page.locator(".reader-row .reader-status", { hasText: "Reading on one device" }).waitFor();
  if (await page.locator("#readersOpen").innerText() !== "Read 2 new comments in Notes →") fail("Feedback link should count new comments: " + await page.locator("#readersOpen").innerText());
  if (await page.locator("#inviteFresh").isVisible()) fail("The one-time link panel should stay hidden until an invitation is made");
  if (!(await page.locator(".reader-row .reader-status").innerText()).includes("chapter 2 of 5")) fail("Reader progress should show");
  if (!(await page.locator(".reader-row .reader-status").getAttribute("title")).startsWith("Agreed to keep your draft confidential on")) fail("Status should record the agreement");
  if (shots) await page.screenshot({ path: shots + "/projects-readers.png", fullPage: true });
  await page.locator("#readersProject").selectOption("1");
  await page.locator("#readersNote", { hasText: "No readers yet" }).waitFor();
  await page.locator("#readerName").fill("Tom");
  await page.locator("#readerChapters").selectOption("3");
  await page.locator("#readerInvite").click();
  await page.locator("#inviteUrl").waitFor();
  if (!invited || !invited.url.includes("/projects/1/readers") || invited.body.name !== "Tom" || invited.body.days !== 30 || invited.body.chapters !== 3) fail("Invite request wrong: " + JSON.stringify(invited));
  const letter = await page.locator("#inviteFresh").getAttribute("data-message");
  if (!letter.startsWith("Hi Tom,") || !letter.includes("http://127.0.0.1/read/abcdefghijklmnopqrstuvwx") || !letter.includes("one device only")) fail("Invitation message wrong: " + letter);
  if (await page.locator("#readersOpen").getAttribute("href") !== "/project/the-lantern-keeper/?notes=1") fail("Feedback link wrong");
  await page.locator("#tabReaders").press("ArrowLeft");
  if (!(await page.locator("#projectGrid").isVisible()) || /tab=readers/.test(page.url())) fail("Arrow key should switch back to Projects");

  // Import manuscript: the file is read in the browser, only real chapter
  // headings become sections, and the new project opens.
  let imported = null;
  await page.route("**/api/projects/import", async (route) => {
    imported = route.request().postDataJSON();
    await route.fulfill({ status: 201, contentType: "application/json", body: JSON.stringify({ project: { id: 7, url: "/project/the-quiet-harbour/" } }) });
  });
  await page.route("**/project/the-quiet-harbour/", (route) => route.fulfill({ status: 200, contentType: "text/html", body: "<title>opened</title>" }));
  const chooser = page.waitForEvent("filechooser");
  await page.locator("#importButton").click();
  await (await chooser).setFiles({ name: "the_quiet_harbour.txt", mimeType: "text/plain", buffer: Buffer.from("Chapter One\n\nPart of me wanted to stay.\n\nThe Morning After\n\nShe left early.\n\nChapter Two\n\nThe ferry was late.") });
  await page.waitForURL(/the-quiet-harbour/);
  if (!imported || imported.filename !== "the_quiet_harbour.txt" || imported.title !== "the quiet harbour") fail("Import request wrong: " + JSON.stringify(imported && { filename: imported.filename, title: imported.title }));
  if (imported.content !== "<h1>Chapter One</h1><p>Part of me wanted to stay.</p><p>The Morning After</p><p>She left early.</p><h1>Chapter Two</h1><p>The ferry was late.</p>") fail("Imported content wrong: " + imported.content);
  if (errors.length) fail("Page errors: " + errors.join(" | "));
  await browser.close();
  console.log("Projects page browser tests passed.");
} finally {
  server.kill("SIGTERM");
}
