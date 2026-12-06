// End-to-end test of the Cloudflare Worker (src/index.js) against an
// in-memory SQLite database that mimics the D1 binding.
// Usage: node tests/worker_api.mjs [output-directory]
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import worker from "../src/index.js";

const outputDir = process.argv[2] || "";
if (outputDir) mkdirSync(outputDir, { recursive: true });

const sqlite = new DatabaseSync(":memory:");
sqlite.exec(readFileSync(new URL("../migrations/0001_initial.sql", import.meta.url), "utf8"));

// Minimal D1 facade: prepare().bind().first()/all()/run().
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
const ASSETS = { fetch: async (request) => new Response("asset:" + new URL(request.url).pathname) };
const env = { DB, ASSETS, SESSION_SECRET: "test-secret-value" };
const ORIGIN = "https://magnolia.test";

let cookie = "";
async function call(path, { method = "GET", body, headers = {} } = {}) {
  const init = { method, headers: { ...headers } };
  if (cookie) init.headers.Cookie = cookie;
  if (body !== undefined) {
    init.headers["Content-Type"] = "application/json";
    init.body = JSON.stringify(body);
  }
  const response = await worker.fetch(new Request(ORIGIN + path, init), env);
  const setCookie = response.headers.get("Set-Cookie");
  if (setCookie) cookie = setCookie.split(";")[0];
  return response;
}

// Static scripts are served as files, even when their names start like a page route.
for (const file of ["/editor-tools.js", "/editor-extras.js", "/theme.js", "/style-check.js"]) {
  assert.equal(await (await call(file)).text(), "asset:" + file, file + " should be served as a static file");
}
assert.equal(await (await call("/editor")).text(), "asset:/editor.html");
assert.equal(await (await call("/project/my-novel/")).text(), "asset:/editor.html");
assert.equal(await (await call("/projects")).text(), "asset:/projects.html");
assert.equal(await (await call("/somewhere")).text(), "asset:/index.html");

// Health and registration.
assert.equal((await call("/api/health")).status, 200);
const register = await call("/auth", { method: "POST", body: { action: "register", email: "writer@example.test", password: "a-long-password" } });
assert.equal(register.status, 200);
const { token } = await register.json();
assert.ok(token, "register returns a session token");
assert.match(cookie, /^mm_session=/);
assert.match(register.headers.get("Set-Cookie"), /Max-Age=7776000/, "keep me signed in is the default: 90 days");

// Signed-in visitors to the landing and sign-in pages go to their projects.
for (const page of ["/", "/login"]) {
  const visit = await call(page);
  assert.equal(visit.status, 302, page + " should redirect when signed in");
  assert.equal(new URL(visit.headers.get("Location")).pathname, "/projects/");
}

// Without "keep me signed in", the cookie lasts only for the browser session.
const signedInCookie = cookie;
cookie = "";
const shortLogin = await call("/auth", { method: "POST", body: { action: "login", email: "writer@example.test", password: "a-long-password", remember: false } });
assert.equal(shortLogin.status, 200);
assert.doesNotMatch(shortLogin.headers.get("Set-Cookie"), /Max-Age/, "session cookie has no Max-Age");
const shortAccount = await call("/api/account");
assert.equal((await shortAccount.json()).remember, false);
assert.equal(shortAccount.headers.get("Set-Cookie"), null, "short sessions are not renewed");
const shortCookie = cookie;
cookie = signedInCookie;
// A remembered sign-in in use is renewed (checked five days later).
const realNow = Date.now;
Date.now = () => realNow() + 5 * 86400000;
try {
  const renewed = await call("/api/account");
  assert.match(renewed.headers.get("Set-Cookie") || "", /Max-Age=7776000/, "remembered sessions are renewed while in use");
} finally { Date.now = realNow; }
// Five wrong passwords lock an email for a while, account or not.
{
  const keep = cookie;
  cookie = "";
  const guess = (email, password) => call("/auth", { method: "POST", body: { action: "login", email, password } });
  for (let i = 0; i < 4; i += 1) assert.equal((await guess("writer@example.test", "wrong-guess")).status, 401);
  const locked = await guess("writer@example.test", "wrong-guess");
  assert.equal(locked.status, 429);
  assert.equal(locked.headers.get("Retry-After"), "900");
  assert.equal((await guess("writer@example.test", "a-long-password")).status, 429, "even the right password waits");
  let nobody;
  for (let i = 0; i < 5; i += 1) nobody = await guess("nobody@example.test", "x".repeat(10));
  assert.equal(nobody.status, 429, "unknown emails lock the same way, revealing nothing");
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM login_attempts WHERE email_hash LIKE '%@%'").get().n, 0, "emails are stored only as hashes");
  sqlite.exec("DELETE FROM login_attempts");
  assert.equal((await guess("writer@example.test", "a-long-password")).status, 200);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM login_attempts").get().n, 0, "a good sign-in clears the count");
  cookie = keep;
}
// Sign out everywhere else: the other browser is turned away, this one stays.
const signOutOthers = await call("/api/account/sign-out-others", { method: "POST" });
assert.equal(signOutOthers.status, 200);
const freshToken = (await signOutOthers.json()).token;
assert.ok(freshToken, "this device gets a fresh session");
const stayingCookie = cookie;
cookie = shortCookie;
assert.equal((await call("/api/account")).status, 401, "other sessions are signed out");
assert.equal((await call("/api/account", { headers: { Authorization: "Bearer " + token } })).status, 401, "the old bearer token is signed out too");
cookie = stayingCookie;
assert.equal((await call("/api/account")).status, 200, "this session stays signed in");
assert.equal(await (await call("/somewhere")).text(), "asset:/index.html");

// Bearer authentication works without a cookie.
const savedCookie = cookie;
cookie = "";
const bearer = await call("/api/account", { headers: { Authorization: "Bearer " + freshToken } });
assert.equal(bearer.status, 200, "Bearer token should authenticate");
assert.equal((await bearer.json()).email, "writer@example.test");
cookie = savedCookie;

// Import, save and fetch a project.
const imported = await call("/api/projects/import", {
  method: "POST",
  body: { filename: "chapter.txt", title: "Chapter One", content: "<h1>Chapter One</h1><p>The <strong>lantern</strong> “swung” <em>slowly</em>.</p><hr><blockquote>A quote (with brackets).</blockquote><script>alert(1)</script>" },
});
assert.equal(imported.status, 201);
const project = (await imported.json()).project;
assert.ok(!project.content.includes("<script"), "scripts are stripped");

// Search across every manuscript, with chapter context and quote folding.
const bookOne = (await (await call("/api/projects/import", { method: "POST", body: { filename: "b1.txt", title: "Book One", content: "<h1>Chapter One</h1><p>Mara's eyes were grey as the sea.</p><h1>Chapter Two</h1><p>Her grey eyes narrowed. Grey, grey, grey.</p>" } })).json()).project;
const found = await (await call("/api/search?q=" + encodeURIComponent("mara’s eyes"))).json();
assert.equal(found.results.length, 1);
assert.equal(found.results[0].title, "Book One");
assert.deepEqual(found.results[0].snippets[0], { before: "", match: "Mara's eyes", after: " were grey as the sea.", chapter: "Chapter One" });
const greys = (await (await call("/api/search?q=grey")).json()).results[0];
assert.equal(greys.count, 5);
assert.equal(greys.snippets.length, 3);
assert.equal(greys.snippets[1].chapter, "Chapter Two");
assert.deepEqual((await (await call("/api/search?q=g")).json()).results, []);
assert.deepEqual((await (await call("/api/search?q=" + encodeURIComponent("100%"))).json()).results, []);
await call(`/api/projects/${bookOne.id}`, { method: "DELETE" });

// Saving over a newer version made elsewhere is refused unless forced.
const firstSave = await call(`/api/projects/${project.id}`, { method: "POST", body: { content: "<p>Tab A</p>", base_updated_at: project.updated_at } });
assert.equal(firstSave.status, 200);
const { updated_at: afterA } = await firstSave.json();
const staleBase = new Date(Date.parse(afterA) - 60000).toISOString();
const stale = await call(`/api/projects/${project.id}`, { method: "POST", body: { content: "<p>Tab B</p>", base_updated_at: staleBase } });
assert.equal(stale.status, 409, "stale save is a conflict");
assert.equal((await stale.json()).conflict, true);
assert.equal((await call(`/api/projects/${project.id}`, { method: "POST", body: { content: "<p>Tab B</p>", base_updated_at: staleBase, force: true } })).status, 200, "forced save overwrites");
assert.equal((await call(`/api/projects/${project.id}`, { method: "POST", body: { content: project.content } })).status, 200, "saves without a base still work");

const duplicate = await call(`/api/projects/${project.id}/duplicate`, { method: "POST" });
assert.equal(duplicate.status, 201);
const copy = (await duplicate.json()).project;
assert.equal(copy.title, "Chapter One (copy)");
assert.equal(copy.content, project.content);
assert.notEqual(copy.id, project.id);
assert.equal((await call(`/api/projects/99999/duplicate`, { method: "POST" })).status, 404);

// Snapshots live on the account: create, list, fetch, delete, and stay private.
const snapCreate = await call(`/api/projects/${project.id}/snapshots`, { method: "POST", body: { label: "First draft", content: "<p>Hello there world</p><script>x</script>" } });
assert.equal(snapCreate.status, 201);
const snap = (await snapCreate.json()).snapshot;
assert.equal(snap.label, "First draft");
assert.equal(snap.word_count, 3);
assert.equal(snap.content, undefined, "listing payloads omit content");
const listed = (await (await call(`/api/projects/${project.id}/snapshots`)).json()).snapshots;
assert.deepEqual(listed.map((s) => s.label), ["First draft"]);
const fetched = (await (await call(`/api/projects/${project.id}/snapshots/${snap.id}`)).json()).snapshot;
assert.equal(fetched.content, "<p>Hello there world</p>", "snapshot content is sanitized");
for (let i = 0; i < 32; i += 1) await call(`/api/projects/${project.id}/snapshots`, { method: "POST", body: { label: "Auto " + i, content: "<p>v" + i + "</p>" } });
const capped = (await (await call(`/api/projects/${project.id}/snapshots`)).json()).snapshots;
assert.equal(capped.length, 30, "old snapshots are pruned");
assert.equal(capped[0].label, "Auto 31");
assert.equal((await call(`/api/projects/${project.id}/snapshots/${capped[0].id}`, { method: "DELETE" })).status, 200);
assert.equal((await call(`/api/projects/${project.id}/snapshots/${capped[0].id}`)).status, 404);
assert.equal((await call(`/api/projects/99999/snapshots`)).status, 404);

const listedProjects = (await (await call("/api/projects")).json()).projects;
const listedOriginal = listedProjects.find((item) => item.id === project.id);
assert.ok(listedOriginal.word_count >= 8 && listedOriginal.word_count <= 12, "approximate word count: " + listedOriginal.word_count);

// Comments and notebook round-trip, with unknown fields dropped and sizes capped.
assert.deepEqual((await (await call(`/api/projects/${project.id}/notes`)).json()).notes, { comments: [], notebook: "", statuses: {}, synopses: {}, cast: { notes: {}, hidden: [], added: [] }, cuts: [], chapters: {}, bible: [], activity: {}, structure: { template: "", basis: "current", notes: {} }, pitch: { logline: "", query: "", synopsis: "", comps: "", bio: "" } });
const notesSaved = await call(`/api/projects/${project.id}/notes`, { method: "PUT", body: { notes: { notebook: "Mara is left-handed.", comments: [{ id: "c1", quote: "lantern", prefix: "The ", suffix: " swung", text: "Brass or iron?", evil: "<script>" }, { id: "", quote: "dropped" }] } } });
assert.equal(notesSaved.status, 200);
const notesBack = (await (await call(`/api/projects/${project.id}/notes`)).json()).notes;
assert.equal(notesBack.notebook, "Mara is left-handed.");
assert.deepEqual(notesBack.comments.map((c) => [c.id, c.quote, c.text, c.resolved, c.evil]), [["c1", "lantern", "Brass or iron?", false, undefined]]);
// Chapter statuses, synopses and the cast list sync with the notes, bounded.
await call(`/api/projects/${project.id}/notes`, { method: "PUT", body: { notes: { notebook: "x", comments: [], statuses: { "Chapter One": "done", "": "draft" }, synopses: { "Chapter One": "Mara finds the lantern.", Long: "y".repeat(900) }, cast: { notes: { Mara: "Left-handed." }, hidden: ["Monday", 7, ""], added: ["The Ferryman"], extra: 1 } } } });
const synced = (await (await call(`/api/projects/${project.id}/notes`)).json()).notes;
assert.deepEqual(synced.statuses, { "Chapter One": "done" });
assert.equal(synced.synopses["Chapter One"], "Mara finds the lantern.");
assert.equal(synced.synopses.Long.length, 400);
assert.deepEqual(synced.cast, { notes: { Mara: "Left-handed." }, hidden: ["Monday", "7"], added: ["The Ferryman"] });
await call(`/api/projects/${project.id}/notes`, { method: "PUT", body: { notes: { cuts: [{ id: "k1", text: "A darling.", chapter: "Chapter One", created_at: "2026-01-01", junk: 1 }, { id: "k2", text: "" }] } } });
assert.deepEqual((await (await call(`/api/projects/${project.id}/notes`)).json()).notes.cuts, [{ id: "k1", text: "A darling.", chapter: "Chapter One", created_at: "2026-01-01" }]);
await call(`/api/projects/${project.id}/notes`, { method: "PUT", body: { notes: { pitch: { logline: "A keeper finds a lantern.", query: "q".repeat(9000), evil: "x" } } } });
const pitchBack = (await (await call(`/api/projects/${project.id}/notes`)).json()).notes.pitch;
assert.deepEqual(Object.keys(pitchBack), ["logline", "query", "synopsis", "comps", "bio"]);
assert.equal(pitchBack.logline, "A keeper finds a lantern.");
assert.equal(pitchBack.query.length, 8000);
await call(`/api/projects/${project.id}/notes`, { method: "PUT", body: { notes: { chapters: { "Chapter One": { pov: "Mara", when: "Day 1", x: 1 }, "Chapter Two": { pov: "" }, "": { pov: "Z" } } } } });
assert.deepEqual((await (await call(`/api/projects/${project.id}/notes`)).json()).notes.chapters, { "Chapter One": { pov: "Mara", when: "Day 1" } });
await call(`/api/projects/${project.id}/notes`, { method: "PUT", body: { notes: { bible: [{ id: "b1", name: " Saltmarsh ", kind: "place", aliases: "the Marsh", notes: "Fog.", x: 1 }, { id: "b2", name: "Oath", kind: "spell" }, { id: "", name: "No id" }, { id: "b3", name: "" }] } } });
assert.deepEqual((await (await call(`/api/projects/${project.id}/notes`)).json()).notes.bible, [{ id: "b1", name: "Saltmarsh", kind: "place", aliases: "the Marsh", notes: "Fog." }, { id: "b2", name: "Oath", kind: "other", aliases: "", notes: "" }]);
await call(`/api/projects/${project.id}/notes`, { method: "PUT", body: { notes: { structure: { template: "hero", basis: "target", notes: { midpoint: "She sees the drowned.", "Bad Key": "x", empty: "" } } } } });
assert.deepEqual((await (await call(`/api/projects/${project.id}/notes`)).json()).notes.structure, { template: "hero", basis: "target", notes: { midpoint: "She sees the drowned." } });
await call(`/api/projects/${project.id}/notes`, { method: "PUT", body: { notes: { activity: { "2026-12-01": { start: 100, last: 350.6, first: 1, at: 2, extra: 1 }, "bad-key": { start: 1 }, "2026-12-02": "x", "2026-12-03": { start: -5, last: "9" } } } } });
assert.deepEqual((await (await call(`/api/projects/${project.id}/notes`)).json()).notes.activity, { "2026-12-03": { start: 0, last: 9, first: 0, at: 0 }, "2026-12-01": { start: 100, last: 351, first: 1, at: 2 } });
// The projects list carries recent days from the synced log for the cards.
const listedCard = (await (await call("/api/projects")).json()).projects.find((item) => item.id === project.id);
assert.deepEqual(listedCard.recent_activity, { "2026-12-03": 9, "2026-12-01": 251 });
await call(`/api/projects/${project.id}/notes`, { method: "PUT", body: { notes: { structure: { template: "nonsense" } } } });
assert.deepEqual((await (await call(`/api/projects/${project.id}/notes`)).json()).notes.structure, { template: "", basis: "current", notes: {} });
assert.equal((await call(`/api/projects/99999/notes`)).status, 404);

// Beta readers: personal invitations, one device each. The old open share
// link is gone.
assert.equal((await call(`/api/projects/${project.id}/share`, { method: "POST" })).status, 410);
assert.deepEqual((await (await call(`/api/projects/${project.id}/readers`)).json()).readers, []);
assert.equal((await call(`/api/projects/${project.id}/readers`, { method: "POST", body: { name: " " } })).status, 400);
const created = await call(`/api/projects/${project.id}/readers`, { method: "POST", body: { name: "Priya", days: 30 } });
assert.equal(created.status, 201);
const invite = await created.json();
const inviteToken = invite.url.split("/").pop();
assert.match(inviteToken, /^[A-Za-z0-9_-]{24}$/);
assert.equal(invite.url, ORIGIN + "/read/" + inviteToken);
assert.ok(invite.reader.expires_at && !invite.reader.claimed);
assert.doesNotMatch(JSON.stringify(await (await call(`/api/projects/${project.id}/readers`)).json()), /token/, "tokens are never sent back");
const stored = await env.DB.prepare("SELECT token_hash FROM reader_invites WHERE id = ?").bind(invite.reader.id).first();
assert.notEqual(stored.token_hash, inviteToken, "only a hash of the inviteToken is stored");
const second = await (await call(`/api/projects/${project.id}/readers`, { method: "POST", body: { name: "Sam" } })).json();
const secondToken = second.url.split("/").pop();
const beforeShare = (await (await call(`/api/projects/${project.id}`)).json()).project;
await call(`/api/projects/${project.id}`, { method: "POST", body: { title: "Chapter One", content: '<h1>Chapter One</h1><p onclick="steal()">The <em>lantern</em> swung.<script>alert(1)</script><img src=x onerror="alert(2)"></p>' } });
const ownerCookie = cookie;
// The first device to open the link claims it.
cookie = "";
const readPublic = await call(`/api/read/${inviteToken}`);
assert.equal(readPublic.status, 200);
assert.equal(readPublic.headers.get("Cache-Control"), "no-store, max-age=0");
assert.equal(readPublic.headers.get("X-Frame-Options"), "DENY");
assert.match(readPublic.headers.get("Set-Cookie"), /HttpOnly; SameSite=Strict.*Secure/);
const readerCookie = cookie;
// No text until the reader agrees to keep the draft confidential.
const gate = await readPublic.json();
assert.equal(gate.agreement_needed, true);
assert.equal(gate.html, undefined, "no text before the agreement");
assert.equal(gate.reader.name, "Priya");
assert.equal((await call(`/api/read/${inviteToken}/comments`, { method: "POST", body: { quote: "The lantern swung.", text: "Early" } })).status, 403, "no feedback before the agreement");
assert.equal((await call(`/api/read/${inviteToken}/agree`, { method: "POST" })).status, 200);
const reading = await (await call(`/api/read/${inviteToken}`)).json();
assert.equal(reading.title, "Chapter One");
assert.equal(reading.html.replace(/[\u200b\u200c\u2060]/g, ""), "<h1>Chapter One</h1>\n<p>The <em>lantern</em> swung.</p>");
assert.match(reading.html, /<p>The \u2060[\u200b\u200c]{16}\u2060<em>/, "paragraphs carry the reader's trace mark");
assert.doesNotMatch(reading.html, /script|onclick|onerror|img/);
assert.equal(reading.reader.name, "Priya");
assert.match(reading.reader.code, /^\d{4}-[0-9a-f]{6}$/);
assert.equal((await call(`/api/read/${inviteToken}`)).status, 200, "the same device reads again");
// Anyone else with the link is turned away, even with a made-up cookie.
cookie = "";
assert.equal((await call(`/api/read/${inviteToken}`)).status, 403);
cookie = `mmr_${invite.reader.id}=guess`;
assert.equal((await call(`/api/read/${inviteToken}`)).status, 403);
assert.equal((await call(`/api/read/${inviteToken}/comments`, { method: "POST", body: { quote: "The lantern swung.", text: "Mine now" } })).status, 403);
cookie = ownerCookie;
const warned = (await (await call(`/api/projects/${project.id}/readers`)).json()).readers.find((r) => r.name === "Priya");
assert.equal(warned.blocked_attempts, 3, "the author sees attempts from other devices");
assert.ok(warned.last_blocked_at);
cookie = readerCookie;
const readPage = await call(`/read/${inviteToken}`);
assert.equal(readPage.status, 200, "reader page is served");
assert.equal(readPage.headers.get("X-Robots-Tag"), "noindex, nofollow, noarchive");
assert.equal((await call(`/api/read/not-a-real-inviteToken-at-all`)).status, 404);
assert.equal((await call(`/api/projects/${project.id}/readers`)).status, 401, "managing readers needs the owner");
// Readers can leave feedback, which only the author sees, under the name
// the author gave them.
const sent = await call(`/api/read/${inviteToken}/comments`, { method: "POST", body: { name: "Someone Else", quote: "The lantern swung.", prefix: "", suffix: "", text: "Loved this image.\u0007" } });
assert.equal(sent.status, 201);
assert.equal((await call(`/api/read/${inviteToken}/comments`, { method: "POST", body: { text: "   " } })).status, 400);
assert.equal((await call(`/api/read/${inviteToken}/comments`, { method: "POST", headers: { Origin: "https://evil.example" }, body: { text: "x" } })).status, 403);
assert.equal((await call(`/api/projects/${project.id}/reader-comments`)).status, 401);
cookie = ownerCookie;
const feedback = (await (await call(`/api/projects/${project.id}/reader-comments`)).json()).comments;
const listedShared = (await (await call("/api/projects")).json()).projects.find((item) => item.id === project.id);
assert.equal(listedShared.shared, true);
assert.equal(listedShared.reader_feedback, 1);
assert.deepEqual(feedback.map((c) => [c.reader_name, c.quote, c.text, c.resolved]), [["Priya", "The lantern swung.", "Loved this image.", false]]);
await call(`/api/projects/${project.id}/reader-comments/${feedback[0].id}`, { method: "PATCH", body: { resolved: true } });
assert.equal((await (await call(`/api/projects/${project.id}/reader-comments`)).json()).comments[0].resolved, true);
await call(`/api/projects/${project.id}/reader-comments/${feedback[0].id}`, { method: "DELETE" });
assert.deepEqual((await (await call(`/api/projects/${project.id}/reader-comments`)).json()).comments, []);
// Quick reactions: a reaction alone is enough, but it needs a paragraph.
cookie = readerCookie;
assert.equal((await call(`/api/read/${inviteToken}/comments`, { method: "POST", body: { reaction: "slow", quote: "The lantern swung." } })).status, 201);
assert.equal((await call(`/api/read/${inviteToken}/comments`, { method: "POST", body: { reaction: "slow" } })).status, 400);
assert.equal((await call(`/api/read/${inviteToken}/comments`, { method: "POST", body: { reaction: "meh", quote: "x" } })).status, 400);
assert.equal((await call(`/api/read/${inviteToken}/comments`, { method: "POST", body: { reaction: "loved", quote: "Dawn.", text: "Gorgeous." } })).status, 201);
cookie = ownerCookie;
const reacted = await (await call(`/api/projects/${project.id}/reader-comments`)).json();
assert.deepEqual(reacted.reactions.map((r) => [r.reaction, r.quote]), [["slow", "The lantern swung."], ["loved", "Dawn."]]);
assert.equal(reacted.comments.length, 1);
// Reading progress per invitation: only moves forward.
cookie = readerCookie;
assert.equal((await call(`/api/read/${inviteToken}/progress`, { method: "POST", body: { chapter: 2, chapters: 3 } })).status, 200);
assert.equal((await call(`/api/read/${inviteToken}/progress`, { method: "POST", body: { chapter: 1, chapters: 3 } })).status, 200);
cookie = "";
assert.equal((await call(`/api/read/${secondToken}/agree`, { method: "POST" })).status, 200);
assert.equal((await call(`/api/read/${secondToken}/progress`, { method: "POST", body: { chapter: 9, chapters: 3, finished: true } })).status, 200);
cookie = ownerCookie;
assert.deepEqual((await (await call(`/api/projects/${project.id}/reader-comments`)).json()).progress, [{ furthest: 2, chapters: 3, finished: false }, { furthest: 3, chapters: 3, finished: true }]);
const roster = (await (await call(`/api/projects/${project.id}/readers`)).json()).readers;
assert.deepEqual(roster.map((r) => [r.name, r.claimed, r.opens, r.progress.furthest]), [["Priya", true, 2, 2], ["Sam", true, 0, 3]]);
const listedReaders = (await (await call("/api/projects")).json()).projects.find((item) => item.id === project.id);
assert.deepEqual([listedReaders.readers, listedReaders.readers_finished], [2, 1]);
assert.equal((await call(`/api/projects/${project.id}/reader-reactions`, { method: "DELETE" })).status, 200);
assert.deepEqual((await (await call(`/api/projects/${project.id}/reader-comments`)).json()).reactions, []);
assert.deepEqual((await (await call(`/api/projects/${project.id}/reader-comments`)).json()).progress, []);
for (const c of reacted.comments) await call(`/api/projects/${project.id}/reader-comments/${c.id}`, { method: "DELETE" });
// A new link: the old one stops working, and the next device claims it.
const renewed = await (await call(`/api/projects/${project.id}/readers/${invite.reader.id}/link`, { method: "POST" })).json();
const newToken = renewed.url.split("/").pop();
assert.notEqual(newToken, inviteToken);
assert.equal(renewed.reader.claimed, false);
cookie = readerCookie;
assert.equal((await call(`/api/read/${inviteToken}`)).status, 404, "the old link stops working");
cookie = "";
assert.equal((await call(`/api/read/${newToken}`)).status, 200, "a new device claims the new link");
const newDevice = cookie;
cookie = readerCookie;
assert.equal((await call(`/api/read/${newToken}`)).status, 403);
// Removing a reader withdraws the invitation.
cookie = ownerCookie;
assert.equal((await (await call(`/api/projects/${project.id}/readers/${invite.reader.id}`, { method: "DELETE" })).json()).status, "removed");
cookie = newDevice;
assert.equal((await call(`/api/read/${newToken}`)).status, 404, "a removed reader's link stops working");
assert.equal((await call(`/api/read/${newToken}/comments`, { method: "POST", body: { text: "late" } })).status, 404);
cookie = ownerCookie;
assert.deepEqual((await (await call(`/api/projects/${project.id}/readers`)).json()).readers.map((r) => r.name), ["Sam"]);
await call(`/api/projects/${project.id}/readers/${second.reader.id}`, { method: "DELETE" });
await call(`/api/projects/${project.id}`, { method: "POST", body: { title: beforeShare.title, content: beforeShare.content, force: true } });


const rejected = await call("/api/projects/import", { method: "POST", body: { filename: "x.html", title: "x", content: "<p>x</p>" } });
assert.equal(rejected.status, 400);

// Exports: txt, docx, pdf succeed; html is rejected like the Flask app.
const expected = {
  txt: "text/plain",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  pdf: "application/pdf",
  md: "text/markdown",
  epub: "application/epub+zip",
};
if (outputDir) writeFileSync(join(outputDir, "content.html"), project.content);
for (const [format, type] of Object.entries(expected)) {
  const response = await call(`/api/projects/${project.id}/export/${format}`);
  assert.equal(response.status, 200, format + " export status");
  assert.ok(response.headers.get("Content-Type").startsWith(type), format + " content type");
  assert.match(response.headers.get("Content-Disposition"), /^attachment; filename="Chapter_One\./);
  const bytes = new Uint8Array(await response.arrayBuffer());
  assert.ok(bytes.length > 20, format + " has data");
  if (format === "docx") assert.deepEqual([...bytes.slice(0, 2)], [0x50, 0x4b], "docx is a zip");
  if (format === "pdf") assert.equal(new TextDecoder().decode(bytes.slice(0, 5)), "%PDF-");
  if (format === "epub") assert.equal(new TextDecoder().decode(bytes.slice(30, 38)), "mimetype", "epub starts with its mimetype entry");
  if (format === "md") assert.match(new TextDecoder().decode(bytes), /^# Chapter One\n\nThe \*\*lantern\*\*/);
  if (outputDir) writeFileSync(join(outputDir, "export." + format), bytes);
}
const submission = await call(`/api/projects/${project.id}/export/pdf?style=submission&author=Jane%20Writer`);
assert.equal(submission.status, 200);
assert.match(submission.headers.get("Content-Disposition"), /Chapter_One\.submission\.pdf/);
const submissionBytes = new Uint8Array(await submission.arrayBuffer());
if (outputDir) writeFileSync(join(outputDir, "submission.pdf"), submissionBytes);
const authoredEpub = new Uint8Array(await (await call(`/api/projects/${project.id}/export/epub?author=Jane%20Writer`)).arrayBuffer());
assert.ok(new TextDecoder().decode(authoredEpub).includes("<dc:creator>Jane Writer</dc:creator>"), "EPUB should name the author");
const submissionDocx = await call(`/api/projects/${project.id}/export/docx?style=submission&author=Jane%20Writer`);
assert.equal(submissionDocx.status, 200);
assert.match(submissionDocx.headers.get("Content-Disposition"), /Chapter_One\.submission\.docx/);
if (outputDir) writeFileSync(join(outputDir, "submission.docx"), new Uint8Array(await submissionDocx.arrayBuffer()));
const html = await call(`/api/projects/${project.id}/export/html`);
assert.equal(html.status, 400);
assert.match((await html.json()).error, /docx, epub, md, pdf, or txt/);

// An invitation can share only the opening chapters; the rest is never sent.
await call(`/api/projects/${project.id}`, { method: "POST", body: { title: "Chapter One", content: "<p>Epigraph.</p><h1>One</h1><p>First.</p><h1>Two</h1><p>Secret second.</p><h1>Three</h1><p>Third.</p>" } });
const sample = await (await call(`/api/projects/${project.id}/readers`, { method: "POST", body: { name: "Agent", chapters: 1 } })).json();
assert.equal(sample.reader.chapter_limit, 1);
const sampleToken = sample.url.split("/").pop();
const authorCookie = cookie;
cookie = "";
await call(`/api/read/${sampleToken}`);
await call(`/api/read/${sampleToken}/agree`, { method: "POST" });
const sampled = await (await call(`/api/read/${sampleToken}`)).json();
assert.equal(sampled.partial, true);
assert.match(sampled.html, /Epigraph[\s\S]*First\./);
assert.doesNotMatch(sampled.html, /Secret|Third|Two/, "later chapters are never sent");
assert.equal(sampled.words, 3, "word count covers only what was shared");
cookie = authorCookie;
// The author's preview: the reader page's data, marked as a preview, for the owner only.
const previewed = await call(`/api/projects/${project.id}/reader-preview`);
assert.equal(previewed.status, 200);
const previewData = await previewed.json();
assert.equal(previewData.preview, true);
assert.match(previewData.html, /Secret second\./, "the preview shows the whole manuscript");
cookie = "";
assert.equal((await call(`/api/projects/${project.id}/reader-preview`)).status, 401);
cookie = authorCookie;
// Pausing stops a reader (or everyone) without removing them.
const sampleCookie = "";
assert.equal((await call(`/api/projects/${project.id}/readers/${sample.reader.id}`, { method: "PATCH", body: { paused: "yes" } })).status, 400);
assert.equal((await call(`/api/projects/${project.id}/readers/${sample.reader.id}`, { method: "PATCH", body: { paused: true } })).status, 200);
assert.equal((await (await call(`/api/projects/${project.id}/readers`)).json()).readers.find((r) => r.id === sample.reader.id).paused, true);
assert.equal((await call(`/api/projects/${project.id}/readers/99999`, { method: "PATCH", body: { paused: true } })).status, 404);
cookie = sampleCookie;
const pausedRead = await call(`/api/read/${sampleToken}`);
cookie = authorCookie;
assert.equal(pausedRead.status, 423);
assert.equal((await call(`/api/projects/${project.id}/readers`, { method: "PATCH", body: { paused: false } })).status, 200);
assert.ok((await (await call(`/api/projects/${project.id}/readers`)).json()).readers.every((r) => !r.paused), "resume everyone");

// Long manuscripts paginate in the PDF.
const long = Array.from({ length: 120 }, (_, i) => `<p>Paragraph ${i + 1}: ${"words flow onward ".repeat(12)}</p>`).join("");
await call(`/api/projects/${project.id}`, { method: "POST", body: { title: "Chapter One", content: long } });
const longPdf = new TextDecoder("latin1").decode(await (await call(`/api/projects/${project.id}/export/pdf`)).arrayBuffer());
const pageCount = Number(longPdf.match(/\/Type \/Pages \/Kids \[[^\]]*\] \/Count (\d+)/)[1]);
assert.ok(pageCount > 3, "long manuscript spans several PDF pages");

// Logout clears the cookie.
const logout = await call("/logout", { method: "POST" });
assert.equal(logout.status, 200);
assert.match(logout.headers.get("Set-Cookie"), /Max-Age=0/);
assert.equal((await call("/api/account")).status, 401, "logged-out session is rejected");

console.log("Worker API tests passed.");
