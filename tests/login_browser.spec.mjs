// Browser test for the sign-in page: show-password, Caps Lock hint and the sign-up toggle.
// Usage: node tests/login_browser.spec.mjs
import { chromium } from "playwright";
import { spawn } from "node:child_process";

const port = 4177;
const server = spawn("python", ["-m", "http.server", String(port), "--directory", "public"], { stdio: "ignore" });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const fail = (message) => { throw new Error(message); };

try {
  await sleep(800);
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}) });
  const page = await browser.newPage({ viewport: { width: 420, height: 860 } });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  let authBody = null;
  await page.route("**/auth", async (route) => {
    authBody = JSON.parse(route.request().postData());
    await route.fulfill({ status: 401, contentType: "application/json", body: JSON.stringify({ error: "Wrong email or password." }) });
  });
  // Wait for "load": the page moves focus on pageshow, which must not land
  // in the middle of the steps below.
  await page.goto(`http://127.0.0.1:${port}/login.html`, { waitUntil: "load" });

  await page.locator("#passwordInput").fill("secret-words");
  await page.locator("#passwordReveal").click();
  if ((await page.locator("#passwordInput").getAttribute("type")) !== "text") fail("Show should reveal the password");
  if ((await page.locator("#passwordReveal").getAttribute("aria-pressed")) !== "true") fail("Show button should report its state");
  await page.locator("#passwordReveal").click();
  if ((await page.locator("#passwordInput").getAttribute("type")) !== "password") fail("Hide should mask the password again");

  // Simulate Caps Lock with key events: the real key is unreliable on CI machines.
  const capsKey = (on) => page.locator("#passwordInput").evaluate((field, state) => field.dispatchEvent(new KeyboardEvent("keyup", { key: "a", modifierCapsLock: state, bubbles: true })), on);
  await capsKey(true);
  if (!(await page.locator("#capsNote").isVisible())) fail("Caps Lock hint should show when Caps Lock is on");
  await capsKey(false);
  if (await page.locator("#capsNote").isVisible()) fail("Caps Lock hint should hide when Caps Lock is off");
  if ((await page.locator("#passwordInput").inputValue()) !== "secret-words") fail("Password should be unchanged: " + JSON.stringify(await page.locator("#passwordInput").inputValue()));

  await page.locator("#authToggle").focus();
  await page.keyboard.press("Enter");
  if ((await page.locator("#authSubmit").innerText()) !== "Create Account") fail("Sign-up toggle should work from the keyboard");
  if (authBody) fail("Toggling should not submit the form");
  await page.locator("#emailInput").fill("writer@example.test");
  await page.locator("#authSubmit").click();
  await page.locator("#message", { hasText: "Wrong email" }).waitFor();
  if (!authBody || authBody.action !== "register" || authBody.password !== "secret-words") fail("Form should submit the register action");
  if (authBody.remember !== true) fail("Keep me signed in should be on by default");
  await page.locator("label.remember").click();
  await page.locator("#authSubmit").click();
  await page.waitForFunction(() => !document.getElementById("authSubmit").disabled);
  if (authBody.remember !== false) fail("Unticking Keep me signed in should send remember: false");
  // A server that signs in with a cookie only (the Flask app) still gets you in.
  await page.unroute("**/auth");
  await page.route("**/auth", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ status: "success" }) }));
  await page.route("**/projects/", (route) => route.fulfill({ status: 200, contentType: "text/html", body: "<title>Projects</title>" }));
  await page.locator("#authSubmit").click();
  await page.waitForURL(/\/projects\/$/);
  await page.goto(`http://127.0.0.1:${port}/login.html`, { waitUntil: "domcontentloaded" });
  await page.locator("[data-theme-toggle]").click();
  if (!(await page.evaluate(() => document.body.classList.contains("theme-night")))) fail("Theme toggle should switch to night");
  await page.reload({ waitUntil: "domcontentloaded" });
  if (!(await page.evaluate(() => document.body.classList.contains("theme-night")))) fail("Night theme should persist across pages");
  if ((await page.locator("[data-theme-toggle]").getAttribute("aria-pressed")) !== "true") fail("Theme toggle should report its state");
  if (errors.length) fail("Page errors: " + errors.join(" | "));
  await browser.close();
  console.log("Login page browser tests passed.");
} finally {
  server.kill("SIGTERM");
}
