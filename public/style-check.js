// Magnolia Margin style checks: purple prose, clichés, filter words,
// weak intensifiers, adverb-laden dialogue tags, "said bookisms",
// repetitive sentence openings and echoed words.
//
// Pure functions with no DOM access, so they run in the browser and in
// Node tests. Every finding carries character offsets into the text it was
// given, matching the editor's buildTextIndex().text.

const WORD_RE = /[A-Za-z](?:[A-Za-z'’-]*[A-Za-z])?/g;

export const STYLE_KINDS = {
  purple: { label: "Purple prose", tip: "Several ornate words or modifiers compete in one sentence. Keep the strongest image and let the rest go." },
  stacked: { label: "Stacked adjectives", tip: "Three or more adjectives in a row blur together. Pick the one that matters most, or move one into its own sentence." },
  cliche: { label: "Cliché", tip: "Readers have met this phrase many times. Try an image only your story could have." },
  filter: { label: "Filter word", tip: "Filter verbs put the reader one step away from the moment. Show what is seen, heard or felt directly." },
  intensifier: { label: "Weak intensifier", tip: "A single precise word is usually stronger than “very” or “really” plus a weak one." },
  adverbTag: { label: "Adverb in dialogue tag", tip: "Let the dialogue itself carry the tone, or show it with an action beat." },
  bookism: { label: "Showy dialogue tag", tip: "“Said” and “asked” are almost invisible. Fancier tags pull attention away from the words spoken." },
  adverbs: { label: "Adverb-heavy sentence", tip: "Several -ly adverbs often prop up weak verbs. Try a stronger verb instead." },
  openings: { label: "Repetitive openings", tip: "Several sentences in a row start with the same word. Vary the openings to keep the rhythm alive." },
  repeat: { label: "Repeated word", tip: "The same word appears twice in a row — usually a typo." },
  spacing: { label: "Spacing", tip: "Extra spaces, or a space before punctuation. Easy to miss and easy to fix." },
  quote: { label: "Unclosed quotation", tip: "This paragraph opens a quotation that is never closed. If the speech continues into the next paragraph, that is fine; otherwise add the closing mark." },
  nameVariant: { label: "Name spelling", tip: "Two very similar names appear in the manuscript. If they are the same character, make the spelling consistent." },
  dialoguePunct: { label: "Dialogue punctuation", tip: "When a dialogue tag follows the speech, the speech ends with a comma (or ? or !) inside the quote, and the tag starts in lower case." },
  usage: { label: "Usage slip", tip: "A common mix-up that spellcheckers miss. Check the suggested form." },
  watch: { label: "Watch word", tip: "You asked to be warned about this word. Keep it only where it earns its place." },
  echo: { label: "Echo", tip: "The same distinctive word appears twice in quick succession. Readers notice echoes; consider a different word or recasting one sentence." },
};

const CLICHES = [
  "at the end of the day", "all of a sudden", "time stood still", "heart skipped a beat", "my heart skipped a beat", "dead of night",
  "in the nick of time", "calm before the storm", "cold as ice", "white as a sheet", "pale as a ghost", "quiet as a mouse",
  "a chill ran down", "shiver ran down", "shivers down my spine", "shivers down her spine", "shivers down his spine",
  "let out a breath she didn't know she was holding", "let out a breath he didn't know he was holding", "a breath she didn't know she was holding",
  "a breath he didn't know he was holding", "a breath i didn't know i was holding", "blood ran cold", "blood boiled",
  "eyes like saucers", "only time will tell", "out of the blue", "the last straw", "avoid it like the plague", "like a deer in headlights",
  "as luck would have it", "few and far between", "every fiber of my being", "every fibre of my being", "butterflies in her stomach",
  "butterflies in his stomach", "butterflies in my stomach", "a stone's throw", "think outside the box", "it was a dark and stormy night",
  "sent shivers", "hit the ground running", "fit as a fiddle", "busy as a bee", "crystal clear", "dead tired", "scared to death",
  "head over heels", "a perfect storm", "the calm before", "tip of the iceberg", "low-hanging fruit", "plenty of fish in the sea",
  "lost track of time", "frozen in place", "rooted to the spot", "time seemed to slow", "the world stopped", "eyes sparkled",
  "a single tear", "tears streamed down", "heart pounded in", "heart hammered in", "jaw dropped", "gave a wry smile", "smirked knowingly",
  "orbs", "piercing blue eyes", "ruby red lips", "chiseled jaw", "chiselled jaw", "raven hair", "raven-haired", "emerald eyes",
  "against all odds", "in a heartbeat", "since the dawn of time", "the dawn of time", "better late than never", "read between the lines",
  "on cloud nine", "over the moon", "like a moth to a flame", "the elephant in the room", "when all was said and done",
];

const CLICHE_RE = new RegExp("\\b(?:" + [...CLICHES].sort((a, b) => b.length - a.length).map((phrase) => phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/'/g, "['’]")).join("|") + ")\\b", "g");

const PURPLE_WORDS = new Set(("ethereal gossamer cerulean resplendent ineffable myriad luminous luminescent iridescent effervescent labyrinthine opalescent " +
  "alabaster azure crimson scarlet vermilion obsidian velvety silken shimmering glistening glittering cascading tumultuous evanescent incandescent " +
  "diaphanous sublime transcendent mellifluous susurrus susurrating sonorous resonant eldritch nebulous effulgent refulgent pellucid limpid " +
  "verdant sylvan halcyon ephemeral liminal crepuscular dulcet lambent coruscating gleaming radiant celestial heavenly majestic magnificent " +
  "splendid exquisite sumptuous lustrous gilded burnished molten undulating billowing whispering murmuring tantalizing tantalising " +
  "intoxicating enchanting mesmerizing mesmerising bewitching captivating breathtaking otherworldly unfathomable inexorable indescribable").split(" "));

const COMMON_ADJECTIVES = new Set(("dark cold bright old young small big large tiny huge long short tall thin thick heavy light soft hard warm hot cool " +
  "wet dry quiet loud silent still deep shallow sharp dull pale red blue green black white grey gray golden silver broken empty " +
  "strange beautiful ugly lovely gentle fierce wild calm sad happy angry bitter sweet sour rough smooth slow fast quick tired weary " +
  "lonely ancient endless vast narrow wide crooked twisted rotten fresh clean dirty bloody brittle frail fragile hollow heavy grim " +
  "bleak stark gaunt haunting eerie gloomy murky misty foggy frosty icy damp musty").split(" "));
const ADJECTIVE_SUFFIX = /(?:ous|ful|less|ive|ish|escent|ent|ant|ic|al|ible|able|y)$/;

const INTENSIFIER_FIXES = {
  "very big": "huge", "very large": "enormous", "very small": "tiny", "very little": "tiny", "very tired": "exhausted", "very hungry": "starving",
  "very cold": "freezing", "very hot": "scorching", "very scared": "terrified", "very afraid": "terrified", "very angry": "furious",
  "very happy": "elated", "very sad": "miserable", "very good": "excellent", "very bad": "terrible", "very old": "ancient", "very quiet": "hushed",
  "very loud": "deafening", "very fast": "rapid", "very quick": "swift", "very slow": "sluggish", "very pretty": "lovely", "very beautiful": "stunning",
  "very ugly": "hideous", "very smart": "brilliant", "very clever": "brilliant", "very stupid": "idiotic", "very rich": "wealthy", "very poor": "destitute",
  "very dark": "pitch-black", "very bright": "dazzling", "very wet": "soaked", "very dry": "parched", "very clean": "spotless", "very dirty": "filthy",
  "very sure": "certain", "very important": "crucial", "very difficult": "arduous", "very hard": "gruelling", "very easy": "effortless", "very strong": "powerful",
  "very weak": "feeble", "very thin": "gaunt", "very fat": "obese", "very tall": "towering", "very short": "brief", "very long": "lengthy", "very deep": "profound",
  "very funny": "hilarious", "very boring": "tedious", "very interesting": "fascinating", "very surprised": "astonished", "very worried": "anxious",
  "very nervous": "jittery", "very excited": "thrilled", "very upset": "distraught", "very busy": "swamped", "very full": "brimming", "very empty": "desolate",
  "very calm": "serene", "very sharp": "keen", "very soft": "downy", "very hard-working": "diligent", "very careful": "meticulous", "very kind": "generous",
  "very mean": "cruel", "very shy": "timid", "very brave": "fearless", "very clear": "obvious", "very open": "candid", "very quietly": "silently",
  "very quickly": "swiftly", "very slowly": "sluggishly", "very much": "greatly", "very often": "frequently", "very close": "near",
  "really big": "huge", "really small": "tiny", "really tired": "exhausted", "really cold": "freezing", "really hot": "scorching", "really scared": "terrified",
  "really angry": "furious", "really happy": "elated", "really sad": "miserable", "really good": "excellent", "really bad": "terrible", "really quiet": "hushed",
  "really loud": "deafening", "really fast": "rapid", "really pretty": "lovely", "really beautiful": "stunning", "really ugly": "hideous", "really smart": "brilliant",
  "really dark": "pitch-black", "really bright": "dazzling", "really important": "crucial", "really hard": "gruelling", "really funny": "hilarious",
  "really boring": "tedious", "really surprised": "astonished", "really excited": "thrilled", "really hungry": "starving", "really old": "ancient",
  "extremely tired": "exhausted", "extremely cold": "freezing", "extremely angry": "furious", "extremely happy": "elated", "extremely small": "minute",
  "extremely big": "colossal", "so tired": "exhausted", "so angry": "furious", "so scared": "terrified", "so cold": "freezing",
};

const DIALOGUE_VERBS = "said|says|say|asked|asks|whispered|whispers|replied|replies|muttered|mutters|shouted|shouts|called|calls|answered|answers|added|adds|told|tells|murmured|murmurs|yelled|yells|cried|cries";
const BOOKISMS = ["exclaimed", "retorted", "hissed", "growled", "snarled", "chortled", "ejaculated", "opined", "interjected", "expostulated", "queried",
  "quipped", "intoned", "declared", "proclaimed", "breathed", "purred", "spat", "barked", "snapped", "chirped", "giggled", "laughed", "smiled", "smirked",
  "sneered", "grinned", "sighed", "groaned", "moaned", "gasped", "scoffed", "huffed", "snorted", "cooed", "crooned", "bellowed", "thundered", "boomed",
  "admonished", "remonstrated", "chided", "beamed", "grunted", "drawled"];

const ADVERB_STOP = new Set(["only", "family", "early", "reply", "apply", "supply", "fly", "rely", "belly", "jelly", "holy", "ugly", "lovely", "lonely",
  "silly", "friendly", "likely", "unlikely", "daily", "weekly", "monthly", "yearly", "nightly", "hourly", "elderly", "lily", "ally", "rally", "sally",
  "tally", "bully", "curly", "burly", "surly", "chilly", "hilly", "jolly", "folly", "melancholy", "anomaly", "italy", "july", "emily", "molly", "polly",
  "kelly", "billy", "sully", "assembly", "comply", "costly", "deadly", "ghastly", "ghostly", "kindly", "lively", "lowly", "manly", "orderly", "scholarly",
  "sickly", "sprightly", "stately", "timely", "unruly", "wily", "woolly", "wobbly", "bubbly", "cuddly", "smelly", "frilly", "gravelly", "prickly", "wrinkly", "sly", "shy", "dryly", "nearly", "really", "actually"]);

const FILTER_RE = /\b(I|he|she|they|we|you|[A-Z][a-z]+)\s+(?:could\s+)?(felt|feel|feels|noticed|notices|notice|realized|realised|realizes|realises|realize|realise|wondered|wonders|wonder|seemed\s+to|seems\s+to|could\s+(?:see|hear|feel|smell|taste|sense)|watched\s+as|saw\s+that|heard\s+the\s+sound\s+of|decided\s+to)\b/g;
const FILTER_SUBJECT_STOP = new Set(["The", "A", "An", "It", "This", "That", "There", "Then", "But", "And", "When", "As", "If", "So", "Now", "What", "Who", "Why", "How"]);

const ECHO_STOP = new Set(("about above after again against around because before behind being below beneath beside between beyond could didn't doesn't " +
  "during every everything first from have having into itself just little looked looking might nothing other others over really should " +
  "since something still than that their them then there these they thing things those though through together toward towards under " +
  "until very were what when where whether which while with within without would your yours myself himself herself themselves ourselves " +
  "yourself another anything someone somebody everyone nobody always never never again maybe perhaps around inside outside across along " +
  "said says asked going doing being been seemed thought knew know think come came went gone make made take took back down away").split(" "));

function sentencesWithOffsets(text) {
  const out = [];
  const re = /[^.!?\n]+(?:[.!?]+["”’)]*|$)/g;
  let match;
  while ((match = re.exec(text))) {
    const raw = match[0];
    const lead = raw.length - raw.trimStart().length;
    const body = raw.trim();
    if (!/[A-Za-z]/.test(body)) continue;
    out.push({ text: body, start: match.index + lead, end: match.index + lead + body.length });
    if (match[0].length === 0) re.lastIndex += 1;
  }
  return out;
}

function quoteSpans(text) {
  const spans = [];
  const re = /[“"][^”"\n]*[”"]/g;
  let match;
  while ((match = re.exec(text))) spans.push([match.index, match.index + match[0].length]);
  return spans;
}
function inSpans(spans, position) {
  for (const [a, b] of spans) {
    if (position >= a && position < b) return true;
    if (a > position) break;
  }
  return false;
}
function sentenceAt(sentences, position) {
  // Sentences are sorted and do not overlap: binary search.
  let lo = 0, hi = sentences.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const sentence = sentences[mid];
    if (position < sentence.start) hi = mid - 1;
    else if (position >= sentence.end + 1) lo = mid + 1;
    else return sentence;
  }
  return null;
}
function isAdverb(word) {
  const lower = word.toLowerCase();
  return lower.length > 4 && lower.endsWith("ly") && !ADVERB_STOP.has(lower);
}
function isAdjective(word) {
  const lower = word.toLowerCase();
  if (COMMON_ADJECTIVES.has(lower) || PURPLE_WORDS.has(lower)) return true;
  return lower.length > 5 && ADJECTIVE_SUFFIX.test(lower) && !lower.endsWith("ly") && !/(?:ing|ed)$/.test(lower);
}
function escapeRegExp(value) { return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); }
// High-confidence usage slips: [pattern, replacement]. Each pattern is a
// whole phrase, so ordinary uses of the words are never flagged.
const USAGE_SLIPS = [
  [/\b(could|should|would|must|might) of\b/gi, (m) => m[1] + " have"],
  [/\balot\b/gi, () => "a lot"],
  [/\birregardless\b/gi, () => "regardless"],
  [/\bfor all intensive purposes\b/gi, () => "for all intents and purposes"],
  [/\bper say\b/gi, () => "per se"],
  [/\bbaited breath\b/gi, () => "bated breath"],
  [/\bpeaked (my|his|her|their|our|your) (interest|curiosity)\b/gi, (m) => "piqued " + m[1] + " " + m[2]],
  [/\bsneak peak\b/gi, () => "sneak peek"],
  [/\bfree reign\b/gi, () => "free rein"],
  [/\btow(ed|ing)? the line\b/gi, (m) => "toe" + (m[1] || "") + " the line"],
  [/\bwreck(ed|ing|s)? havoc\b/gi, (m) => "wreak" + (m[1] === "ed" ? "ed" : m[1] || "") + " havoc"],
  [/\bmake due\b/gi, () => "make do"],
  [/\b(more|less|better|worse|rather|other|bigger|smaller|faster|slower|older|younger|taller|shorter|longer|stronger|harder|easier|further|farther) then\b/gi, (m) => m[1] + " than"],
  [/\bit's own\b/gi, () => "its own"],
  [/\bwho's (car|house|book|idea|fault|turn|name|hand|voice|room|side|job)\b/gi, (m) => "whose " + m[1]],
  [/\bshe's self\b|\bhe's self\b/gi, (m) => /^s/i.test(m[0]) ? "herself" : "himself"],
  [/\bthe reason why is because\b/gi, () => "the reason is that"],
  [/\bin regards to\b/gi, () => "in regard to"],
  [/\bscott free\b/gi, () => "scot-free"],
  [/\bmute point\b/gi, () => "moot point"],
  [/\bdeep[- ]seeded\b/gi, () => "deep-seated"],
  [/\bhone in on\b/gi, () => "home in on"],
  [/\bslight of hand\b/gi, () => "sleight of hand"],
  [/\bstatue of limitations\b/gi, () => "statute of limitations"],
];

function matchCase(original, replacement) {
  if (original === original.toUpperCase() && original.length > 1) return replacement.toUpperCase();
  if (original[0] === original[0].toUpperCase()) return replacement[0].toUpperCase() + replacement.slice(1);
  return replacement;
}

export function styleIssues(input, options = {}) {
  const text = String(input || "");
  const limit = options.limit || Infinity;
  const sentences = sentencesWithOffsets(text);
  const quotes = quoteSpans(text);
  const issues = [];
  const add = (kind, start, end, extra = {}) => {
    const sentence = sentenceAt(sentences, start) || { text: text.slice(start, end), start, end };
    issues.push(Object.assign({
      kind,
      title: STYLE_KINDS[kind].label,
      tip: STYLE_KINDS[kind].tip,
      sentence: sentence.text,
      start: sentence.start,
      end: sentence.end,
      phrase: text.slice(start, end),
      phrase_start: start,
      phrase_end: end,
    }, extra));
  };
  const lower = text.toLowerCase();

  // Clichés (outside dialogue), in one pass. Longer phrases are listed
  // first in the alternation, so they win over phrases they contain.
  CLICHE_RE.lastIndex = 0;
  let clicheMatch;
  while ((clicheMatch = CLICHE_RE.exec(lower))) {
    if (!inSpans(quotes, clicheMatch.index)) add("cliche", clicheMatch.index, clicheMatch.index + clicheMatch[0].length);
  }

  // Weak intensifiers with a one-word replacement.
  // Repeated or stacked intensifiers ("very, very cold", "really very cold")
  // are covered whole, so the fix does not leave a stray "very," behind.
  const intensifierRe = /\b((?:(?:very|really|extremely|so),?\s+)*)(very|really|extremely|so)\s+([a-z][a-z-]*)\b/gi;
  let match;
  while ((match = intensifierRe.exec(text))) {
    const key = (match[2] + " " + match[3]).toLowerCase();
    const fix = INTENSIFIER_FIXES[key];
    if (!fix || inSpans(quotes, match.index)) continue;
    add("intensifier", match.index, match.index + match[0].length, { replacement: matchCase(match[0], fix) });
  }

  // Dialogue punctuation: “Hello.” she said -> “Hello,” she said, and
  // “Hello,” She said -> “Hello,” she said.
  const TAG_VERBS = "said|asked|whispered|replied|shouted|called|muttered|added|answered|murmured|cried|yelled|snapped|told|began|continued|admitted|explained";
  const periodTag = new RegExp("\\.([”\"])(\\s+)(he|she|they|I|we|you|it|[A-Z][a-z]+)\\s+(" + TAG_VERBS + ")\\b", "g");
  while ((match = periodTag.exec(text))) {
    const speaker = match[3];
    if (/^(He|She|They|We|You|It)$/.test(speaker)) continue; // capital pronoun after a full stop starts a new sentence
    add("dialoguePunct", match.index, match.index + 2, { title: "Dialogue: full stop before the tag", replacement: "," + match[1] });
  }
  const capitalTag = new RegExp("([,?!])([”\"])(\\s+)(He|She|They|We|You)\\s+(" + TAG_VERBS + ")\\b", "g");
  while ((match = capitalTag.exec(text))) {
    const start = match.index + match[1].length + match[2].length + match[3].length;
    if (match[1] !== ",") continue; // after ? or ! a capital can be a new sentence only rarely; leave it
    add("dialoguePunct", start, start + match[4].length, { title: "Dialogue: capital after the comma", replacement: match[4].toLowerCase() });
  }

  // Usage slips, with the corrected form as a one-click fix.
  for (const [pattern, fix] of USAGE_SLIPS) {
    pattern.lastIndex = 0;
    let slip;
    while ((slip = pattern.exec(text))) {
      const replacement = matchCase(slip[0], fix(slip).toLowerCase());
      add("usage", slip.index, slip.index + slip[0].length, { title: "Usage: “" + slip[0] + "”", replacement });
    }
  }

  // Filter words.
  FILTER_RE.lastIndex = 0;
  while ((match = FILTER_RE.exec(text))) {
    if (FILTER_SUBJECT_STOP.has(match[1]) || inSpans(quotes, match.index)) continue;
    const verbStart = match.index + match[0].indexOf(match[2], match[1].length);
    add("filter", verbStart, verbStart + match[2].length);
  }

  // Dialogue tags: adverbs after the tag, and showy tags.
  const tagAdverb = new RegExp("[”\"]\\s*,?\\s*(?:(?:he|she|they|I|we|you|[A-Z][a-z]+)\\s+)?(?:" + DIALOGUE_VERBS + ")\\s+([a-z]+ly)\\b", "g");
  while ((match = tagAdverb.exec(text))) {
    if (!isAdverb(match[1])) continue;
    const start = match.index + match[0].lastIndexOf(match[1]);
    add("adverbTag", start, start + match[1].length);
  }
  const bookism = new RegExp("[”\"]\\s*,?\\s*(?:(?:he|she|they|I|we|you|[A-Z][a-z]+)\\s+(" + BOOKISMS.join("|") + ")|(" + BOOKISMS.join("|") + ")\\s+(?:he|she|they|I|we|you|[A-Z][a-z]+))\\b", "g");
  while ((match = bookism.exec(text))) {
    const verb = match[1] || match[2];
    const start = match.index + match[0].lastIndexOf(verb);
    add("bookism", start, start + verb.length);
  }

  // Per-sentence checks: purple prose, stacked adjectives, adverb load.
  for (const sentence of sentences) {
    if (inSpans(quotes, sentence.start) && inSpans(quotes, sentence.end - 1)) continue;
    const words = [];
    WORD_RE.lastIndex = 0;
    let word;
    while ((word = WORD_RE.exec(sentence.text))) words.push({ text: word[0], start: sentence.start + word.index, end: sentence.start + word.index + word[0].length });
    if (words.length < 4) continue;
    const between = (a, b) => text.slice(a.end, b.start);

    // Runs of three or more adjectives joined by commas, "and" or spaces.
    let stacked = 0;
    for (let i = 0; i < words.length; i += 1) {
      if (!isAdjective(words[i].text)) continue;
      let j = i, count = 1;
      while (j + 1 < words.length) {
        const gap = between(words[j], words[j + 1]);
        const next = words[j + 1];
        if (/^\s*,?\s*$/.test(gap) && isAdjective(next.text)) { j += 1; count += 1; continue; }
        if (/^\s*,?\s*$/.test(gap) && next.text.toLowerCase() === "and" && j + 2 < words.length && isAdjective(words[j + 2].text) && /^\s+$/.test(between(next, words[j + 2]))) { j += 2; count += 1; continue; }
        break;
      }
      if (count >= 3 && j + 1 < words.length && /^\s+$/.test(between(words[j], words[j + 1]))) {
        add("stacked", words[i].start, words[j].end);
        stacked += 1;
      }
      i = j;
    }

    const adverbs = words.filter((w) => isAdverb(w.text));
    const purple = words.filter((w) => PURPLE_WORDS.has(w.text.toLowerCase()));
    const adjectives = words.filter((w) => isAdjective(w.text));
    const score = purple.length * 2 + adverbs.length + Math.max(0, adjectives.length - 2) + stacked * 2;
    if (purple.length >= 1 && score >= 6 && score / words.length >= 0.18) {
      add("purple", sentence.start, sentence.end, { detail: purple.map((w) => w.text).join(", ") });
    } else if (adverbs.length >= 3) {
      add("adverbs", sentence.start, sentence.end, { detail: adverbs.map((w) => w.text).join(", ") });
    }
  }

  // Three or more consecutive sentences in a paragraph opening with the same word.
  for (let i = 0; i < sentences.length;) {
    const first = (sentences[i].text.match(/[A-Za-z][A-Za-z'’]*/) || [""])[0].toLowerCase();
    let j = i + 1;
    while (j < sentences.length && first && !text.slice(sentences[j - 1].end, sentences[j].start).includes("\n") &&
      (sentences[j].text.match(/[A-Za-z][A-Za-z'’]*/) || [""])[0].toLowerCase() === first) j += 1;
    if (j - i >= 3 && !/^[“"]/.test(sentences[i].text)) {
      issues.push({
        kind: "openings", title: STYLE_KINDS.openings.label, tip: STYLE_KINDS.openings.tip,
        sentence: text.slice(sentences[i].start, sentences[j - 1].end),
        start: sentences[i].start, end: sentences[j - 1].end,
        phrase: sentences[i].text.match(/[A-Za-z][A-Za-z'’]*/)[0], phrase_start: sentences[i].start, phrase_end: sentences[i].start + first.length,
        detail: (j - i) + " sentences start with “" + sentences[i].text.match(/[A-Za-z][A-Za-z'’]*/)[0] + "”",
      });
    }
    i = j;
  }

  // Echoes: a distinctive word repeated within the next ~25 words.
  const tokens = [];
  WORD_RE.lastIndex = 0;
  while ((match = WORD_RE.exec(text))) tokens.push({ word: match[0], lower: match[0].toLowerCase(), start: match.index });
  const lastSeen = new Map();
  const echoed = new Set();
  tokens.forEach((token, position) => {
    const key = token.lower.replace(/[’']s$/, "");
    if (key.length < 5 || ECHO_STOP.has(key) || /^[A-Z]/.test(token.word)) {
      return;
    }
    if (inSpans(quotes, token.start)) return;
    const previous = lastSeen.get(key);
    lastSeen.set(key, position);
    if (previous === undefined || position - previous > 25 || echoed.has(key + ":" + previous)) return;
    echoed.add(key + ":" + position);
    add("echo", token.start, token.start + token.word.length, { title: "Echo: “" + token.word + "”", detail: "also used " + (position - previous) + " words earlier" });
  });

  // Typos: doubled words ("the the"), stray spaces, unclosed quotations.
  const repeatRe = /\b([A-Za-z]+)(\s+)\1\b/gi;
  while ((match = repeatRe.exec(text))) {
    const word = match[1].toLowerCase();
    if (["had", "that", "is", "do", "very", "really", "no", "bye", "so", "knock", "tut", "ha", "go", "far", "long", "on", "over", "again", "round", "out", "pretty", "boom", "bang"].includes(word) || match[2].includes("\n")) continue;
    add("repeat", match.index, match.index + match[0].length, { replacement: match[1] });
  }
  const spacingRe = /[^\S\n]{2,}(?=\S)|[^\S\n]+(?=[,.;:!?](?:\s|$))/g;
  while ((match = spacingRe.exec(text))) {
    if (match.index === 0 || text[match.index - 1] === "\n") continue;
    const before = text.slice(Math.max(0, match.index - 12), match.index).match(/\S+$/);
    const startAt = before ? match.index - before[0].length : match.index;
    const after = text.slice(match.index + match[0].length).match(/^\S+/);
    const endAt = match.index + match[0].length + (after ? after[0].length : 0);
    const fixed = text.slice(startAt, match.index) + (/^[,.;:!?]/.test(text.slice(match.index + match[0].length)) ? "" : " ") + text.slice(match.index + match[0].length, endAt);
    add("spacing", startAt, endAt, { replacement: fixed });
  }
  let paragraphStart = 0;
  for (const paragraph of text.split("\n")) {
    const opens = (paragraph.match(/“/g) || []).length, closes = (paragraph.match(/”/g) || []).length;
    const straight = (paragraph.match(/"/g) || []).length;
    const next = text.slice(paragraphStart + paragraph.length + 1).trimStart();
    const continues = /^[“"]/.test(next); // multi-paragraph speech reopens on the next line
    if ((opens > closes || straight % 2 === 1) && !continues) {
      const at = paragraph.lastIndexOf(opens > closes ? "“" : "\"");
      add("quote", paragraphStart + at, paragraphStart + Math.min(paragraph.length, at + 24));
    }
    paragraphStart += paragraph.length + 1;
  }

  // Name spelling: two capitalised names one or two letters apart.
  const names = new Map();
  for (const token of tokens) {
    if (!/^[A-Z][a-z]{3,}$/.test(token.word)) continue;
    const before = text.slice(Math.max(0, token.start - 3), token.start);
    if (!before || /[.!?“"]\s*$|^\s*$/.test(before) || /\n\s*$/.test(before)) continue; // sentence starts are ambiguous
    const entry = names.get(token.word) || { count: 0, positions: [] };
    entry.count += 1;
    entry.positions.push(token.start);
    names.set(token.word, entry);
  }
  const nameList = [...names.keys()];
  const reported = new Set();
  for (let i = 0; i < nameList.length; i += 1) {
    for (let j = i + 1; j < nameList.length; j += 1) {
      const a = nameList[i], b = nameList[j];
      if (Math.abs(a.length - b.length) > 1 || a.slice(0, 2) !== b.slice(0, 2)) continue;
      if (a + "s" === b || b + "s" === a) continue;
      const limit = Math.min(a.length, b.length) >= 8 ? 2 : 1;
      if (editDistance(a, b, limit) > limit) continue;
      const [common, rare] = names.get(a).count >= names.get(b).count ? [a, b] : [b, a];
      if (names.get(common).count < 2 || reported.has(rare)) continue;
      reported.add(rare);
      const at = names.get(rare).positions[0];
      add("nameVariant", at, at + rare.length, { title: "Name spelling: “" + rare + "”", detail: "“" + common + "” appears " + names.get(common).count + "×, “" + rare + "” " + names.get(rare).count + "×", replacement: common });
    }
  }

  // The writer's own watch words ("just", "that", "suddenly"), as words or
  // short phrases, matched whole and in any case.
  const watch = normaliseWatchWords(options.watchWords);
  if (watch.length) {
    const watchRe = new RegExp("(?<![A-Za-z0-9'’])(?:" + watch.slice().sort((a, b) => b.length - a.length).map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+")).join("|") + ")(?![A-Za-z0-9'’])", "gi");
    let watchMatch;
    while ((watchMatch = watchRe.exec(text))) {
      add("watch", watchMatch.index, watchMatch.index + watchMatch[0].length, { title: "Watch word: “" + watchMatch[0] + "”", removable: true });
    }
  }

  issues.sort((a, b) => a.phrase_start - b.phrase_start || a.kind.localeCompare(b.kind));
  return issues.slice(0, limit);
}

function editDistance(a, b, limit) {
  const previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    const current = [i];
    let best = i;
    for (let j = 1; j <= b.length; j += 1) {
      current[j] = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      best = Math.min(best, current[j]);
    }
    if (best > limit) return limit + 1;
    previous.splice(0, previous.length, ...current);
  }
  return previous[b.length];
}

// "just, that ,Suddenly,,just" -> ["just", "that", "suddenly"]
export function normaliseWatchWords(value) {
  const list = Array.isArray(value) ? value : String(value || "").split(/[,\n;]+/);
  const seen = new Set();
  const words = [];
  for (const item of list) {
    const word = String(item || "").trim().toLowerCase().replace(/\s+/g, " ");
    if (!word || word.length > 40 || !/[a-z]/.test(word) || seen.has(word)) continue;
    seen.add(word);
    words.push(word);
  }
  return words.slice(0, 60);
}

export function styleSummary(issues) {
  const counts = {};
  for (const item of issues || []) counts[item.kind] = (counts[item.kind] || 0) + 1;
  return counts;
}
