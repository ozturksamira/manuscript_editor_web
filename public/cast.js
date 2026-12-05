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

// Lines of dialogue attributed to each name. A paragraph's quotes go to the
// one cast member named in its narration ("Mara set the cup down. “No.”"),
// or, when several are named, to the one next to a speech verb ("…,” said
// Mara). Quotes whose speaker can't be told are left out.
const SPEECH_VERBS = "said|says|asked|asks|replied|replies|whispered|whispers|shouted|shouts|called|calls|muttered|mutters|answered|answers|added|adds|cried|cries|murmured|murmurs|snapped|snaps|told|tells|yelled|yells|breathed|laughed|sighed|began|continued|insisted|admitted|agreed|warned";
const QUOTE_RE = /“([^”]{1,2000})”|"([^"\n]{1,2000})"/g;

export function dialogueBy(text, names = []) {
  const source = String(text || "");
  const result = Object.fromEntries(names.map((name) => [name, []]));
  if (!names.length) return result;
  const escaped = names.map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const nameRe = new RegExp("(?<![A-Za-z])(" + escaped.join("|") + ")(?![A-Za-z])", "g");
  const tagRe = new RegExp("(?<![A-Za-z])(" + escaped.join("|") + ")\\s+(?:" + SPEECH_VERBS + ")\\b|\\b(?:" + SPEECH_VERBS + ")\\s+(" + escaped.join("|") + ")(?![A-Za-z])");
  let offset = 0;
  for (const paragraph of source.split("\n")) {
    const quotes = [];
    let match;
    QUOTE_RE.lastIndex = 0;
    while ((match = QUOTE_RE.exec(paragraph))) quotes.push({ text: (match[1] || match[2]).trim(), start: offset + match.index, end: offset + match.index + match[0].length });
    if (quotes.length) {
      const narration = paragraph.replace(QUOTE_RE, " ¶ ");
      const named = [...new Set((narration.match(nameRe) || []))];
      let speaker = null;
      if (named.length === 1) speaker = named[0];
      else if (named.length > 1) {
        const tag = narration.match(tagRe);
        if (tag) speaker = tag[1] || tag[2];
      }
      if (speaker) for (const quote of quotes) if (quote.text) result[speaker].push(quote);
    }
    offset += paragraph.length + 1;
  }
  return result;
}
