import { buildDocx, buildSubmissionDocx, buildPdf, buildMarkdown, buildEpub, buildReaderHtml } from "./exporters.js";

const COOKIE = "mm_session";
const SESSION_DAYS = 90; // "Keep me signed in": renewed while in use
const SHORT_SESSION_HOURS = 12; // otherwise: until the browser closes, at most 12 hours
const MAX_CONTENT_BYTES = 1_500_000;

function json(data, status = 200, headers = {}) {
  const responseHeaders = new Headers(headers);
  responseHeaders.set("Content-Type", "application/json; charset=utf-8");
  return new Response(JSON.stringify(data), {
    status,
    headers: responseHeaders,
  });
}

function b64url(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function utf8b64url(value) {
  return b64url(new TextEncoder().encode(value));
}

function fromB64url(value) {
  const padded = value.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((value.length + 3) % 4);
  const binary = atob(padded);
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

async function hmac(secret, value) {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(value)));
}

async function createSession(userId, secret, remember = true) {
  const payload = utf8b64url(JSON.stringify({
    uid: Number(userId),
    exp: Date.now() + (remember ? SESSION_DAYS * 86400000 : SHORT_SESSION_HOURS * 3600000),
    rm: remember ? 1 : 0,
    iat: Date.now(),
  }));
  const signature = b64url(await hmac(secret, payload));
  return payload + "." + signature;
}

async function verifySession(token, secret) {
  if (!token || !token.includes(".")) return null;
  const [payload, signature] = token.split(".", 2);
  if (!payload || !signature) return null;
  try {
    const expected = await hmac(secret, payload);
    const actual = fromB64url(signature);
    if (actual.length !== expected.length) return null;
    let mismatch = 0;
    for (let i = 0; i < expected.length; i++) mismatch |= expected[i] ^ actual[i];
    if (mismatch !== 0) return null;
    const data = JSON.parse(new TextDecoder().decode(fromB64url(payload)));
    if (!data.uid || !data.exp || Date.now() >= data.exp) return null;
    return { id: Number(data.uid), exp: Number(data.exp), remember: data.rm !== 0, iat: Number(data.iat) || 0 };
  } catch {
    return null;
  }
}

function parseCookies(header) {
  const cookies = {};
  for (const part of (header || "").split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key) cookies[key] = rest.join("=");
  }
  return cookies;
}

function cookieHeader(value, maxAge) {
  const parts = [
    `${COOKIE}=${value}`,
    "Path=/",
    "HttpOnly",
    "Secure",
    "SameSite=Lax",
  ];
  if (maxAge !== undefined) parts.push(`Max-Age=${maxAge}`);
  return parts.join("; ");
}

async function hashPassword(password) {
  const iterations = 600000;
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password),
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  const bits = new Uint8Array(await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt, iterations },
    key,
    256,
  ));
  return `pbkdf2_sha256$${iterations}$${b64url(salt)}$${b64url(bits)}`;
}

async function verifyPassword(password, stored) {
  const [scheme, rawIterations, salt64, hash64] = String(stored || "").split("$");
  if (scheme !== "pbkdf2_sha256") return false;
  const iterations = Number(rawIterations);
  if (!iterations || !salt64 || !hash64) return false;
  try {
    const salt = fromB64url(salt64);
    const expected = fromB64url(hash64);
    const key = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(password),
      "PBKDF2",
      false,
      ["deriveBits"],
    );
    const actual = new Uint8Array(await crypto.subtle.deriveBits(
      { name: "PBKDF2", hash: "SHA-256", salt, iterations },
      key,
      expected.length * 8,
    ));
    if (actual.length !== expected.length) return false;
    let mismatch = 0;
    for (let i = 0; i < expected.length; i++) mismatch |= actual[i] ^ expected[i];
    return mismatch === 0;
  } catch {
    return false;
  }
}

function db(env) {
  return env.DB;
}

async function first(env, sql, ...values) {
  return db(env).prepare(sql).bind(...values).first();
}

async function all(env, sql, ...values) {
  const result = await db(env).prepare(sql).bind(...values).all();
  return result.results || [];
}

async function run(env, sql, ...values) {
  return db(env).prepare(sql).bind(...values).run();
}

async function currentUser(request, env) {
  const authorization = request.headers.get("Authorization") || "";
  const bearer = authorization.match(/^Bearer\s+(.+)$/i);
  const cookies = parseCookies(request.headers.get("Cookie"));
  const token = bearer ? bearer[1].trim() : cookies[COOKIE];
  const session = await verifySession(token, env.SESSION_SECRET || "");
  if (!session) return null;
  await ensureSessionsColumn(env);
  const user = await first(env, "SELECT id, email, sessions_after FROM users WHERE id = ? LIMIT 1", session.id);
  // "Sign out everywhere else" turns away every session issued before it.
  if (user && session.iat < Number(user.sessions_after || 0)) return null;
  return user ? { id: Number(user.id), email: user.email, session } : null;
}
let sessionsColumnReady = false;
async function ensureSessionsColumn(env) {
  if (sessionsColumnReady) return;
  try { await run(env, "ALTER TABLE users ADD COLUMN sessions_after INTEGER NOT NULL DEFAULT 0"); } catch {}
  sessionsColumnReady = true;
}

function requireSameOrigin(request) {
  const origin = request.headers.get("Origin");
  if (!origin) return true;
  return origin === new URL(request.url).origin;
}

function slugify(value) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 150) || "project";
}

async function uniqueSlug(env, userId, title, projectId = null) {
  const base = slugify(title);
  let candidate = base;
  for (let n = 2; n < 10000; n++) {
    const row = projectId
      ? await first(env, "SELECT id FROM projects WHERE user_id = ? AND slug = ? AND id != ? LIMIT 1", userId, candidate, projectId)
      : await first(env, "SELECT id FROM projects WHERE user_id = ? AND slug = ? LIMIT 1", userId, candidate);
    if (!row) return candidate;
    candidate = `${base}-${n}`;
  }
  throw new Error("Could not generate a unique project URL.");
}

function projectUrl(slug) {
  return "/project/" + encodeURIComponent(slug) + "/";
}

function decodeEntities(value) {
  return String(value || "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&#x27;/gi, "'");
}

function htmlToText(value) {
  let text = String(value || "");
  text = text.replace(/<\s*(br|\/p|\/div|\/h[1-6]|\/li|\/blockquote|hr)\s*\/?>/gi, "\n");
  text = text.replace(/<[^>]*>/g, "");
  text = decodeEntities(text).replace(/\u00a0/g, " ");
  return text.replace(/[ \t]+/g, " ").replace(/ *\n */g, "\n").trim();
}

const ALLOWED_TAGS = new Set([
  "p", "div", "h1", "h2", "h3", "h4", "h5", "h6",
  "strong", "b", "em", "i", "u", "s", "strike", "br",
  "blockquote", "ul", "ol", "li", "a", "hr", "span", "mark",
]);

function safeStyle(value) {
  const allowed = new Set([
    "color", "background-color", "font-size", "text-align",
    "font-family", "letter-spacing", "margin-left", "margin-right",
  ]);
  const output = [];
  for (const declaration of String(value || "").split(";")) {
    const index = declaration.indexOf(":");
    if (index < 0) continue;
    const name = declaration.slice(0, index).trim().toLowerCase();
    const val = declaration.slice(index + 1).trim();
    if (!allowed.has(name)) continue;
    if (!/^(?:#[0-9a-f]{3,8}|[a-zA-Z ]+|[0-9.]+(?:px|pt|em|rem|%)?)$/i.test(val)) continue;
    output.push(`${name}:${val}`);
  }
  return output.join(";");
}

function sanitizeHtml(value) {
  let html = String(value || "");
  html = html.replace(/<!--[\s\S]*?-->/g, "");
  html = html.replace(/<\s*(script|style|iframe|object|embed|svg|math|form|input|button|link|meta|base|video|audio)[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, "");
  html = html.replace(/<\s*(script|style|iframe|object|embed|svg|math|form|input|button|link|meta|base|video|audio)[^>]*\/?>/gi, "");
  return html.replace(/<\/?([a-z0-9]+)([^>]*)>/gi, (full, rawTag, rawAttrs) => {
    const tag = String(rawTag).toLowerCase();
    if (!ALLOWED_TAGS.has(tag)) return "";
    if (full.startsWith("</")) return ["br", "hr"].includes(tag) ? "" : `</${tag}>`;
    if (tag === "br" || tag === "hr") return `<${tag}>`;
    if (tag === "a") {
      const hrefMatch = String(rawAttrs || "").match(/\bhref\s*=\s*["']([^"']+)["']/i);
      const href = hrefMatch ? hrefMatch[1].trim() : "";
      if (/^(https?:|mailto:)/i.test(href)) {
        return `<a href="${escapeAttr(href)}" target="_blank" rel="noopener">`;
      }
      return "<a>";
    }
    const styleMatch = String(rawAttrs || "").match(/\bstyle\s*=\s*["']([^"']*)["']/i);
    const style = styleMatch ? safeStyle(styleMatch[1]) : "";
    return style ? `<${tag} style="${escapeAttr(style)}">` : `<${tag}>`;
  }).trim();
}

function escapeAttr(value) {
  return String(value || "").replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function contentTooLarge(content) {
  return new TextEncoder().encode(String(content || "")).byteLength > MAX_CONTENT_BYTES;
}

async function asset(request, env, path) {
  const url = new URL(request.url);
  url.pathname = path;
  return env.ASSETS.fetch(new Request(url.toString(), request));
}

async function requireUser(request, env) {
  const user = await currentUser(request, env);
  if (!user) return null;
  return user;
}

const MAX_SNAPSHOTS_PER_PROJECT = 30;
let snapshotTableReady = false;
async function ensureSnapshotTable(env) {
  if (snapshotTableReady) return;
  await run(env, "CREATE TABLE IF NOT EXISTS snapshots (id INTEGER PRIMARY KEY AUTOINCREMENT, project_id INTEGER NOT NULL, user_id INTEGER NOT NULL, label TEXT NOT NULL DEFAULT '', content TEXT NOT NULL DEFAULT '', word_count INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE, FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE)");
  await run(env, "CREATE INDEX IF NOT EXISTS idx_snapshots_project_created ON snapshots(project_id, created_at DESC)");
  snapshotTableReady = true;
}
// Where a query turns up in each manuscript: a count and up to three
// snippets, each with the chapter it falls in. Curly and straight quotes
// match each other, and case is ignored.
const foldQuotes = (value) => value.replace(/[‘’]/g, "'").replace(/[“”]/g, '"').toLowerCase();
export function searchManuscripts(rows, query) {
  const needle = foldQuotes(query);
  const results = [];
  for (const row of rows) {
    const text = htmlToText(row.content || "");
    const haystack = foldQuotes(text);
    const headings = [];
    let from = 0;
    for (const match of String(row.content || "").matchAll(/<h[12][^>]*>([\s\S]*?)<\/h[12]>/gi)) {
      const title = htmlToText(match[1]);
      if (!title) continue;
      const at = text.indexOf(title, from);
      if (at < 0) continue;
      headings.push({ title, at });
      from = at + title.length;
    }
    let count = 0;
    const snippets = [];
    let at = haystack.indexOf(needle);
    while (at >= 0 && count < 999) {
      count += 1;
      if (snippets.length < 3) {
        const start = Math.max(0, text.lastIndexOf("\n", at) + 1, at - 70);
        const lineEnd = text.indexOf("\n", at + needle.length);
        const end = Math.min(lineEnd < 0 ? text.length : lineEnd, at + needle.length + 70);
        const chapter = headings.filter((heading) => heading.at <= at).pop();
        snippets.push({ before: (start > 0 && text[start - 1] !== "\n" ? "…" : "") + text.slice(start, at), match: text.slice(at, at + needle.length), after: text.slice(at + needle.length, end) + (end < text.length && text[end] !== "\n" ? "…" : ""), chapter: chapter ? chapter.title : "" });
      }
      at = haystack.indexOf(needle, at + needle.length);
    }
    if (count) results.push({ id: Number(row.id), title: row.title || "Untitled manuscript", url: projectUrl(row.slug), count, snippets });
  }
  return results.slice(0, 30);
}

function countWords(text) {
  return (String(text || "").match(/[A-Za-z0-9](?:[A-Za-z0-9'’-]*[A-Za-z0-9])?/g) || []).length;
}
// Read-only share links for beta readers: one unguessable token per project,
// which the owner can turn off at any time.
let sharesTableReady = false;
async function ensureSharesTable(env) {
  if (sharesTableReady) return;
  await run(env, "CREATE TABLE IF NOT EXISTS shares (token TEXT PRIMARY KEY, project_id INTEGER NOT NULL UNIQUE, user_id INTEGER NOT NULL, created_at TEXT NOT NULL, FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE, FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE)");
  sharesTableReady = true;
}
// Feedback left by readers on a share link, private to the author.
const MAX_READER_COMMENTS = 300;
let readerCommentsReady = false;
async function ensureReaderCommentsTable(env) {
  if (readerCommentsReady) return;
  await run(env, "CREATE TABLE IF NOT EXISTS reader_comments (id INTEGER PRIMARY KEY AUTOINCREMENT, project_id INTEGER NOT NULL, user_id INTEGER NOT NULL, reader_name TEXT NOT NULL DEFAULT '', quote TEXT NOT NULL DEFAULT '', prefix TEXT NOT NULL DEFAULT '', suffix TEXT NOT NULL DEFAULT '', text TEXT NOT NULL DEFAULT '', resolved INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE, FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE)");
  await run(env, "CREATE INDEX IF NOT EXISTS idx_reader_comments_project ON reader_comments(project_id, created_at)");
  readerCommentsReady = true;
}
const whole = (value, max) => Math.max(0, Math.min(max, Math.round(Number(value) || 0)));
const STRUCTURE_TEMPLATES = new Set(["three-act", "fifteen-beat", "hero", "seven-point"]);
const BIBLE_KINDS = new Set(["place", "object", "term", "group", "event", "other"]);
let readerReactionsReady = false;
const READER_REACTIONS = new Set(["loved", "funny", "gripping", "slow", "confused"]);
const MAX_READER_REACTIONS = 1000;
async function ensureReaderReactionsTable(env) {
  if (readerReactionsReady) return;
  await run(env, "CREATE TABLE IF NOT EXISTS reader_reactions (id INTEGER PRIMARY KEY AUTOINCREMENT, project_id INTEGER NOT NULL, user_id INTEGER NOT NULL, reaction TEXT NOT NULL, quote TEXT NOT NULL DEFAULT '', prefix TEXT NOT NULL DEFAULT '', suffix TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE, FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE)");
  await run(env, "CREATE INDEX IF NOT EXISTS idx_reader_reactions_project ON reader_reactions(project_id, created_at)");
  readerReactionsReady = true;
}
let readerProgressReady = false;
const MAX_READERS = 1000;
async function ensureReaderProgressTable(env) {
  if (readerProgressReady) return;
  await run(env, "CREATE TABLE IF NOT EXISTS reader_progress (project_id INTEGER NOT NULL, user_id INTEGER NOT NULL, reader_key TEXT NOT NULL, furthest INTEGER NOT NULL DEFAULT 0, chapters INTEGER NOT NULL DEFAULT 0, finished INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL, PRIMARY KEY (project_id, reader_key), FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE, FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE)");
  readerProgressReady = true;
}
function readerReactionPayload(row) {
  return { id: row.id, reaction: row.reaction, quote: row.quote, prefix: row.prefix, suffix: row.suffix, created_at: row.created_at };
}
function readerCommentPayload(row) {
  return { id: row.id, reader_name: row.reader_name, quote: row.quote, prefix: row.prefix, suffix: row.suffix, text: row.text, resolved: Boolean(row.resolved), created_at: row.created_at };
}
const clip = (value, max) => String(value == null ? "" : value).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").slice(0, max);

// An invisible trace mark: the invitation id in zero-width characters,
// placed in every paragraph. If a reader extracts the text and it
// turns up somewhere, the author can paste it into "Trace a leak".
function traceMark(id) {
  return "\u2060" + (id & 0xffff).toString(2).padStart(16, "0").replace(/0/g, "\u200b").replace(/1/g, "\u200c") + "\u2060";
}
// Only the first `limit` chapters (h1 sections) of a manuscript; 0 = all.
// Anything before the first chapter heading is always included.
function firstChapters(html, limit) {
  if (!(limit > 0)) return { html, partial: false };
  const starts = Array.from(String(html).matchAll(/<h1[\s>]/gi), (match) => match.index);
  if (starts.length <= limit) return { html, partial: false };
  return { html: html.slice(0, starts[limit]), partial: true };
}
function fingerprintHtml(html, id) {
  const mark = traceMark(id);
  return html.replace(/(<p(?:\s[^>]*)?>)([^<]+)/g, (match, tag, text) => tag + text.replace(" ", " " + mark));
}
function shareToken() {
  return b64url(crypto.getRandomValues(new Uint8Array(18)));
}
// Personal reader invitations. Each beta reader gets their own link; only a
// SHA-256 hash of its token is stored (like a password), so a database
// leak reveals no working link. The first device to open a link claims it
// with a random secret kept in an HttpOnly cookie (also stored only as a
// hash); any other device is turned away, so a link can't be passed on.
const MAX_INVITES = 50;
const LOGIN_FAILURES = 5;
const LOGIN_LOCK_MINUTES = 15;
let invitesTableReady = false;
async function ensureInvitesTable(env) {
  if (invitesTableReady) return;
  await run(env, "CREATE TABLE IF NOT EXISTS reader_invites (id INTEGER PRIMARY KEY AUTOINCREMENT, project_id INTEGER NOT NULL, user_id INTEGER NOT NULL, name TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE, device_hash TEXT, created_at TEXT NOT NULL, expires_at TEXT, last_seen_at TEXT, opens INTEGER NOT NULL DEFAULT 0, agreed_at TEXT, chapter_limit INTEGER NOT NULL DEFAULT 0, paused INTEGER NOT NULL DEFAULT 0, blocked_attempts INTEGER NOT NULL DEFAULT 0, last_blocked_at TEXT, FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE, FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE)");
  await run(env, "CREATE INDEX IF NOT EXISTS idx_reader_invites_project ON reader_invites(project_id)");
  // Tables made before readers had to agree to keep the draft confidential.
  try { await run(env, "ALTER TABLE reader_invites ADD COLUMN agreed_at TEXT"); } catch {}
  try { await run(env, "ALTER TABLE reader_invites ADD COLUMN chapter_limit INTEGER NOT NULL DEFAULT 0"); } catch {}
  try { await run(env, "ALTER TABLE reader_invites ADD COLUMN paused INTEGER NOT NULL DEFAULT 0"); } catch {}
  try { await run(env, "ALTER TABLE reader_invites ADD COLUMN blocked_attempts INTEGER NOT NULL DEFAULT 0"); } catch {}
  try { await run(env, "ALTER TABLE reader_invites ADD COLUMN last_blocked_at TEXT"); } catch {}
  invitesTableReady = true;
}
async function sha256Hex(value) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(value)));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}
function inviteUrl(token, url) {
  return new URL("/read/" + token, url).toString();
}
function invitePayload(row, progress) {
  return {
    id: Number(row.id),
    name: row.name,
    created_at: row.created_at,
    expires_at: row.expires_at || null,
    expired: Boolean(row.expires_at && row.expires_at < new Date().toISOString()),
    claimed: Boolean(row.device_hash),
    last_seen_at: row.last_seen_at || null,
    opens: Number(row.opens || 0),
    agreed_at: row.agreed_at || null,
    chapter_limit: Number(row.chapter_limit || 0),
    paused: Boolean(row.paused),
    blocked_attempts: Number(row.blocked_attempts || 0),
    last_blocked_at: row.last_blocked_at || null,
    progress: progress ? { furthest: Number(progress.furthest), chapters: Number(progress.chapters), finished: Boolean(progress.finished) } : null,
  };
}
// Headers for everything a reader receives: never cached or indexed, never
// framed by another site, and no referrer that would leak the link.
const READER_HEADERS = {
  "Cache-Control": "no-store, max-age=0",
  "X-Robots-Tag": "noindex, nofollow, noarchive",
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
  "Content-Security-Policy": "frame-ancestors 'none'",
  "X-Content-Type-Options": "nosniff",
};
// The reader page itself: only our own scripts, no framing, no forms
// posting elsewhere, nothing that could carry the text off the page.
const READER_PAGE_CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; object-src 'none'";
const readerJson = (data, status = 200, extra = {}) => json(data, status, { ...READER_HEADERS, ...extra });
function readCookie(request, name) {
  const header = request.headers.get("Cookie") || "";
  for (const part of header.split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return rest.join("=");
  }
  return "";
}
// Checks a reader's link and device. Returns { invite, cookie } or
// { error, status }. The first device to arrive claims the invitation.
async function readerAccess(request, env, token) {
  await ensureInvitesTable(env);
  const invite = await first(env, "SELECT i.*, p.title AS project_title FROM reader_invites i JOIN projects p ON p.id = i.project_id AND p.user_id = i.user_id WHERE i.token_hash = ? LIMIT 1", await sha256Hex(token));
  if (!invite) return { status: 404, error: "This invitation has been withdrawn or never existed." };
  if (invite.expires_at && invite.expires_at < new Date().toISOString()) return { status: 410, error: "This invitation has expired. Ask the author for a new one." };
  if (invite.paused) return { status: 423, error: "The author has paused reading for now, perhaps while revising. Your place and notes are kept; try again later." };
  const cookieName = "mmr_" + invite.id;
  const secret = readCookie(request, cookieName);
  if (!invite.device_hash) {
    const fresh = b64url(crypto.getRandomValues(new Uint8Array(32)));
    const hash = await sha256Hex(fresh);
    await run(env, "UPDATE reader_invites SET device_hash = ? WHERE id = ? AND device_hash IS NULL", hash, invite.id);
    const claimed = await first(env, "SELECT device_hash FROM reader_invites WHERE id = ? LIMIT 1", invite.id);
    if (!claimed || claimed.device_hash !== hash) return { status: 403, error: "This invitation is already open on another device." };
    const secure = new URL(request.url).protocol === "https:" ? "; Secure" : "";
    return { invite, cookie: `${cookieName}=${fresh}; Path=/api/read/; HttpOnly; SameSite=Strict; Max-Age=31536000${secure}` };
  }
  if (!secret || (await sha256Hex(secret)) !== invite.device_hash) {
    // Another device tried this link: the author sees it, since it usually
    // means the link was passed on.
    await run(env, "UPDATE reader_invites SET blocked_attempts = blocked_attempts + 1, last_blocked_at = ? WHERE id = ?", new Date().toISOString(), invite.id);
    return { status: 403, error: "This invitation is already open on another device. Each invitation works on one device only, so it can't be passed on. If you've changed device, ask the author for a new link." };
  }
  return { invite, cookie: "" };
}
let notesTableReady = false;
// Words written per day for the newest 21 days of a synced writing log
// (JSON text from project notes): { "YYYY-MM-DD": words }.
function recentActivity(raw) {
  let log = {};
  try { log = typeof raw === "string" ? JSON.parse(raw) : raw || {}; } catch { return {}; }
  if (!log || typeof log !== "object" || Array.isArray(log)) return {};
  return Object.fromEntries(Object.keys(log).filter((key) => /^\d{4}-\d{2}-\d{2}$/.test(key)).sort().reverse().slice(0, 21)
    .map((key) => [key, Math.max(0, Math.round(Number(log[key] && log[key].last) - Number(log[key] && log[key].start)) || 0)]));
}

async function ensureNotesTable(env) {
  if (notesTableReady) return;
  await run(env, "CREATE TABLE IF NOT EXISTS project_notes (project_id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, data TEXT NOT NULL DEFAULT '{}', updated_at TEXT NOT NULL, FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE, FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE)");
  notesTableReady = true;
}
// Comments anchored to passages, plus a free-form notebook, per project.
function cleanNotes(input) {
  const source = input && typeof input === "object" ? input : {};
  const text = (value, max) => String(value == null ? "" : value).slice(0, max);
  const comments = (Array.isArray(source.comments) ? source.comments : []).slice(0, 500).map((item) => ({
    id: text(item && item.id, 40),
    quote: text(item && item.quote, 500),
    prefix: text(item && item.prefix, 64),
    suffix: text(item && item.suffix, 64),
    text: text(item && item.text, 2000),
    created_at: text(item && item.created_at, 40),
    resolved: Boolean(item && item.resolved),
  })).filter((item) => item.id && item.quote);
  // Maps of short keys (chapter titles, names) to bounded text.
  const textMap = (value, maxEntries, maxKey, maxValue) => {
    const out = {};
    if (!value || typeof value !== "object" || Array.isArray(value)) return out;
    for (const [key, item] of Object.entries(value).slice(0, maxEntries)) {
      const cleanKey = text(key, maxKey);
      const cleanValue = text(item, maxValue);
      if (cleanKey && cleanValue) out[cleanKey] = cleanValue;
    }
    return out;
  };
  const textList = (value, maxEntries, maxLength) => (Array.isArray(value) ? value : []).slice(0, maxEntries).map((item) => text(item, maxLength)).filter(Boolean);
  const cast = source.cast && typeof source.cast === "object" ? source.cast : {};
  return {
    comments,
    notebook: text(source.notebook, 100000),
    statuses: textMap(source.statuses, 500, 200, 20),
    synopses: textMap(source.synopses, 500, 200, 400),
    cast: { notes: textMap(cast.notes, 300, 60, 2000), hidden: textList(cast.hidden, 300, 60), added: textList(cast.added, 300, 60) },
    // Story bible: places, objects, terms and groups, with notes.
    bible: (Array.isArray(source.bible) ? source.bible : []).slice(0, 300)
      .map((item) => ({ id: text(item && item.id, 40), name: text(item && item.name, 80).trim(), kind: BIBLE_KINDS.has(item && item.kind) ? item.kind : "other", aliases: text(item && item.aliases, 200), notes: text(item && item.notes, 4000) }))
      .filter((item) => item.id && item.name),
    // Per chapter: point-of-view character and when it happens.
    chapters: Object.fromEntries(Object.entries(source.chapters && typeof source.chapters === "object" && !Array.isArray(source.chapters) ? source.chapters : {}).slice(0, 500)
      .map(([key, item]) => [text(key, 200), { pov: text(item && item.pov, 60), when: text(item && item.when, 80) }])
      .filter(([key, item]) => key && (item.pov || item.when))),
    // Pitch kit: the pieces an agent submission asks for.
    // Writing log: words at the start and end of each day, with when the day
    // was first and last recorded, so devices can be merged.
    activity: Object.fromEntries(Object.entries(source.activity && typeof source.activity === "object" && !Array.isArray(source.activity) ? source.activity : {})
      .filter(([key, item]) => /^\d{4}-\d{2}-\d{2}$/.test(key) && item && typeof item === "object")
      .sort((a, b) => (a[0] < b[0] ? 1 : -1)).slice(0, 400)
      .map(([key, item]) => [key, { start: whole(item.start, 1e8), last: whole(item.last, 1e8), first: whole(item.first, 1e13), at: whole(item.at, 1e13) }])),
    // Story structure: the chosen beat sheet, what it is measured against,
    // and the writer's note for each beat.
    structure: {
      template: STRUCTURE_TEMPLATES.has(source.structure && source.structure.template) ? source.structure.template : "",
      basis: source.structure && source.structure.basis === "target" ? "target" : "current",
      notes: Object.fromEntries(Object.entries(source.structure && source.structure.notes && typeof source.structure.notes === "object" && !Array.isArray(source.structure.notes) ? source.structure.notes : {}).slice(0, 60)
        .map(([key, value]) => [text(key, 40), text(value, 600)]).filter(([key, value]) => /^[a-z0-9-]+$/.test(key) && value)),
    },
    pitch: Object.fromEntries(Object.entries({ logline: 600, query: 8000, synopsis: 20000, comps: 2000, bio: 3000 }).map(([key, max]) => [key, text(source.pitch && typeof source.pitch === "object" ? source.pitch[key] : "", max)])),
    // Passages cut from the manuscript, newest first.
    cuts: (Array.isArray(source.cuts) ? source.cuts : []).slice(0, 200).map((item) => ({
      id: text(item && item.id, 40),
      text: text(item && item.text, 20000),
      chapter: text(item && item.chapter, 200),
      created_at: text(item && item.created_at, 40),
    })).filter((item) => item.id && item.text),
  };
}

function snapshotPayload(row, includeContent = false) {
  const payload = { id: row.id, label: row.label, word_count: Number(row.word_count || 0), created_at: row.created_at };
  if (includeContent) payload.content = row.content || "";
  return payload;
}

function badMethod(message = "Method not allowed.") {
  return json({ error: message }, 405, { Allow: "GET, POST, PUT, PATCH, DELETE" });
}

async function handleApi(request, env) {
  if (!requireSameOrigin(request)) return json({ error: "Cross-origin request blocked." }, 403);
  const url = new URL(request.url);
  const path = url.pathname;

  if (path === "/api/auth-status" && request.method === "GET") {
    const user = await currentUser(request, env);
    return json(user
      ? { authenticated: true, user: { id: user.id, email: user.email } }
      : { authenticated: false }, user ? 200 : 401);
  }

  if (path === "/api/health" && request.method === "GET") {
    if (!env.DB) return json({ status: "error", database: "missing" }, 503);
    try {
      const rows = await all(env, "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('users','projects') ORDER BY name");
      const names = new Set(rows.map((row) => row.name));
      if (!names.has("users") || !names.has("projects")) {
        return json({ status: "error", database: "connected", schema: "missing" }, 503);
      }
      return json({ status: "ok", database: "connected", schema: "ready" });
    } catch (error) {
      console.error("Database health check failed:", error);
      return json({ status: "error", database: "unavailable" }, 503);
    }
  }

  if (path === "/logout" && request.method === "POST") {
    return json({ status: "logged_out" }, 200, { "Set-Cookie": cookieHeader("", 0) });
  }

  if (path === "/api/account" && request.method === "GET") {
    const user = await requireUser(request, env);
    if (!user) return json({ error: "Authentication required." }, 401);
    // A remembered sign-in is renewed while it is in use, so someone who
    // writes every week is never signed out.
    if (user.session && user.session.remember && user.session.exp - Date.now() < (SESSION_DAYS - 1) * 86400000) {
      const token = await createSession(user.id, env.SESSION_SECRET, true);
      return json({ email: user.email, remember: true }, 200, { "Set-Cookie": cookieHeader(token, SESSION_DAYS * 86400) });
    }
    return json({ email: user.email, remember: Boolean(user.session && user.session.remember) });
  }

  // Sign out every other browser and device; this one gets a fresh session.
  if (path === "/api/account/sign-out-others" && request.method === "POST") {
    if (!requireSameOrigin(request)) return json({ error: "Cross-origin request blocked." }, 403);
    const user = await currentUser(request, env);
    if (!user) return json({ error: "Authentication required." }, 401);
    await run(env, "UPDATE users SET sessions_after = ? WHERE id = ?", Date.now(), user.id);
    const remember = Boolean(user.session && user.session.remember);
    const token = await createSession(user.id, env.SESSION_SECRET, remember);
    return json({ status: "signed_out_elsewhere", token }, 200, { "Set-Cookie": cookieHeader(token, remember ? SESSION_DAYS * 86400 : undefined) });
  }

  if (path === "/auth" && request.method === "POST") {
    const body = await request.json().catch(() => ({}));
    const email = String(body.email || "").trim().toLowerCase();
    const password = String(body.password || "");
    const action = body.action || "login";
    const remember = body.remember !== false;
    const sessionCookie = (token) => cookieHeader(token, remember ? SESSION_DAYS * 86400 : undefined);
    if (!email || !password) return json({ error: "Email and password are required." }, 400);
    if (password.length < 8) return json({ error: "Your password must be at least 8 characters." }, 400);
    if (!/^\S+@\S+\.\S+$/.test(email)) return json({ error: "Please enter a valid email address." }, 400);
    if (!env.DB) return json({ error: "Database is not connected to this Worker. Check the D1 binding named DB, then redeploy." }, 503);

    try {
      const existing = await first(env, "SELECT id, email, password_hash FROM users WHERE email = ? LIMIT 1", email);
      if (action === "register") {
        if (existing) return json({ error: "An account with that email already exists. Please sign in." }, 409);
        const passwordHash = await hashPassword(password);
        const createdAt = new Date().toISOString();
        const insert = await run(env, "INSERT INTO users (email, password_hash, created_at) VALUES (?, ?, ?)", email, passwordHash, createdAt);
        const userId = Number(insert?.meta?.last_row_id || 0);
        if (!userId) throw new Error("User insert returned no row id.");
        try {
          const slug = await uniqueSlug(env, userId, "Untitled manuscript");
          await run(
            env,
            "INSERT INTO projects (user_id, title, slug, source_filename, content, analysis_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            userId, "Untitled manuscript", slug, "", "", "{}", createdAt, createdAt,
          );
        } catch (projectError) {
          await run(env, "DELETE FROM users WHERE id = ?", userId).catch(() => {});
          throw projectError;
        }
        const token = await createSession(userId, env.SESSION_SECRET, remember);
        return json({ status: "success", message: "Account created successfully.", token }, 200, {
          "Set-Cookie": sessionCookie(token),
        });
      }
      if (action === "login") {
        // Five wrong passwords for an email lock it for 15 minutes, whether
        // or not the account exists, so guessing is slow and reveals nothing.
        await run(env, "CREATE TABLE IF NOT EXISTS login_attempts (email_hash TEXT PRIMARY KEY, failures INTEGER NOT NULL DEFAULT 0, locked_until INTEGER NOT NULL DEFAULT 0)");
        const emailHash = await sha256Hex("login:" + email);
        const attempts = await first(env, "SELECT failures, locked_until FROM login_attempts WHERE email_hash = ? LIMIT 1", emailHash);
        const now = Date.now();
        if (attempts && Number(attempts.locked_until) > now) {
          const minutes = Math.ceil((Number(attempts.locked_until) - now) / 60000);
          return json({ error: "Too many sign-in attempts. Try again in " + minutes + (minutes === 1 ? " minute." : " minutes.") }, 429, { "Retry-After": String(minutes * 60) });
        }
        if (!existing || !(await verifyPassword(password, existing.password_hash))) {
          const failures = Number(attempts && Number(attempts.locked_until) ? 0 : attempts ? attempts.failures : 0) + 1;
          const locked = failures >= LOGIN_FAILURES ? now + LOGIN_LOCK_MINUTES * 60000 : 0;
          await run(env, "INSERT INTO login_attempts (email_hash, failures, locked_until) VALUES (?, ?, ?) ON CONFLICT(email_hash) DO UPDATE SET failures = excluded.failures, locked_until = excluded.locked_until", emailHash, locked ? 0 : failures, locked);
          if (locked) return json({ error: "Too many sign-in attempts. Try again in " + LOGIN_LOCK_MINUTES + " minutes." }, 429, { "Retry-After": String(LOGIN_LOCK_MINUTES * 60) });
          return json({ error: "Invalid email or password." }, 401);
        }
        if (attempts) await run(env, "DELETE FROM login_attempts WHERE email_hash = ?", emailHash);
        const token = await createSession(existing.id, env.SESSION_SECRET, remember);
        return json({ status: "success", message: "Logged in successfully.", token }, 200, {
          "Set-Cookie": sessionCookie(token),
        });
      }
      return json({ error: "Unknown authentication action." }, 400);
    } catch (error) {
      console.error("Authentication request failed:", error);
      return json({
        error: "Registration/login could not be completed. The Cloudflare database may not be ready.",
        details: "Check that the D1 database is bound as DB and that migration 0001_initial.sql has been applied remotely.",
      }, 503);
    }
  }
  // A reader leaves feedback on a paragraph of the manuscript.
  const readCommentMatch = path.match(/^\/api\/read\/([A-Za-z0-9_-]{16,64})\/comments$/);
  if (readCommentMatch) {
    if (request.method !== "POST") return badMethod();
    const access = await readerAccess(request, env, readCommentMatch[1]);
    if (access.error) return readerJson({ error: access.error }, access.status);
    if (!access.invite.agreed_at) return readerJson({ error: "Agree to keep the draft confidential first." }, 403);
    const share = access.invite;
    await ensureReaderCommentsTable(env);
    const body = await request.json().catch(() => ({}));
    const comment = { name: clip(share.name, 60), quote: clip(body.quote, 500).trim(), prefix: clip(body.prefix, 64), suffix: clip(body.suffix, 64), text: clip(body.text, 2000).trim() };
    const reaction = READER_REACTIONS.has(body.reaction) ? body.reaction : "";
    if (!comment.text && !reaction) return readerJson({ error: "Write a comment or pick a reaction first." }, 400);
    const now = new Date().toISOString();
    if (reaction) {
      if (!comment.quote) return readerJson({ error: "Choose the paragraph you're reacting to." }, 400);
      await ensureReaderReactionsTable(env);
      const reacted = await first(env, "SELECT COUNT(*) AS n FROM reader_reactions WHERE project_id = ?", share.project_id);
      if (Number(reacted && reacted.n) >= MAX_READER_REACTIONS) return readerJson({ error: "This manuscript has received as many reactions as it can hold. Thank you!" }, 429);
    }
    if (comment.text) {
      const count = await first(env, "SELECT COUNT(*) AS n FROM reader_comments WHERE project_id = ?", share.project_id);
      if (Number(count && count.n) >= MAX_READER_COMMENTS) return readerJson({ error: "This manuscript has received as many comments as it can hold. Thank you!" }, 429);
      await run(env, "INSERT INTO reader_comments (project_id, user_id, reader_name, quote, prefix, suffix, text, resolved, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)", share.project_id, share.user_id, comment.name, comment.quote, comment.prefix, comment.suffix, comment.text, now);
    }
    if (reaction) await run(env, "INSERT INTO reader_reactions (project_id, user_id, reaction, quote, prefix, suffix, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)", share.project_id, share.user_id, reaction, comment.quote, comment.prefix, comment.suffix, now);
    return readerJson({ status: "sent" }, 201, access.cookie ? { "Set-Cookie": access.cookie } : {});
  }

  // How far a reader has got, so the author can see where readers stop.
  // Only ever moves forward.
  const readProgressMatch = path.match(/^\/api\/read\/([A-Za-z0-9_-]{16,64})\/progress$/);
  if (readProgressMatch) {
    if (request.method !== "POST") return badMethod();
    const access = await readerAccess(request, env, readProgressMatch[1]);
    if (access.error) return readerJson({ error: access.error }, access.status);
    if (!access.invite.agreed_at) return readerJson({ error: "Agree to keep the draft confidential first." }, 403);
    const share = access.invite;
    const body = await request.json().catch(() => ({}));
    const key = "invite-" + share.id;
    const chapters = Math.max(0, Math.min(2000, Math.floor(Number(body.chapters) || 0)));
    const furthest = Math.max(0, Math.min(chapters, Math.floor(Number(body.chapter) || 0)));
    await ensureReaderProgressTable(env);
    await run(env, "INSERT INTO reader_progress (project_id, user_id, reader_key, furthest, chapters, finished, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(project_id, reader_key) DO UPDATE SET furthest = MAX(furthest, excluded.furthest), finished = MAX(finished, excluded.finished), chapters = excluded.chapters, updated_at = excluded.updated_at", share.project_id, share.user_id, key, furthest, chapters, body.finished ? 1 : 0, new Date().toISOString());
    return readerJson({ status: "saved" });
  }

  // The manuscript for an invited reader on their own device, rebuilt as
  // safe HTML, with the reader's name for the page's watermark.
  // The reader agrees to keep the draft confidential before any text is sent.
  const readAgreeMatch = path.match(/^\/api\/read\/([A-Za-z0-9_-]{16,64})\/agree$/);
  if (readAgreeMatch) {
    if (request.method !== "POST") return badMethod();
    const access = await readerAccess(request, env, readAgreeMatch[1]);
    if (access.error) return readerJson({ error: access.error }, access.status);
    await run(env, "UPDATE reader_invites SET agreed_at = ? WHERE id = ? AND agreed_at IS NULL", new Date().toISOString(), access.invite.id);
    return readerJson({ status: "agreed" }, 200, access.cookie ? { "Set-Cookie": access.cookie } : {});
  }
  const readMatch = path.match(/^\/api\/read\/([A-Za-z0-9_-]{16,64})$/);
  if (readMatch && request.method === "GET") {
    const access = await readerAccess(request, env, readMatch[1]);
    if (access.error) return readerJson({ error: access.error }, access.status);
    const invite = access.invite;
    const row = await first(env, "SELECT title, content, updated_at FROM projects WHERE id = ? AND user_id = ? LIMIT 1", invite.project_id, invite.user_id);
    const shared = firstChapters((row && row.content) || "", Number(invite.chapter_limit || 0));
    const content = shared.html;
    if (!invite.agreed_at) {
      return readerJson({ agreement_needed: true, title: (row && row.title) || "Untitled manuscript", words: countWords(htmlToText(content)), reader: { name: invite.name }, expires_at: invite.expires_at || null }, 200, access.cookie ? { "Set-Cookie": access.cookie } : {});
    }
    await run(env, "UPDATE reader_invites SET last_seen_at = ?, opens = opens + 1 WHERE id = ?", new Date().toISOString(), invite.id);
    return readerJson({
      title: (row && row.title) || "Untitled manuscript",
      html: fingerprintHtml(buildReaderHtml(content), invite.id),
      words: countWords(htmlToText(content)),
      updated_at: row && row.updated_at,
      reader: { name: invite.name, code: String(invite.id).padStart(4, "0") + "-" + (await sha256Hex(invite.token_hash)).slice(0, 6) },
      expires_at: invite.expires_at || null,
      partial: shared.partial,
    }, 200, access.cookie ? { "Set-Cookie": access.cookie } : {});
  }

  const user = await requireUser(request, env);
  if (!user) return json({ error: "Authentication required." }, 401);

  const readerMatch = path.match(/^\/api\/projects\/(\d+)\/reader-comments(?:\/(\d+))?$/);
  if (readerMatch) {
    const projectId = Number(readerMatch[1]);
    const project = await first(env, "SELECT id FROM projects WHERE id = ? AND user_id = ? LIMIT 1", projectId, user.id);
    if (!project) return json({ error: "Project not found." }, 404);
    await ensureReaderCommentsTable(env);
    const commentId = readerMatch[2] ? Number(readerMatch[2]) : null;
    if (!commentId && request.method === "GET") {
      const rows = await all(env, "SELECT * FROM reader_comments WHERE project_id = ? AND user_id = ? ORDER BY created_at", projectId, user.id);
      await ensureReaderReactionsTable(env);
      const reactions = await all(env, "SELECT * FROM reader_reactions WHERE project_id = ? AND user_id = ? ORDER BY created_at", projectId, user.id);
      await ensureReaderProgressTable(env);
      const progress = await all(env, "SELECT furthest, chapters, finished FROM reader_progress WHERE project_id = ? AND user_id = ? ORDER BY updated_at", projectId, user.id);
      return json({ comments: rows.map(readerCommentPayload), reactions: reactions.map(readerReactionPayload), progress: progress.map((row) => ({ furthest: Number(row.furthest), chapters: Number(row.chapters), finished: Boolean(row.finished) })) });
    }
    if (commentId && request.method === "PATCH") {
      const body = await request.json().catch(() => ({}));
      await run(env, "UPDATE reader_comments SET resolved = ? WHERE id = ? AND project_id = ? AND user_id = ?", body.resolved ? 1 : 0, commentId, projectId, user.id);
      return json({ status: "updated" });
    }
    if (commentId && request.method === "DELETE") {
      await run(env, "DELETE FROM reader_comments WHERE id = ? AND project_id = ? AND user_id = ?", commentId, projectId, user.id);
      return json({ status: "deleted" });
    }
    return badMethod();
  }

  // The author clears readers' reactions, e.g. after revising.
  const reactionsMatch = path.match(/^\/api\/projects\/(\d+)\/reader-reactions$/);
  if (reactionsMatch) {
    if (request.method !== "DELETE") return badMethod();
    const projectId = Number(reactionsMatch[1]);
    const project = await first(env, "SELECT id FROM projects WHERE id = ? AND user_id = ? LIMIT 1", projectId, user.id);
    if (!project) return json({ error: "Project not found." }, 404);
    await ensureReaderReactionsTable(env);
    await run(env, "DELETE FROM reader_reactions WHERE project_id = ? AND user_id = ?", projectId, user.id);
    await ensureReaderProgressTable(env);
    await run(env, "DELETE FROM reader_progress WHERE project_id = ? AND user_id = ?", projectId, user.id);
    return json({ status: "cleared" });
  }

  // The old open share link is gone: anyone holding it could pass it on.
  if (/^\/api\/projects\/\d+\/share$/.test(path)) {
    return json({ error: "Open share links have been replaced by personal reader invitations (Projects → Beta readers)." }, 410);
  }

  // Personal reader invitations for a project.
  // The author's preview of the reader page: the same page and protections,
  // marked "Preview", with nothing recorded.
  const previewMatch = path.match(/^\/api\/projects\/(\d+)\/reader-preview$/);
  if (previewMatch && request.method === "GET") {
    const row = await first(env, "SELECT title, content, updated_at FROM projects WHERE id = ? AND user_id = ? LIMIT 1", Number(previewMatch[1]), user.id);
    if (!row) return json({ error: "Project not found." }, 404);
    const content = row.content || "";
    return readerJson({ title: row.title || "Untitled manuscript", html: buildReaderHtml(content), words: countWords(htmlToText(content)), updated_at: row.updated_at, reader: { name: "Preview", code: "0000-preview" }, expires_at: null, partial: false, preview: true });
  }
  const readersMatch = path.match(/^\/api\/projects\/(\d+)\/readers(?:\/(\d+)(\/link)?)?$/);
  if (readersMatch) {
    const projectId = Number(readersMatch[1]);
    const project = await first(env, "SELECT id FROM projects WHERE id = ? AND user_id = ? LIMIT 1", projectId, user.id);
    if (!project) return json({ error: "Project not found." }, 404);
    await ensureInvitesTable(env);
    await ensureReaderProgressTable(env);
    const inviteId = readersMatch[2] ? Number(readersMatch[2]) : null;
    if (!inviteId && request.method === "GET") {
      const rows = await all(env, "SELECT * FROM reader_invites WHERE project_id = ? AND user_id = ? ORDER BY created_at, id", projectId, user.id);
      const progress = new Map((await all(env, "SELECT reader_key, furthest, chapters, finished FROM reader_progress WHERE project_id = ? AND user_id = ?", projectId, user.id)).map((row) => [row.reader_key, row]));
      return json({ readers: rows.map((row) => invitePayload(row, progress.get("invite-" + row.id))) });
    }
    if (!inviteId && request.method === "POST") {
      const body = await request.json().catch(() => ({}));
      const name = clip(body.name, 60).trim();
      if (!name) return json({ error: "Give the reader a name, so you know whose feedback is whose." }, 400);
      const count = await first(env, "SELECT COUNT(*) AS n FROM reader_invites WHERE project_id = ? AND user_id = ?", projectId, user.id);
      if (Number(count && count.n) >= MAX_INVITES) return json({ error: "A project can have up to " + MAX_INVITES + " readers. Remove one first." }, 400);
      const days = Math.floor(Number(body.days) || 0);
      const expires = days > 0 ? new Date(Date.now() + Math.min(days, 365) * 86400000).toISOString() : null;
      const token = shareToken();
      const now = new Date().toISOString();
      const chapterLimit = Math.max(0, Math.min(999, Math.floor(Number(body.chapters) || 0)));
      await run(env, "INSERT INTO reader_invites (project_id, user_id, name, token_hash, created_at, expires_at, chapter_limit) VALUES (?, ?, ?, ?, ?, ?, ?)", projectId, user.id, name, await sha256Hex(token), now, expires, chapterLimit);
      const row = await first(env, "SELECT * FROM reader_invites WHERE token_hash = ? LIMIT 1", await sha256Hex(token));
      return json({ reader: invitePayload(row), url: inviteUrl(token, request.url) }, 201);
    }
    // Pause or resume reading: one reader, or (no reader id) everyone.
    if (request.method === "PATCH" && !readersMatch[3]) {
      const body = await request.json().catch(() => ({}));
      if (typeof body.paused !== "boolean") return json({ error: "Say whether reading is paused." }, 400);
      const result = inviteId
        ? await run(env, "UPDATE reader_invites SET paused = ? WHERE id = ? AND project_id = ? AND user_id = ?", body.paused ? 1 : 0, inviteId, projectId, user.id)
        : await run(env, "UPDATE reader_invites SET paused = ? WHERE project_id = ? AND user_id = ?", body.paused ? 1 : 0, projectId, user.id);
      if (inviteId && !(result && result.meta && result.meta.changes)) return json({ error: "Reader not found." }, 404);
      return json({ status: body.paused ? "paused" : "resumed" });
    }
    const invite = inviteId ? await first(env, "SELECT * FROM reader_invites WHERE id = ? AND project_id = ? AND user_id = ? LIMIT 1", inviteId, projectId, user.id) : null;
    if (inviteId && !invite) return json({ error: "Reader not found." }, 404);
    // A new link for the same reader: the old link stops working and the
    // next device to open the new one claims it.
    if (invite && readersMatch[3] && request.method === "POST") {
      const token = shareToken();
      await run(env, "UPDATE reader_invites SET token_hash = ?, device_hash = NULL, blocked_attempts = 0, last_blocked_at = NULL WHERE id = ?", await sha256Hex(token), invite.id);
      const row = await first(env, "SELECT * FROM reader_invites WHERE id = ? LIMIT 1", invite.id);
      return json({ reader: invitePayload(row), url: inviteUrl(token, request.url) });
    }
    if (invite && !readersMatch[3] && request.method === "DELETE") {
      await run(env, "DELETE FROM reader_invites WHERE id = ?", invite.id);
      await run(env, "DELETE FROM reader_progress WHERE project_id = ? AND reader_key = ?", projectId, "invite-" + invite.id);
      return json({ status: "removed" });
    }
    return badMethod();
  }

  // Search the text of every manuscript: for series writers checking what
  // they said in an earlier book.
  if (path === "/api/search") {
    if (request.method !== "GET") return badMethod();
    const query = String(url.searchParams.get("q") || "").replace(/\s+/g, " ").trim().slice(0, 100);
    if (query.length < 2) return json({ query, results: [] });
    // Narrow with SQL on the longest plain word, then match the real text.
    const words = query.match(/[A-Za-z0-9]+/g) || [];
    const probe = words.sort((a, b) => b.length - a.length)[0] || "";
    const rows = probe
      ? await all(env, "SELECT id, title, slug, content FROM projects WHERE user_id = ? AND content LIKE ? ESCAPE '\\' ORDER BY updated_at DESC LIMIT 60", user.id, "%" + probe.replace(/[\\%_]/g, "\\$&") + "%")
      : await all(env, "SELECT id, title, slug, content FROM projects WHERE user_id = ? ORDER BY updated_at DESC LIMIT 60", user.id);
    return json({ query, results: searchManuscripts(rows, query) });
  }

  if (path === "/api/projects" && request.method === "GET") {
    const rows = await all(
      env,
      // Word counts are estimated inside the database (spaces plus block
      // starts) so listing never has to load every manuscript into the Worker.
      "SELECT id, title, slug, source_filename, created_at, updated_at, " +
        "(length(content) - length(replace(content, ' ', ''))) + (length(content) - length(replace(content, '<p', ''))) / 2 + " +
        "(length(content) - length(replace(content, '<h', ''))) / 2 + (length(content) - length(replace(content, '<li', ''))) / 3 AS approx_words " +
        "FROM projects WHERE user_id = ? ORDER BY updated_at DESC, id DESC",
      user.id,
    );
    // Which projects are shared, and how much reader feedback is still open.
    await ensureSharesTable(env);
    await ensureReaderCommentsTable(env);
    await ensureInvitesTable(env);
    const shared = new Set((await all(env, "SELECT project_id FROM reader_invites WHERE user_id = ?", user.id)).map((row) => Number(row.project_id)));
    const feedback = new Map((await all(env, "SELECT project_id, COUNT(*) AS n FROM reader_comments WHERE user_id = ? AND resolved = 0 GROUP BY project_id", user.id)).map((row) => [Number(row.project_id), Number(row.n)]));
    await ensureReaderProgressTable(env);
    const readers = new Map((await all(env, "SELECT project_id, COUNT(*) AS n, SUM(finished) AS done FROM reader_progress WHERE user_id = ? GROUP BY project_id", user.id)).map((row) => [Number(row.project_id), { readers: Number(row.n), finished: Number(row.done || 0) }]));
    // The synced writing log, so cards show recent days from any device.
    await ensureNotesTable(env);
    const activity = new Map((await all(env, "SELECT project_id, json_extract(data, '$.activity') AS activity FROM project_notes WHERE user_id = ?", user.id).catch(() => []))
      .map((row) => [Number(row.project_id), recentActivity(row.activity)]));
    return json({
      projects: rows.map((row) => ({
        id: Number(row.id),
        title: row.title,
        slug: row.slug,
        source_filename: row.source_filename || "",
        created_at: row.created_at,
        updated_at: row.updated_at,
        url: projectUrl(row.slug),
        word_count: Number(row.approx_words || 0),
        shared: shared.has(Number(row.id)),
        reader_feedback: feedback.get(Number(row.id)) || 0,
        readers: (readers.get(Number(row.id)) || {}).readers || 0,
        readers_finished: (readers.get(Number(row.id)) || {}).finished || 0,
        recent_activity: activity.get(Number(row.id)) || {},
      })),
    });
  }

  if (path === "/api/projects" && request.method === "POST") {
    const body = await request.json().catch(() => ({}));
    const title = String(body.title || "Untitled manuscript").trim().slice(0, 160) || "Untitled manuscript";
    const slug = await uniqueSlug(env, user.id, title);
    const now = new Date().toISOString();
    await run(
      env,
      "INSERT INTO projects (user_id, title, slug, source_filename, content, analysis_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      user.id, title, slug, "", "", "{}", now, now,
    );
    const project = await first(env, "SELECT id, title, slug, source_filename, content, analysis_json, created_at, updated_at FROM projects WHERE user_id = ? AND slug = ? LIMIT 1", user.id, slug);
    return json({ project: projectPayload(project, true) }, 201);
  }

  const projectMatch = path.match(/^\/api\/projects\/(\d+)(?:\/(analyze))?$/);
  if (projectMatch && request.method === "GET" && !projectMatch[2]) {
    const projectId = Number(projectMatch[1]);
    const project = await first(env, "SELECT id, title, slug, source_filename, content, analysis_json, created_at, updated_at FROM projects WHERE id = ? AND user_id = ? LIMIT 1", projectId, user.id);
    if (!project) return json({ error: "Project not found." }, 404);
    return json({ project: projectPayload(project, true) });
  }

  if (projectMatch && request.method === "POST" && !projectMatch[2]) {
    const projectId = Number(projectMatch[1]);
    const project = await first(env, "SELECT id, title, slug, source_filename, content, analysis_json, updated_at FROM projects WHERE id = ? AND user_id = ? LIMIT 1", projectId, user.id);
    if (!project) return json({ error: "Project not found." }, 404);
    const body = await request.json().catch(() => ({}));
    // Saved elsewhere (another tab or device) since this copy was loaded:
    // refuse, so the writer chooses which version to keep.
    if (typeof body.base_updated_at === "string" && body.base_updated_at && !body.force) {
      const base = Date.parse(body.base_updated_at), current = Date.parse(project.updated_at || "");
      if (Number.isFinite(base) && Number.isFinite(current) && current > base) {
        return json({ error: "This project was changed somewhere else.", conflict: true, updated_at: project.updated_at }, 409);
      }
    }
    const title = String(body.title || project.title).trim().slice(0, 160) || "Untitled manuscript";
    const content = sanitizeHtml(body.content !== undefined ? body.content : project.content || "");
    if (contentTooLarge(content)) return json({ error: "This manuscript is too large for the free hosted database. Keep each project below about 1.5 MB." }, 413);
    let slug = project.slug;
    if (title !== project.title) slug = await uniqueSlug(env, user.id, title, projectId);
    const analysis = body.analysis && typeof body.analysis === "object" ? JSON.stringify(body.analysis) : (project.analysis_json || "{}");
    const now = new Date().toISOString();
    await run(env, "UPDATE projects SET title = ?, slug = ?, content = ?, analysis_json = ?, updated_at = ? WHERE id = ? AND user_id = ?", title, slug, content, analysis, now, projectId, user.id);
    return json({ status: "success", updated_at: now, slug, url: projectUrl(slug) });
  }

  if (projectMatch && request.method === "POST" && projectMatch[2] === "analyze") {
    const projectId = Number(projectMatch[1]);
    const project = await first(env, "SELECT id FROM projects WHERE id = ? AND user_id = ? LIMIT 1", projectId, user.id);
    if (!project) return json({ error: "Project not found." }, 404);
    const body = await request.json().catch(() => ({}));
    const analysis = body.analysis && typeof body.analysis === "object" ? body.analysis : {};
    const now = new Date().toISOString();
    await run(env, "UPDATE projects SET analysis_json = ?, updated_at = ? WHERE id = ? AND user_id = ?", JSON.stringify(analysis), now, projectId, user.id);
    return json({ status: "success" });
  }

  const notesMatch = path.match(/^\/api\/projects\/(\d+)\/notes$/);
  if (notesMatch) {
    const projectId = Number(notesMatch[1]);
    const project = await first(env, "SELECT id FROM projects WHERE id = ? AND user_id = ? LIMIT 1", projectId, user.id);
    if (!project) return json({ error: "Project not found." }, 404);
    await ensureNotesTable(env);
    if (request.method === "GET") {
      const row = await first(env, "SELECT data, updated_at FROM project_notes WHERE project_id = ? AND user_id = ? LIMIT 1", projectId, user.id);
      let data = {};
      try { data = JSON.parse((row && row.data) || "{}"); } catch {}
      return json({ notes: cleanNotes(data), updated_at: row ? row.updated_at : null });
    }
    if (request.method === "POST" || request.method === "PUT") {
      const body = await request.json().catch(() => ({}));
      const notes = cleanNotes(body.notes);
      const now = new Date().toISOString();
      await run(env, "INSERT INTO project_notes (project_id, user_id, data, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(project_id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at", projectId, user.id, JSON.stringify(notes), now);
      return json({ status: "saved", updated_at: now, notes });
    }
    return badMethod();
  }

  const snapshotMatch = path.match(/^\/api\/projects\/(\d+)\/snapshots(?:\/(\d+))?$/);
  if (snapshotMatch) {
    const projectId = Number(snapshotMatch[1]);
    const snapshotId = snapshotMatch[2] ? Number(snapshotMatch[2]) : null;
    const project = await first(env, "SELECT id FROM projects WHERE id = ? AND user_id = ? LIMIT 1", projectId, user.id);
    if (!project) return json({ error: "Project not found." }, 404);
    await ensureSnapshotTable(env);
    if (!snapshotId && request.method === "GET") {
      const rows = await all(env, "SELECT id, label, word_count, created_at FROM snapshots WHERE project_id = ? AND user_id = ? ORDER BY created_at DESC, id DESC", projectId, user.id);
      return json({ snapshots: rows.map((row) => snapshotPayload(row)) });
    }
    if (!snapshotId && request.method === "POST") {
      const body = await request.json().catch(() => ({}));
      const content = sanitizeHtml(String(body.content || ""));
      if (contentTooLarge(content)) return json({ error: "This snapshot is too large to keep on the server." }, 413);
      const label = String(body.label || "Snapshot").trim().slice(0, 120) || "Snapshot";
      const now = new Date().toISOString();
      const result = await run(env, "INSERT INTO snapshots (project_id, user_id, label, content, word_count, created_at) VALUES (?, ?, ?, ?, ?, ?)", projectId, user.id, label, content, countWords(htmlToText(content)), now);
      const id = result && result.meta ? result.meta.last_row_id : null;
      const extra = await all(env, "SELECT id FROM snapshots WHERE project_id = ? AND user_id = ? ORDER BY created_at DESC, id DESC LIMIT -1 OFFSET ?", projectId, user.id, MAX_SNAPSHOTS_PER_PROJECT);
      for (const row of extra) await run(env, "DELETE FROM snapshots WHERE id = ?", row.id);
      const row = await first(env, "SELECT id, label, word_count, created_at FROM snapshots WHERE id = ? AND user_id = ? LIMIT 1", id, user.id);
      return json({ snapshot: snapshotPayload(row) }, 201);
    }
    if (snapshotId && request.method === "GET") {
      const row = await first(env, "SELECT id, label, content, word_count, created_at FROM snapshots WHERE id = ? AND project_id = ? AND user_id = ? LIMIT 1", snapshotId, projectId, user.id);
      if (!row) return json({ error: "Snapshot not found." }, 404);
      return json({ snapshot: snapshotPayload(row, true) });
    }
    if (snapshotId && request.method === "DELETE") {
      const row = await first(env, "SELECT id FROM snapshots WHERE id = ? AND project_id = ? AND user_id = ? LIMIT 1", snapshotId, projectId, user.id);
      if (!row) return json({ error: "Snapshot not found." }, 404);
      await run(env, "DELETE FROM snapshots WHERE id = ?", snapshotId);
      return json({ status: "deleted" });
    }
    return badMethod();
  }

  const duplicateMatch = path.match(/^\/api\/projects\/(\d+)\/duplicate$/);
  if (duplicateMatch && request.method === "POST") {
    const source = await first(env, "SELECT id, title, source_filename, content, analysis_json FROM projects WHERE id = ? AND user_id = ? LIMIT 1", Number(duplicateMatch[1]), user.id);
    if (!source) return json({ error: "Project not found." }, 404);
    const title = (String(source.title || "Untitled manuscript").slice(0, 153) + " (copy)").trim();
    const slug = await uniqueSlug(env, user.id, title);
    const now = new Date().toISOString();
    await run(env, "INSERT INTO projects (user_id, title, slug, source_filename, content, analysis_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", user.id, title, slug, source.source_filename || "", source.content || "", source.analysis_json || "{}", now, now);
    const project = await first(env, "SELECT id, title, slug, source_filename, content, analysis_json, created_at, updated_at FROM projects WHERE user_id = ? AND slug = ? LIMIT 1", user.id, slug);
    return json({ project: projectPayload(project, true) }, 201);
  }

  if (path === "/api/projects/import" && request.method === "POST") {
    const body = await request.json().catch(() => ({}));
    const filename = String(body.filename || "").trim().slice(0, 255);
    const title = String(body.title || "Imported manuscript").trim().slice(0, 160) || "Imported manuscript";
    const content = sanitizeHtml(body.content || "");
    if (!filename || !content) return json({ error: "The manuscript file was empty." }, 400);
    if (!/\.(txt|md|markdown|docx|pdf)$/i.test(filename)) return json({ error: "Unsupported file type. Please use .docx, .pdf, .txt or .md." }, 400);
    if (contentTooLarge(content)) return json({ error: "This manuscript is too large for the free hosted database. Keep each project below about 1.5 MB." }, 413);
    const slug = await uniqueSlug(env, user.id, title);
    const now = new Date().toISOString();
    await run(env, "INSERT INTO projects (user_id, title, slug, source_filename, content, analysis_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", user.id, title, slug, filename, content, "{}", now, now);
    const project = await first(env, "SELECT id, title, slug, source_filename, content, analysis_json, created_at, updated_at FROM projects WHERE user_id = ? AND slug = ? LIMIT 1", user.id, slug);
    return json({ project: projectPayload(project, true) }, 201);
  }

  if (projectMatch && request.method === "DELETE" && !projectMatch[2]) {
    const projectId = Number(projectMatch[1]);
    const projectCount = await first(env, "SELECT COUNT(*) AS count FROM projects WHERE user_id = ?", user.id);
    if (Number(projectCount?.count || 0) <= 1) return json({ error: "Keep at least one project in your writing room." }, 400);
    const project = await first(env, "SELECT id FROM projects WHERE id = ? AND user_id = ? LIMIT 1", projectId, user.id);
    if (!project) return json({ error: "Project not found." }, 404);
    await run(env, "DELETE FROM snapshots WHERE project_id = ? AND user_id = ?", projectId, user.id).catch(() => {});
    await run(env, "DELETE FROM project_notes WHERE project_id = ? AND user_id = ?", projectId, user.id).catch(() => {});
    await run(env, "DELETE FROM shares WHERE project_id = ? AND user_id = ?", projectId, user.id).catch(() => {});
    await run(env, "DELETE FROM reader_invites WHERE project_id = ? AND user_id = ?", projectId, user.id).catch(() => {});
    await run(env, "DELETE FROM reader_comments WHERE project_id = ? AND user_id = ?", projectId, user.id).catch(() => {});
    await run(env, "DELETE FROM reader_reactions WHERE project_id = ? AND user_id = ?", projectId, user.id).catch(() => {});
    await run(env, "DELETE FROM reader_progress WHERE project_id = ? AND user_id = ?", projectId, user.id).catch(() => {});
    await run(env, "DELETE FROM projects WHERE id = ? AND user_id = ?", projectId, user.id);
    return json({ status: "success" });
  }

  const slugMatch = path.match(/^\/api\/projects\/by-slug\/([a-z0-9-]{1,150})$/);
  if (slugMatch && request.method === "GET") {
    const project = await first(env, "SELECT id, title, slug, source_filename, content, analysis_json, created_at, updated_at FROM projects WHERE slug = ? AND user_id = ? LIMIT 1", slugMatch[1], user.id);
    if (!project) return json({ error: "Project not found." }, 404);
    return json({ project: projectPayload(project, true) });
  }

  const exportMatch = path.match(/^\/api\/projects\/(\d+)\/export\/([a-z0-9]+)$/);
  if (exportMatch && request.method === "GET") {
    const format = exportMatch[2];
    if (!["txt", "docx", "pdf", "md", "epub"].includes(format)) {
      return json({ error: "Unsupported export format. Please choose docx, epub, md, pdf, or txt." }, 400);
    }
    const project = await first(env, "SELECT id, title, content, updated_at FROM projects WHERE id = ? AND user_id = ? LIMIT 1", Number(exportMatch[1]), user.id);
    if (!project) return json({ error: "Project not found." }, 404);
    const safeTitle = String(project.title || "manuscript").replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^_+|_+$/g, "") || "manuscript";
    const disposition = (ext) => `attachment; filename="${safeTitle}.${ext}"`;
    if (format === "txt") {
      return new Response(htmlToText(project.content || ""), {
        headers: { "Content-Type": "text/plain; charset=utf-8", "Content-Disposition": disposition("txt") },
      });
    }
    if (format === "md") {
      return new Response(buildMarkdown(project.content || "", project.title), {
        headers: { "Content-Type": "text/markdown; charset=utf-8", "Content-Disposition": disposition("md") },
      });
    }
    if (format === "epub") {
      const modified = new Date(project.updated_at || Date.now());
      return new Response(buildEpub(project.content || "", project.title, { seed: "project-" + project.id, modified: isNaN(modified) ? new Date() : modified, author: String(url.searchParams.get("author") || "").trim().slice(0, 120) }), {
        headers: { "Content-Type": "application/epub+zip", "Content-Disposition": disposition("epub") },
      });
    }
    if (format === "docx" && url.searchParams.get("style") === "submission") {
      return new Response(buildSubmissionDocx(project.content || "", project.title, { author: String(url.searchParams.get("author") || "").slice(0, 120) }), {
        headers: {
          "Content-Type": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
          "Content-Disposition": disposition("submission.docx"),
        },
      });
    }
    if (format === "docx") {
      return new Response(buildDocx(project.content || "", project.title), {
        headers: {
          "Content-Type": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
          "Content-Disposition": disposition("docx"),
        },
      });
    }
    const submission = url.searchParams.get("style") === "submission";
    return new Response(buildPdf(project.content || "", project.title, { submission, author: String(url.searchParams.get("author") || "").slice(0, 120) }), {
      headers: { "Content-Type": "application/pdf", "Content-Disposition": disposition(submission ? "submission.pdf" : "pdf") },
    });
  }

  if (path === "/api/account/delete" && request.method === "POST") {
    const body = await request.json().catch(() => ({}));
    const password = String(body.password || "");
    const confirmation = String(body.confirmation || "").trim();
    if (confirmation !== "DELETE") return json({ error: "Type DELETE to confirm permanent account removal." }, 400);
    const record = await first(env, "SELECT password_hash FROM users WHERE id = ? LIMIT 1", user.id);
    if (!record || !(await verifyPassword(password, record.password_hash))) return json({ error: "Your password is incorrect." }, 401);
    await run(env, "DELETE FROM snapshots WHERE user_id = ?", user.id).catch(() => {});
    await run(env, "DELETE FROM project_notes WHERE user_id = ?", user.id).catch(() => {});
    await run(env, "DELETE FROM shares WHERE user_id = ?", user.id).catch(() => {});
    await run(env, "DELETE FROM reader_invites WHERE user_id = ?", user.id).catch(() => {});
    await run(env, "DELETE FROM reader_comments WHERE user_id = ?", user.id).catch(() => {});
    await run(env, "DELETE FROM reader_reactions WHERE user_id = ?", user.id).catch(() => {});
    await run(env, "DELETE FROM reader_progress WHERE user_id = ?", user.id).catch(() => {});
    await run(env, "DELETE FROM projects WHERE user_id = ?", user.id);
    await run(env, "DELETE FROM users WHERE id = ?", user.id);
    return json({ status: "deleted" }, 200, { "Set-Cookie": cookieHeader("", 0) });
  }

  return json({ error: "Not found." }, 404);
}

function projectPayload(row, includeContent = false) {
  const payload = {
    id: Number(row.id),
    title: row.title,
    slug: row.slug,
    source_filename: row.source_filename || "",
    created_at: row.created_at,
    updated_at: row.updated_at,
    url: projectUrl(row.slug),
  };
  if (includeContent) {
    let analysis = {};
    try { analysis = JSON.parse(row.analysis_json || "{}"); } catch {}
    payload.content = row.content || "";
    payload.analysis = analysis;
  }
  return payload;
}

export default {
  async fetch(request, env) {
    try {
      if (!env.SESSION_SECRET) {
        return json({ error: "Server authentication is not configured." }, 500);
      }
      const url = new URL(request.url);
      if (url.pathname.startsWith("/api/") || url.pathname === "/auth" || url.pathname === "/logout") {
        return await handleApi(request, env);
      }

      const userRequired = url.pathname === "/projects/" ||
        url.pathname === "/projects" ||
        url.pathname === "/editor/" ||
        url.pathname === "/editor" ||
        /^\/project\/[a-z0-9-]+\/?$/i.test(url.pathname);

      if (userRequired) {
        const file = url.pathname.startsWith("/projects") ? "/projects.html" : "/editor.html";
        return asset(request, env, file);
      }

      if (url.pathname === "/login" || url.pathname === "/login/" || url.pathname === "/") {
        // Someone who is still signed in goes straight to their projects.
        if (await currentUser(request, env).catch(() => null)) return Response.redirect(new URL("/projects/", url).toString(), 302);
        return asset(request, env, url.pathname === "/" ? "/index.html" : "/login.html");
      }
      // Share links open the public reader page.
      if (/^\/read\/[A-Za-z0-9_-]{16,64}\/?$/.test(url.pathname) || /^\/read\/preview\/\d+\/?$/.test(url.pathname)) {
        const page = await asset(request, env, "/read.html");
        const headers = new Headers(page.headers);
        for (const [key, value] of Object.entries(READER_HEADERS)) headers.set(key, value);
        headers.set("Content-Security-Policy", READER_PAGE_CSP);
        headers.set("Permissions-Policy", "clipboard-read=(), clipboard-write=(self), display-capture=(), camera=(), microphone=()");
        return new Response(page.body, { status: page.status, headers });
      }
      if (url.pathname === "/404.html") return asset(request, env, "/not_found.html");
      // A path with a file extension is a static file (scripts, styles,
      // images). Serve it as-is so a route pattern that happens to match it,
      // such as /editor*, can never turn /editor-tools.js into an HTML page.
      if (/\.[a-z0-9]+$/i.test(url.pathname)) return env.ASSETS.fetch(request);
      return asset(request, env, "/index.html");
    } catch (error) {
      console.error(error);
      return json({ error: "An unexpected server error occurred." }, 500);
    }
  },
};
