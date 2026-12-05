// Magnolia Margin submission check: the things to tidy before a manuscript
// goes to an agent, editor or beta reader. Pure functions with no DOM access,
// so they run in the browser and in Node tests.
//
// readinessReport({ title, text, chapters }) where text is the manuscript as
// the editor indexes it and chapters are [{ title, start, end }] offsets into
// that text. Every check returns { id, label, ok, detail, hits }, where hits
// are { start, end } offsets for "Show me".

const NUMBER_WORDS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen", "twenty"];
const TENS = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
const ROMAN = { i: 1, v: 5, x: 10, l: 50, c: 100, d: 500, m: 1000 };

function romanValue(value) {
  let total = 0;
  for (let i = 0; i < value.length; i += 1) {
    const current = ROMAN[value[i]], next = ROMAN[value[i + 1]] || 0;
    if (!current) return NaN;
    total += current < next ? -current : current;
  }
  return total;
}

export function chapterNumber(title) {
  const match = String(title || "").trim().toLowerCase().match(/^chapter\s+([a-z0-9-]+(?:[\s-][a-z]+)?)/);
  if (!match) return null;
  const raw = match[1].replace(/[.:]$/, "");
  if (/^\d+$/.test(raw)) return Number(raw);
  if (/^[ivxlcdm]+$/.test(raw)) return romanValue(raw);
  const parts = raw.split(/[\s-]+/);
  if (TENS[parts[0]] !== undefined) return TENS[parts[0]] + Math.max(0, NUMBER_WORDS.indexOf(parts[1] || "zero"));
  if (NUMBER_WORDS.includes(parts[0])) return NUMBER_WORDS.indexOf(parts[0]);
  return null;
}

// "Chapter 3: The Fall" -> { prefix: "Chapter ", token: "3", rest: ": The Fall" }
const UNIT_WORDS = NUMBER_WORDS.slice(1, 20).join("|");
const TENS_WORDS = Object.keys(TENS).join("|");
const CHAPTER_TOKEN_RE = new RegExp("^(chapter\\s+)(\\d{1,4}|(?:" + TENS_WORDS + ")(?:[-\\s](?:" + NUMBER_WORDS.slice(1, 10).join("|") + "))?|(?:" + UNIT_WORDS + ")|[ivxlcdm]{1,8})(?![a-z0-9])(.*)$", "i");

function toRoman(n) {
  const table = [[1000, "m"], [900, "cm"], [500, "d"], [400, "cd"], [100, "c"], [90, "xc"], [50, "l"], [40, "xl"], [10, "x"], [9, "ix"], [5, "v"], [4, "iv"], [1, "i"]];
  let out = "";
  for (const [value, letters] of table) while (n >= value) { out += letters; n -= value; }
  return out;
}
function toWords(n) {
  if (n < 20) return NUMBER_WORDS[n];
  if (n < 100) {
    const tens = Object.keys(TENS).find((key) => TENS[key] === Math.floor(n / 10) * 10);
    return n % 10 ? tens + "-" + NUMBER_WORDS[n % 10] : tens;
  }
  return String(n);
}
function sameCase(model, value) {
  if (model === model.toUpperCase() && /[A-Z]/.test(model)) return value.toUpperCase();
  if (model[0] === model[0].toUpperCase() && /[A-Z]/.test(model[0])) return value.replace(/(^|-)([a-z])/g, (all, dash, ch) => dash + ch.toUpperCase());
  return value;
}

// Give a "Chapter N" title a new number in the same style (digits, words or
// Roman numerals, same case), keeping its subtitle. Other titles are unchanged.
export function renumberTitle(title, n) {
  const match = String(title).match(CHAPTER_TOKEN_RE);
  if (!match) return title;
  const [, prefix, token, rest] = match;
  let value;
  if (/^\d+$/.test(token)) value = String(n);
  else if (/^[ivxlcdm]+$/i.test(token) && !new RegExp("^(?:" + UNIT_WORDS + ")$", "i").test(token)) value = sameCase(token === token.toUpperCase() ? "X" : "x", toRoman(n));
  else value = sameCase(token, toWords(n));
  return prefix + value + rest;
}

// New titles for a list of chapter titles, numbering the "Chapter N" ones
// from the first one's number (usually 1) in order.
export function renumberTitles(titles) {
  let next = null;
  return titles.map((title) => {
    const n = chapterNumber(title);
    if (n === null || !Number.isFinite(n) || !CHAPTER_TOKEN_RE.test(title)) return title;
    if (next === null) next = 1;
    const updated = renumberTitle(title, next);
    next += 1;
    return updated;
  });
}

function allMatches(text, pattern, limit = 200) {
  const hits = [];
  pattern.lastIndex = 0;
  let match;
  while ((match = pattern.exec(text)) && hits.length < limit) {
    hits.push({ start: match.index, end: match.index + match[0].length, text: match[0] });
    if (!match[0]) pattern.lastIndex += 1;
  }
  return hits;
}

const words = (text) => (String(text || "").match(/[A-Za-z](?:[A-Za-z'’-]*[A-Za-z])?/g) || []).length;
const plural = (n, one, many) => n.toLocaleString() + " " + (n === 1 ? one : many || one + "s");

function editDistanceOne(a, b) {
  if (a === b || Math.abs(a.length - b.length) > 1) return false;
  let i = 0, j = 0, edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { i += 1; j += 1; continue; }
    if (++edits > 1) return false;
    if (a.length > b.length) i += 1;
    else if (b.length > a.length) j += 1;
    else if (a[i] === b[j + 1] && a[i + 1] === b[j]) { i += 2; j += 2; }
    else { i += 1; j += 1; }
  }
  return edits + (a.length - i) + (b.length - j) <= 1;
}

// Capitalised words that are not sentence-initial, counted; then pairs one
// edit apart where one spelling is clearly the usual one.
export function nameVariants(text) {
  const counts = new Map();
  const positions = new Map();
  const re = /(?<=[a-z,;:—–] |[a-z,;:]["“”’] )([A-Z][a-z]{3,})\b/g;
  let match;
  while ((match = re.exec(text))) {
    const word = match[1];
    counts.set(word, (counts.get(word) || 0) + 1);
    if (!positions.has(word)) positions.set(word, []);
    if (positions.get(word).length < 20) positions.get(word).push({ start: match.index, end: match.index + word.length });
  }
  const words = [...counts.keys()];
  const found = [];
  for (const rare of words) {
    const rareCount = counts.get(rare);
    if (rareCount > 2) continue;
    const common = words.find((other) => other !== rare && counts.get(other) >= Math.max(3, rareCount * 3) && editDistanceOne(rare.toLowerCase(), other.toLowerCase())
      && !(rare + "s" === other || other + "s" === rare));
    if (common) found.push({ rare, common, rareCount, commonCount: counts.get(common), hits: positions.get(rare) });
  }
  return found.sort((a, b) => b.commonCount - a.commonCount);
}

export function readinessReport({ title = "", text = "", chapters = [], openComments = 0, pov = null } = {}) {
  const checks = [];
  const check = (id, label, ok, detail, hits = [], extra = {}) => checks.push({ id, label, ok, detail, hits, ...extra });

  // Placeholders writers leave for later: TK, XXX, TODO, [brackets], ??.
  const placeholders = allMatches(text, /\bTK(?:TK)*\b|\bX{3,}\b|\bTODO\b|\bFIXME\b|\[[^\]\n]{0,60}\]|\?{2,}/g);
  check("placeholders", "No placeholders left", !placeholders.length,
    placeholders.length ? plural(placeholders.length, "placeholder") + " still in the text, such as “" + placeholders[0].text + "”." : "No TK, XXX, TODO or [bracketed] notes.", placeholders);

  // Chapters that are empty or a stub.
  const stubs = chapters.filter((chapter) => words(text.slice(chapter.start, chapter.end)) - words(chapter.title) < 50);
  check("empty", "Every chapter has text", !stubs.length,
    stubs.length ? plural(stubs.length, "chapter") + " with fewer than 50 words: " + stubs.slice(0, 3).map((chapter) => "“" + chapter.title + "”").join(", ") + (stubs.length > 3 ? "…" : "") + "." : (chapters.length ? "All " + plural(chapters.length, "chapter") + " have text." : "No chapters yet — add headings to split the manuscript."),
    stubs.map((chapter) => ({ start: chapter.start, end: Math.min(chapter.end, chapter.start + chapter.title.length) })));

  // "Chapter N" numbering: no gaps, no repeats.
  const numbered = chapters.map((chapter) => ({ chapter, n: chapterNumber(chapter.title) })).filter((item) => item.n !== null && Number.isFinite(item.n));
  const numberingProblems = [];
  numbered.forEach((item, i) => {
    const expected = i === 0 ? item.n : numbered[i - 1].n + 1;
    if (i > 0 && item.n !== expected) numberingProblems.push({ ...item, expected });
  });
  check("numbering", "Chapter numbers run in order", !numberingProblems.length,
    numberingProblems.length ? "“" + numberingProblems[0].chapter.title + "” follows chapter " + (numberingProblems[0].expected - 1) + " — expected chapter " + numberingProblems[0].expected + "." : (numbered.length >= 2 ? "Chapters " + numbered[0].n + " to " + numbered[numbered.length - 1].n + " are in sequence." : "No numbered chapters to check."),
    numberingProblems.map((item) => ({ start: item.chapter.start, end: item.chapter.start + item.chapter.title.length })), { fix: numberingProblems.length ? "renumber" : null });

  // Quote style: all curly or all straight, not both.
  const straight = allMatches(text, /["]|(?<![A-Za-z])'|'(?![A-Za-z])/g, 400);
  const curly = (text.match(/[“”‘]/g) || []).length;
  const mixed = straight.length > 0 && curly > 0;
  check("quotes", "One quotation mark style", !mixed,
    mixed ? plural(straight.length, "straight quote") + " among " + plural(curly, "curly quote") + ". Typeset books use curly quotes throughout." : (straight.length ? "Straight quotes throughout." : "Curly quotes throughout."),
    mixed ? straight : [], { fix: mixed ? "curly" : null });

  // Double hyphens standing in for dashes.
  const hyphens = allMatches(text, /\s?--\s?/g);
  check("dashes", "Dashes, not double hyphens", !hyphens.length,
    hyphens.length ? plural(hyphens.length, "double hyphen") + " (--). An em dash (—) reads as intended." : "No double hyphens.", hyphens, { fix: hyphens.length ? "dashes" : null });

  // Repeated spaces and space before punctuation.
  const spaces = allMatches(text, / {2,}| (?=[,.;:!?])/g);
  check("spacing", "Clean spacing", !spaces.length,
    spaces.length ? plural(spaces.length, "spacing slip") + " (double spaces or a space before punctuation)." : "No double spaces.", spaces, { fix: spaces.length ? "spacing" : null });

  // Name spellings: a capitalised word used a few times and a near-identical
  // one used rarely (Katherine / Katharine) is usually a typo.
  const variants = nameVariants(text);
  check("names", "Names spelled one way", !variants.length,
    variants.length ? "“" + variants[0].rare + "” appears " + plural(variants[0].rareCount, "time") + "; elsewhere it is “" + variants[0].common + "” (" + variants[0].commonCount + "×)." + (variants.length > 1 ? " " + plural(variants.length - 1, "other name") + " too." : "") : "No near-duplicate name spellings.",
    variants.flatMap((item) => item.hits));

  // Point of view: once some chapters have one on the corkboard, every
  // chapter should, so no thread drifts without a narrator.
  const povs = pov && typeof pov === "object" ? pov : {};
  if (chapters.length && chapters.some((chapter) => povs[chapter.title])) {
    const missing = chapters.filter((chapter) => !povs[chapter.title]);
    check("pov", "Every chapter has a point of view", !missing.length,
      missing.length ? plural(missing.length, "chapter") + " without a POV on the corkboard: " + missing.slice(0, 3).map((chapter) => "“" + chapter.title + "”").join(", ") + (missing.length > 3 ? "…" : "") + "." : "Each chapter's point of view is set.",
      missing.map((chapter) => ({ start: chapter.start, end: chapter.start + chapter.title.length })));
  }

  check("comments", "Comments resolved", !openComments,
    openComments ? plural(openComments, "open comment") + " in Notes." : "No open comments.", [], { action: openComments ? "comments" : null });

  check("title", "The manuscript has a title", Boolean(title.trim()) && !/^untitled manuscript$/i.test(title.trim()),
    /^untitled manuscript$/i.test(title.trim()) || !title.trim() ? "Still called “Untitled manuscript” — exports use this title." : "“" + title.trim() + "”.", []);

  const passed = checks.filter((item) => item.ok).length;
  return { checks, passed, total: checks.length };
}

// Straight quotes to curly, apostrophes included. Used on text-node content,
// so `before` is the character just before the node (for an opening quote at
// the start of a node).
export function curlyQuotes(value, before = "") {
  let out = "";
  let previous = before;
  for (const ch of String(value)) {
    if (ch === '"') out += /^$|[\s([{—–-]$/.test(previous) ? "“" : "”";
    else if (ch === "'") out += /^$|[\s([{—–-]$/.test(previous) ? "‘" : "’";
    else out += ch;
    previous = ch;
  }
  return out;
}

export function fixDashes(value) {
  return String(value).replace(/\s?--\s?/g, "—");
}

export function fixSpacing(value) {
  return String(value).replace(/ {2,}/g, " ").replace(/ (?=[,.;:!?])/g, "");
}
