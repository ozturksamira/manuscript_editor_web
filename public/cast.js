// Magnolia Margin cast list: find the names in a manuscript, how often each
// appears and in which chapters. Pure functions with no DOM access, so they
// run in the browser and in Node tests.
//
// findCast(text, chapters) where chapters are [{ title, start, end }]
// offsets into text. Returns [{ name, count, chapters: [chapter indexes],
// first: { start, end } }], the most mentioned first.

// Capitalised words that are rarely names even mid-sentence.
const NOT_NAMES = new Set([
  "I", "I'm", "I've", "I'd", "I'll", "OK", "Okay", "Mr", "Mrs", "Ms", "Miss", "Dr", "Sir", "Madam", "Lady", "Lord",
  "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday",
  "January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December",
  "Chapter", "Part", "Prologue", "Epilogue", "Interlude", "Book", "The", "TV", "English", "French", "God",
  "Mum", "Mom", "Dad", "Mother", "Father", "Grandma", "Grandpa", "Aunt", "Uncle",
]);

const WORD_RE = /[A-Za-z][A-Za-z'’-]*[A-Za-z]|[A-Za-z]/g;

function stripPossessive(word) {
  return word.replace(/['’]s$/, "").replace(/s['’]$/, "s");
}

export function findCast(text, chapters = [], { limit = 40, minimum = 3 } = {}) {
  const source = String(text || "");
  const capital = new Map(); // name -> { count, midSentence, hits }
  const lower = new Map();
  let match;
  WORD_RE.lastIndex = 0;
  while ((match = WORD_RE.exec(source))) {
    const raw = match[0];
    const word = stripPossessive(raw);
    if (!/^[A-Z]/.test(word)) {
      const key = word.toLowerCase();
      lower.set(key, (lower.get(key) || 0) + 1);
      continue;
    }
    if (word.length < 2 || word === word.toUpperCase() || NOT_NAMES.has(word)) continue;
    // Mid-sentence: the previous non-space character is not sentence punctuation
    // and not a line break (a heading or a new paragraph).
    const before = source.slice(Math.max(0, match.index - 4), match.index);
    const trimmed = before.replace(/[ \t“"‘'(—–-]+$/, "");
    const mid = trimmed.length > 0 && !/[.!?…\n]$/.test(trimmed);
    const entry = capital.get(word) || { count: 0, midSentence: 0, hits: [] };
    entry.count += 1;
    if (mid) entry.midSentence += 1;
    entry.hits.push({ start: match.index, end: match.index + word.length });
    capital.set(word, entry);
  }

  const chapterOf = (offset) => {
    for (let i = 0; i < chapters.length; i += 1) {
      if (offset >= chapters[i].start && offset < chapters[i].end) return i;
    }
    return -1;
  };
  const cast = [];
  for (const [name, entry] of capital) {
    if (entry.count < minimum || entry.midSentence < 2) continue;
    // Ordinary words capitalised at the start of sentences also turn up in
    // lower case; real names almost never do.
    if ((lower.get(name.toLowerCase()) || 0) > entry.count * 0.2) continue;
    const inChapters = [...new Set(entry.hits.map((hit) => chapterOf(hit.start)).filter((i) => i >= 0))].sort((a, b) => a - b);
    cast.push({ name, count: entry.count, chapters: inChapters, first: entry.hits[0] });
  }
  return cast.sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)).slice(0, limit);
}

// Mentions of one name the writer added by hand (whole words, any case of
// the first letter is kept as written).
export function countName(text, chapters = [], name = "") {
  const clean = String(name).trim();
  if (!clean) return null;
  const escaped = clean.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp("(?<![A-Za-z])" + escaped + "(?![A-Za-z])", "g");
  const hits = [];
  let match;
  while ((match = re.exec(String(text)))) hits.push({ start: match.index, end: match.index + match[0].length });
  const inChapters = [...new Set(hits.map((hit) => chapters.findIndex((c) => hit.start >= c.start && hit.start < c.end)).filter((i) => i >= 0))].sort((a, b) => a - b);
  return { name: clean, count: hits.length, chapters: inChapters, first: hits[0] || null, added: true };
}
