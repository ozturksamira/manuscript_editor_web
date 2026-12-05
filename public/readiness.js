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

export function readinessReport({ title = "", text = "", chapters = [], openComments = 0 } = {}) {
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
    numberingProblems.map((item) => ({ start: item.chapter.start, end: item.chapter.start + item.chapter.title.length })));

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
