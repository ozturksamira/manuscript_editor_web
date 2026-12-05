// Magnolia Margin writing tools: pure text functions used by the editor.
// Nothing here rewrites prose on its own; every function returns suggestions
// or a list of edits that the writer previews and accepts.

const WORD_RE = /[A-Za-z](?:[A-Za-z'’-]*[A-Za-z])?/g;

// ------------------------------------------------------------ verb helpers

const IRREGULAR_PAST = {
  arise: "arose", awake: "awoke", be: "was", bear: "bore", beat: "beat", become: "became", begin: "began",
  bend: "bent", bet: "bet", bind: "bound", bite: "bit", bleed: "bled", blow: "blew", break: "broke",
  breed: "bred", bring: "brought", build: "built", burn: "burnt", buy: "bought", catch: "caught",
  choose: "chose", cling: "clung", come: "came", creep: "crept", deal: "dealt", dig: "dug", do: "did",
  draw: "drew", dream: "dreamt", drink: "drank", drive: "drove", eat: "ate", fall: "fell", feed: "fed",
  feel: "felt", fight: "fought", find: "found", flee: "fled", fling: "flung", fly: "flew", forbid: "forbade",
  forget: "forgot", forgive: "forgave", freeze: "froze", get: "got", give: "gave", go: "went", grind: "ground",
  grow: "grew", hang: "hung", have: "had", hear: "heard", hide: "hid", hold: "held", keep: "kept",
  kneel: "knelt", know: "knew", lay: "laid", lead: "led", leap: "leapt", leave: "left", lend: "lent",
  lie: "lay", light: "lit", lose: "lost", make: "made", mean: "meant", meet: "met", pay: "paid",
  ride: "rode", ring: "rang", rise: "rose", run: "ran", say: "said", see: "saw", seek: "sought",
  sell: "sold", send: "sent", shake: "shook", shine: "shone", shoot: "shot", shrink: "shrank",
  sing: "sang", sink: "sank", sit: "sat", sleep: "slept", slide: "slid", sling: "slung", speak: "spoke",
  spend: "spent", spin: "spun", spring: "sprang", stand: "stood", steal: "stole", stick: "stuck",
  sting: "stung", stink: "stank", stride: "strode", strike: "struck", swear: "swore", sweep: "swept",
  swim: "swam", swing: "swung", take: "took", teach: "taught", tear: "tore", tell: "told", think: "thought",
  throw: "threw", understand: "understood", wake: "woke", wear: "wore", weep: "wept", win: "won",
  wind: "wound", write: "wrote",
};
const IRREGULAR_PARTICIPLE = {
  arise: "arisen", awake: "awoken", be: "been", bear: "borne", beat: "beaten", become: "become", begin: "begun",
  bite: "bitten", blow: "blown", break: "broken", choose: "chosen", come: "come", do: "done", draw: "drawn",
  drink: "drunk", drive: "driven", eat: "eaten", fall: "fallen", fly: "flown", forbid: "forbidden",
  forget: "forgotten", forgive: "forgiven", freeze: "frozen", get: "gotten", give: "given", go: "gone",
  grow: "grown", hide: "hidden", know: "known", lie: "lain", ride: "ridden", ring: "rung", rise: "risen",
  run: "run", see: "seen", shake: "shaken", show: "shown", shrink: "shrunk", sing: "sung", sink: "sunk",
  speak: "spoken", spring: "sprung", steal: "stolen", stride: "stridden", strike: "struck", swear: "sworn",
  swim: "swum", take: "taken", tear: "torn", throw: "thrown", wake: "woken", wear: "worn", write: "written",
};
// Forms that are identical in base, past and participle are left alone by the
// tense converter because their tense cannot be told from the word itself.
const INVARIANT = new Set(["bet", "burst", "cast", "cost", "cut", "hit", "hurt", "let", "put", "quit", "read", "set", "shed", "shut", "split", "spread", "thrust", "upset"]);

const PAST_TO_BASE = {};
const PARTICIPLE_TO_BASE = {};
for (const [base, past] of Object.entries(IRREGULAR_PAST)) if (!PAST_TO_BASE[past]) PAST_TO_BASE[past] = base;
for (const [base, participle] of Object.entries(IRREGULAR_PARTICIPLE)) if (!PARTICIPLE_TO_BASE[participle]) PARTICIPLE_TO_BASE[participle] = base;
// Participles that equal the irregular past (caught, built, found…).
for (const [base, past] of Object.entries(IRREGULAR_PAST)) if (!IRREGULAR_PARTICIPLE[base] && !PARTICIPLE_TO_BASE[past]) PARTICIPLE_TO_BASE[past] = base;
// "was" is handled as an auxiliary. "lay", "found", "wound", "ground", "bore"
// and "lit" are also present-tense verbs or adjectives, so they are left alone.
for (const ambiguous of ["was", "lay", "found", "wound", "ground", "bore", "lit"]) delete PAST_TO_BASE[ambiguous];

const VOWELS = "aeiou";
function isVowel(ch) { return VOWELS.includes(ch); }
function vowelGroups(word) { return (word.match(/[aeiouy]+/g) || []).length; }

// Regular past ("walked", "smiled", "stopped", "cried") to base form.
export function regularPastToBase(word) {
  const w = word.toLowerCase();
  if (!w.endsWith("ed") || w.length < 4) return null;
  if (w.endsWith("ied") && w.length > 4) return w.slice(0, -3) + "y";
  if (w.endsWith("eed") && w.length <= 6) return w.slice(0, -1);
  let base = w.slice(0, -2);
  const last = base[base.length - 1];
  const prev = base[base.length - 2];
  if (last === prev && !"lsfz".includes(last) && !isVowel(last) && base.length > 3) return base.slice(0, -1);
  if (/[vcu]$/.test(base) || /(?:rg|dg|lg)$/.test(base) || (base.endsWith("ang") && base.length > 4)) return base + "e";
  if (base.length <= 2) return base + "e";
  if (/[aeiou]s$/.test(base)) return base + "e"; // raised, closed, used
  // Single-syllable consonant-vowel-consonant stems take a silent e: smiled, hated, named.
  if (vowelGroups(base) === 1 && !isVowel(last) && !"wxy".includes(last) && isVowel(prev) && base.length >= 3 && !isVowel(base[base.length - 3])) return base + "e";
  return base;
}

export function pastToBase(word) {
  const w = word.toLowerCase();
  if (PAST_TO_BASE[w]) return PAST_TO_BASE[w];
  return regularPastToBase(w);
}

export function participleToBase(word) {
  const w = word.toLowerCase();
  if (PARTICIPLE_TO_BASE[w]) return PARTICIPLE_TO_BASE[w];
  return regularPastToBase(w);
}

export function thirdPerson(base) {
  const w = base.toLowerCase();
  if (w === "have") return "has";
  if (w === "be") return "is";
  if (w === "do") return "does";
  if (w === "go") return "goes";
  if (/(?:s|sh|ch|x|z|o)$/.test(w)) return w + "es";
  if (/[^aeiou]y$/.test(w)) return w.slice(0, -1) + "ies";
  return w + "s";
}

export function thirdPersonToBase(word) {
  const w = word.toLowerCase();
  if (w === "has") return "have";
  if (w === "is") return "be";
  if (w === "does") return "do";
  if (w === "goes") return "go";
  if (w.endsWith("ies") && w.length > 4) return w.slice(0, -3) + "y";
  if (/(?:sses|shes|ches|xes|zes|oes)$/.test(w)) return w.slice(0, -2);
  if (w.endsWith("ss") || w.endsWith("us") || w.endsWith("is")) return null;
  if (w.endsWith("s") && w.length > 2) return w.slice(0, -1);
  return null;
}

export function baseToPast(base) {
  const w = base.toLowerCase();
  if (IRREGULAR_PAST[w]) return IRREGULAR_PAST[w];
  if (INVARIANT.has(w)) return w;
  if (w.endsWith("e")) return w + "d";
  if (/[^aeiou]y$/.test(w)) return w.slice(0, -1) + "ied";
  const last = w[w.length - 1];
  if (vowelGroups(w) === 1 && w.length >= 3 && !isVowel(last) && !"wxy".includes(last) && isVowel(w[w.length - 2]) && !isVowel(w[w.length - 3])) return w + last + "ed";
  return w + "ed";
}

function matchCase(original, replacement) {
  if (!replacement) return replacement;
  if (original === original.toUpperCase() && original.length > 1 && original !== "I") return replacement.toUpperCase();
  if (/^[A-Z]/.test(original)) return replacement[0].toUpperCase() + replacement.slice(1);
  return replacement;
}

// -------------------------------------------------------------- tokenizing

// Split text into words, tracking whether each word sits inside dialogue so
// that narration can be converted without rewriting what characters say.
export function tokenize(text) {
  const tokens = [];
  let inQuote = false;
  let lastIndex = 0;
  const value = String(text || "");
  const scanQuotes = (from, to) => {
    for (let i = from; i < to; i++) {
      const ch = value[i];
      if (ch === "“") inQuote = true;
      else if (ch === "”") inQuote = false;
      else if (ch === '"') inQuote = !inQuote;
    }
  };
  WORD_RE.lastIndex = 0;
  for (const match of value.matchAll(WORD_RE)) {
    scanQuotes(lastIndex, match.index);
    const gap = value.slice(lastIndex, match.index);
    tokens.push({
      text: match[0],
      lower: match[0].toLowerCase().replace(/’/g, "'"),
      start: match.index,
      end: match.index + match[0].length,
      inQuote,
      clauseBreak: /[.!?;:,—–()"“”\n]/.test(gap) || tokens.length === 0,
      sentenceStart: tokens.length === 0 || /[.!?]["”’)]*\s*$|^\s*\n|[“"]\s*$/.test(gap) || /\n/.test(gap),
    });
    lastIndex = match.index + match[0].length;
  }
  return tokens;
}

const SKIPPABLE = new Set(["not", "never", "also", "just", "still", "then", "always", "often", "already", "only", "even", "almost", "nearly", "finally", "suddenly", "quickly", "slowly", "quietly", "really", "simply", "once", "soon", "now", "all", "both", "too", "ever", "sometimes", "usually", "rarely", "barely", "hardly"]);
const NON_VERBS = new Set(["the", "a", "an", "and", "but", "or", "so", "to", "of", "in", "on", "at", "by", "for", "with", "from", "that", "this", "who", "which", "what", "when", "where", "if", "as", "than", "because", "very", "it", "he", "she", "they", "we", "you", "i", "me", "him", "her", "them", "us", "my", "his", "their", "our", "your", "its", "there", "here", "no", "yes", "too", "much", "more", "most", "some", "any", "each", "every", "own", "same", "such", "well", "back", "away", "up", "down", "out", "off", "over", "into", "onto", "upon", "about", "after", "before", "again"]);
const IRREGULAR_PLURALS = new Set(["children", "people", "men", "women", "mice", "feet", "teeth", "geese", "police", "cattle", "oxen"]);
const CLAUSE_OPENERS = new Set(["and", "but", "or", "so", "yet", "when", "while", "as", "because", "then", "until", "before", "after", "if", "since", "though", "although", "where", "once", "whenever", "unless"]);
const AUXILIARIES = new Set(["had", "has", "have", "having", "was", "were", "is", "are", "am", "be", "been", "being", "did", "do", "does", "will", "would", "could", "can", "should", "shall", "might", "may", "must", "to", "hadn't", "hasn't", "haven't", "wasn't", "weren't", "isn't", "aren't", "didn't", "don't", "doesn't", "won't", "wouldn't", "couldn't", "can't", "shouldn't", "mustn't", "i'd", "she'd", "he'd", "they'd", "we'd", "you'd"]);
const NOUN_DETERMINERS = new Set(["the", "a", "an", "his", "her", "my", "their", "our", "its", "your", "this", "that", "these", "those", "every", "each"]);
const SUBJECTS = { i: "1s", you: "2", we: "1p", they: "3p", he: "3s", she: "3s", it: "3s" };

function isSkippable(token) {
  return SKIPPABLE.has(token.lower) || (token.lower.endsWith("ly") && token.lower.length > 4 && !["fly", "reply", "apply", "rely", "supply", "ally"].includes(token.lower));
}

// Find the subject governing the verb at tokens[index]: a pronoun or a
// capitalised name directly before it (adverbs like "never" may sit between).
function subjectFor(tokens, index) {
  let j = index - 1;
  while (j >= 0 && index - j <= 3 && isSkippable(tokens[j]) && !tokens[j + 1].clauseBreak) j--;
  if (j < 0) return null;
  const candidate = tokens[j];
  // A clause break between subject and verb means they are not linked.
  for (let k = j + 1; k <= index; k++) if (tokens[k].clauseBreak) return null;
  if (SUBJECTS[candidate.lower]) return { person: SUBJECTS[candidate.lower], token: candidate, index: j };
  if (/^[A-Z][a-z]/.test(candidate.text) && !candidate.sentenceStart && !NON_VERBS.has(candidate.lower)) return { person: "3s", token: candidate, index: j };
  if (/^[A-Z][a-z]/.test(candidate.text) && candidate.sentenceStart && !NON_VERBS.has(candidate.lower) && !SKIPPABLE.has(candidate.lower)) return { person: "3s", token: candidate, index: j, weak: true };
  // A noun phrase: determiner + noun, or determiner + adjective + noun
  // ("the porter said", "The tired clerk closed").
  if (!NON_VERBS.has(candidate.lower) && !candidate.clauseBreak) {
    for (const back of [1, 2]) {
      const det = tokens[j - back];
      if (!det || !NOUN_DETERMINERS.has(det.lower)) continue;
      // The noun phrase must open a clause ("When the porter said…"), not sit
      // in object position after a verb or preposition ("opened the box…").
      const beforeDet = tokens[j - back - 1];
      if (!(det.clauseBreak || det.sentenceStart || (beforeDet && CLAUSE_OPENERS.has(beforeDet.lower)))) continue;
      if (back === 2 && /[^s]s$/.test(candidate.lower) && !IRREGULAR_PLURALS.has(candidate.lower)) continue;
      let linked = true;
      for (let k = j - back + 1; k <= j; k++) if (tokens[k].clauseBreak || NON_VERBS.has(tokens[k].lower) || /(?:ed|ing)$/.test(tokens[k].lower) && k === j) linked = false;
      if (!linked) continue;
      const plural = IRREGULAR_PLURALS.has(candidate.lower) || (/[^s']s$/.test(candidate.lower) && !/(?:ss|us|is)$/.test(candidate.lower));
      return { person: plural ? "3p" : "3s", token: candidate, index: j, noun: true };
    }
  }
  return null;
}

// ------------------------------------------------------------ tense change

// Returns [{start, end, from, to}] edits converting narration between past
// and present simple. Dialogue inside quotation marks is left untouched.
export function convertTense(text, direction) {
  const tokens = tokenize(text);
  const edits = [];
  const toPresent = direction === "past-to-present";
  const auxPresent = { was: { "1s": "am", "3s": "is", default: "is" }, were: { default: "are", "3s": "is" }, had: { "3s": "has", default: "have" }, did: { "3s": "does", default: "do" } };
  const auxPast = { am: "was", is: "was", are: "were", has: "had", have: "had", does: "did", do: "did", will: "would", can: "could", "won't": "wouldn't", "can't": "couldn't", "isn't": "wasn't", "aren't": "weren't", "doesn't": "didn't", "don't": "didn't", "hasn't": "hadn't", "haven't": "hadn't", "i'm": "I was" };
  const auxPresentContractions = { "wasn't": { "3s": "isn't", "1s": "am not", default: "isn't" }, "weren't": { default: "aren't" }, "didn't": { "3s": "doesn't", default: "don't" }, "hadn't": { "3s": "hasn't", default: "haven't" }, "couldn't": { default: "can't" }, "wouldn't": { default: "won't" } };
  // The person of the last verb converted in this sentence, so coordinated
  // verbs ("walked to the door and opened it") share its subject.
  let sentencePerson = null;

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token.sentenceStart) sentencePerson = null;
    if (token.inQuote) continue;
    let auxIndex = i - 1;
    while (auxIndex >= 0 && isSkippable(tokens[auxIndex]) && !tokens[auxIndex + 1].clauseBreak) auxIndex--;
    const afterAuxiliary = auxIndex >= 0 && auxIndex < i && !tokens[auxIndex + 1].clauseBreak && AUXILIARIES.has(tokens[auxIndex].lower);
    if (afterAuxiliary) continue; // "had already left", "would wait", "to walk"
    const subject = subjectFor(tokens, i);
    let person = subject ? subject.person : null;
    let coordinated = false;
    if (!person && sentencePerson && i >= 1 && tokens[i - 1].lower === "and" && !token.clauseBreak) {
      const lower = token.lower;
      const looksPast = toPresent ? (PAST_TO_BASE[lower] || (lower.endsWith("ed") && lower.length > 4)) : (sentencePerson === "3s" && thirdPersonToBase(lower) && !NON_VERBS.has(lower));
      if (looksPast) { person = sentencePerson; coordinated = true; }
    }
    let replacement = null;

    if (toPresent) {
      if (auxPresent[token.lower]) {
        const table = auxPresent[token.lower];
        if (person || token.lower === "was" || token.lower === "were") replacement = table[person] || table.default;
        if (token.lower === "were" && person === "1s") replacement = null; // subjunctive "if I were"
        if (token.lower === "were" && person === "3s" && !subject) replacement = null;
        if (token.lower === "was" && person && person !== "1s" && person !== "3s") replacement = "are";
      } else if (auxPresentContractions[token.lower] && person) {
        const table = auxPresentContractions[token.lower];
        replacement = table[person] || table.default;
      } else if (token.lower === "could" && person) {
        replacement = "can";
      } else if (token.lower === "would" && person) {
        replacement = null; // "would" is often conditional; leave it
      } else if (person && !NON_VERBS.has(token.lower) && !INVARIANT.has(token.lower)) {
        const base = PAST_TO_BASE[token.lower] || (token.lower.endsWith("ed") ? regularPastToBase(token.lower) : null);
        if (base && !(subject && subject.weak && !PAST_TO_BASE[token.lower] && !token.lower.endsWith("ed"))) {
          replacement = person === "3s" ? thirdPerson(base) : base;
        }
      }
    } else {
      if (auxPast[token.lower] && (person || ["am", "is", "are"].includes(token.lower))) {
        replacement = auxPast[token.lower];
        if (token.lower === "are" && person === "3s") replacement = "was";
      } else if (person && !NON_VERBS.has(token.lower) && !INVARIANT.has(token.lower) && !SKIPPABLE.has(token.lower)) {
        if (person === "3s") {
          const base = thirdPersonToBase(token.lower);
          if (base && !(subject && subject.weak && !IRREGULAR_PAST[base])) replacement = baseToPast(base);
        } else if (!/(?:ed|ing|s)$/.test(token.lower) && ((subject && !subject.weak) || coordinated) && !(subject && subject.noun && !IRREGULAR_PAST[token.lower] && /(?:er|est)$/.test(token.lower))) {
          replacement = baseToPast(token.lower);
        }
      }
    }

    if (replacement && replacement.toLowerCase() !== token.lower) {
      edits.push({ start: token.start, end: token.end, from: token.text, to: matchCase(token.text, replacement) });
    }
    if (replacement && person) sentencePerson = person;
  }
  return edits;
}

// -------------------------------------------------------------- POV change

const FIRST_TO_THIRD = {
  she: { i: "she", me: "her", my: "her", mine: "hers", myself: "herself", "i'm": "she's", "i've": "she's", "i'll": "she'll", "i'd": "she'd" },
  he: { i: "he", me: "him", my: "his", mine: "his", myself: "himself", "i'm": "he's", "i've": "he's", "i'll": "he'll", "i'd": "he'd" },
  they: { i: "they", me: "them", my: "their", mine: "theirs", myself: "themself", "i'm": "they're", "i've": "they've", "i'll": "they'll", "i'd": "they'd" },
};
const THIRD_TO_FIRST = {
  she: { she: "I", hers: "mine", herself: "myself", "she's": "I'm", "she'll": "I'll", "she'd": "I'd" },
  he: { he: "I", him: "me", his: "my", himself: "myself", "he's": "I'm", "he'll": "I'll", "he'd": "I'd" },
};

// Convert narration between first and third person. `pronoun` picks the third
// person set (she/he/they). Dialogue is left untouched. Verb agreement is
// adjusted directly after the subject ("I am" → "she is", "she walks" → "I walk").
export function convertPov(text, direction, pronoun) {
  const tokens = tokenize(text);
  const edits = [];
  const set = pronoun === "he" ? "he" : pronoun === "they" ? "they" : "she";
  const toThird = direction === "first-to-third";
  const map = toThird ? FIRST_TO_THIRD[set] : THIRD_TO_FIRST[set === "they" ? "she" : set];
  const agreeFirstToThird = set === "they"
    ? { am: "are", was: "were", "wasn't": "weren't", "i'm": "they're" }
    : { am: "is", have: "has", do: "does", "don't": "doesn't", "haven't": "hasn't" };
  const agreeThirdToFirst = { is: "am", has: "have", does: "do", "doesn't": "don't", "hasn't": "haven't", "isn't": "am not" };

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token.inQuote) continue;
    let replacement = map[token.lower];
    if (!toThird && token.lower === "her") {
      // "her" is either object (me) or possessive (my): look at the next word.
      const next = tokens[i + 1];
      const gap = next ? text.slice(token.end, next.start) : ".";
      const possessive = next && /^\s+$/.test(gap) && !NON_VERBS.has(next.lower) && !/^(?:and|but|or|as|than|again|too)$/.test(next.lower);
      replacement = possessive ? "my" : "me";
    }
    if (replacement) {
      const sentenceCase = token.sentenceStart || replacement === "I" || replacement.startsWith("I'");
      let to = replacement;
      if (/^I\b|^I'/.test(replacement)) to = replacement;
      else to = sentenceCase && /^[A-Z]/.test(token.text) ? replacement[0].toUpperCase() + replacement.slice(1) : (/^[A-Z]/.test(token.text) && token.text !== "I" ? replacement[0].toUpperCase() + replacement.slice(1) : replacement);
      if (token.text === "I" && token.sentenceStart) to = to[0].toUpperCase() + to.slice(1);
      if (to !== token.text) edits.push({ start: token.start, end: token.end, from: token.text, to });
      // Verb agreement for the word after a subject pronoun.
      const isSubject = toThird ? token.lower === "i" : token.lower === set;
      if (isSubject) {
        let j = i + 1;
        while (j < tokens.length && isSkippable(tokens[j]) && !tokens[j].clauseBreak) j++;
        const verb = tokens[j];
        if (verb && !verb.clauseBreak && !verb.inQuote) {
          let agreed = null;
          if (toThird) {
            agreed = agreeFirstToThird[verb.lower] || null;
            if (!agreed && set !== "they" && !NON_VERBS.has(verb.lower) && !INVARIANT.has(verb.lower) && !/(?:ed|s|ing|n't)$/.test(verb.lower) && !["can", "could", "will", "would", "shall", "should", "may", "might", "must", "had", "was", "did"].includes(verb.lower) && !PAST_TO_BASE[verb.lower]) {
              agreed = thirdPerson(verb.lower);
            }
          } else {
            agreed = agreeThirdToFirst[verb.lower] || null;
            if (!agreed && verb.lower.endsWith("s") && !["was", "has", "does", "is"].includes(verb.lower)) agreed = thirdPersonToBase(verb.lower);
          }
          if (agreed && agreed !== verb.lower) edits.push({ start: verb.start, end: verb.end, from: verb.text, to: matchCase(verb.text, agreed) });
        }
      }
    }
  }
  edits.sort((a, b) => a.start - b.start);
  return edits;
}

export function applyEdits(text, edits) {
  let output = String(text || "");
  for (const edit of [...edits].sort((a, b) => b.start - a.start)) {
    output = output.slice(0, edit.start) + edit.to + output.slice(edit.end);
  }
  return output;
}

// --------------------------------------------------- passive voice helper

const OBJECT_TO_SUBJECT = { me: "I", him: "he", her: "she", us: "we", them: "they", you: "you", it: "it" };
const SUBJECT_TO_OBJECT = { i: "me", he: "him", she: "her", we: "us", they: "them", you: "you", it: "it" };
const DETERMINERS = new Set(["the", "a", "an", "this", "that", "these", "those", "his", "her", "my", "our", "their", "its", "your", "some", "every", "each", "no", "one", "two", "three", "several", "many", "all"]);

const PASSIVE_RE = /^(?<lead>\s*(?:(?:and|but|then|so|yet)\s+)?)(?<subject>[^,;:]+?)\s+(?<aux>was|were|is|are|am|got|gets|get|has been|have been|had been|will be|would be)\s+(?<adv>(?:[a-z]+ly\s+)?)(?<participle>[A-Za-z]+)\s+by\s+(?<agent>[^,.;:!?]+?)(?<tail>\s*(?:[,.;:!?—–]|\s+(?:as|when|while|before|after|because|until|since|in|on|at|during|with|every|each|last|next|yesterday|today|tonight|tomorrow|again|once|twice|later|soon|from|to|into|across|through|under|over|near|around|behind|beside|without|for)\b).*)?$/i;

function isPluralAgent(agent) {
  const lower = agent.toLowerCase().trim();
  if (["they", "we", "you", "i", "them", "us", "me"].includes(lower)) return true;
  if (/\band\b/.test(lower)) return true;
  const last = lower.split(/\s+/).pop() || "";
  return /[^s']s$/.test(last) && !/(?:ss|us|is)$/.test(last);
}

// Suggest an active-voice rewrite for a passive sentence. Returns
// { rewrite, agent, note } — rewrite is null when there is no explicit agent.
export function suggestActive(sentence) {
  const value = String(sentence || "").trim();
  const match = value.match(PASSIVE_RE);
  if (!match) {
    const verb = value.match(/\b(?:was|were|is|are|been|being|got|get)\s+(?:[a-z]+ly\s+)?([A-Za-z]+(?:ed|en|wn|t))\b/i);
    return {
      rewrite: null,
      agent: null,
      note: verb
        ? `Who ${pastFromParticiple(verb[1])} it? Name the person or thing doing the action and make them the subject of the sentence.`
        : "Name who performs the action and make them the subject of the sentence.",
    };
  }
  const { lead, subject, aux, adv, participle, agent } = match.groups;
  const tail = match.groups.tail || ".";
  const base = participleToBase(participle);
  if (!base) return { rewrite: null, agent: null, note: "Try naming who performs the action and leading with them." };
  const plural = isPluralAgent(agent);
  const auxLower = aux.toLowerCase();
  let verb;
  if (["was", "were", "got"].includes(auxLower)) verb = pastFromParticiple(participle);
  else if (["is", "are", "am", "gets", "get"].includes(auxLower)) verb = plural ? base : thirdPerson(base);
  else if (auxLower === "has been" || auxLower === "have been") verb = (plural ? "have " : "has ") + participle.toLowerCase();
  else if (auxLower === "had been") verb = "had " + participle.toLowerCase();
  else if (auxLower === "will be") verb = "will " + base;
  else if (auxLower === "would be") verb = "would " + base;
  else verb = pastFromParticiple(participle);

  const agentWords = agent.trim();
  const agentLower = agentWords.toLowerCase();
  let newSubject = OBJECT_TO_SUBJECT[agentLower] || agentWords;
  newSubject = newSubject === "I" ? "I" : newSubject[0].toUpperCase() + newSubject.slice(1);
  const subjectWords = subject.trim();
  const subjectLower = subjectWords.toLowerCase();
  let newObject = SUBJECT_TO_OBJECT[subjectLower] || subjectWords;
  const firstWord = subjectWords.split(/\s+/)[0].toLowerCase();
  if (!SUBJECT_TO_OBJECT[subjectLower] && DETERMINERS.has(firstWord)) newObject = newObject[0].toLowerCase() + newObject.slice(1);
  const leadText = lead ? lead.trim() : "";
  let rewrite = [leadText, newSubject, adv.trim(), verb, newObject].filter(Boolean).join(" ") + tail;
  if (leadText) rewrite = rewrite[0].toUpperCase() + rewrite.slice(1);
  return { rewrite, agent: newSubject, note: `Lead with “${newSubject}”, who performs the action.` };
}

function pastFromParticiple(participle) {
  const lower = participle.toLowerCase();
  const base = PARTICIPLE_TO_BASE[lower];
  if (base && IRREGULAR_PAST[base]) return IRREGULAR_PAST[base];
  return lower;
}

// --------------------------------------------------------- manuscript stats

function syllables(word) {
  const w = word.toLowerCase().replace(/[^a-z]/g, "");
  if (!w) return 0;
  if (w.length <= 3) return 1;
  const trimmed = w.replace(/(?:[^laeiouy]es|ed|[^laeiouy]e)$/, "").replace(/^y/, "");
  return Math.max(1, (trimmed.match(/[aeiouy]{1,2}/g) || []).length);
}

export function manuscriptStats(text) {
  const value = String(text || "");
  WORD_RE.lastIndex = 0;
  const words = value.match(WORD_RE) || [];
  const sentences = (value.match(/[^.!?\n]+(?:[.!?]+|$)/g) || []).map((s) => s.trim()).filter((s) => /[A-Za-z]/.test(s));
  const paragraphs = value.split(/\n+/).filter((p) => /[A-Za-z]/.test(p));
  const syllableCount = words.reduce((sum, word) => sum + syllables(word), 0);
  const sentenceLengths = sentences.map((s) => (s.match(WORD_RE) || []).length);
  const avgSentence = sentences.length ? words.length / sentences.length : 0;
  const flesch = words.length && sentences.length
    ? 206.835 - 1.015 * avgSentence - 84.6 * (syllableCount / words.length)
    : 0;
  let dialogueWords = 0;
  for (const token of tokenize(value)) if (token.inQuote) dialogueWords += 1;
  const longest = sentences.reduce((best, s, i) => (sentenceLengths[i] > best.words ? { text: s, words: sentenceLengths[i] } : best), { text: "", words: 0 });
  const unique = new Set(words.map((w) => w.toLowerCase()));
  return {
    words: words.length,
    sentences: sentences.length,
    paragraphs: paragraphs.length,
    characters: value.replace(/\s/g, "").length,
    avg_sentence_length: Math.round(avgSentence * 10) / 10,
    longest_sentence: longest,
    reading_minutes: Math.max(words.length ? 1 : 0, Math.round(words.length / 238)),
    speaking_minutes: Math.max(words.length ? 1 : 0, Math.round(words.length / 150)),
    flesch_reading_ease: Math.round(Math.max(0, Math.min(100, flesch))),
    dialogue_share: words.length ? Math.round((dialogueWords / words.length) * 100) : 0,
    lexical_variety: words.length ? Math.round((unique.size / words.length) * 100) : 0,
  };
}

export function readingEaseLabel(score) {
  if (score >= 90) return "Very easy";
  if (score >= 70) return "Easy";
  if (score >= 60) return "Plain English";
  if (score >= 50) return "Fairly difficult";
  if (score >= 30) return "Difficult";
  return "Very difficult";
}

// Short editorial guidance shown with each pacing finding.
export const PACING_TIPS = {
  "Too fast": "Several major beats land in quick succession. Consider giving the reader a reaction, a sensory detail or a consequence between them.",
  "Too slow": "This stretch has little forward movement. Consider trimming description, cutting repeated ideas or adding a change in stakes.",
  "Flat dynamics": "The sentences share one length and rhythm. Vary them: a short punch after a long line, a question, a fragment.",
  "Overlong sentence": "Readers can lose the thread in a sentence this long. Look for a natural break at “and”, “but”, “which” or a comma.",
};

export function pacingTip(reason) {
  const key = Object.keys(PACING_TIPS).find((prefix) => String(reason || "").startsWith(prefix));
  return key ? PACING_TIPS[key] : "";
}

// Phrases of three to five words the writer keeps reaching for ("a deep
// breath", "for a moment", "she couldn't help but"). Phrases never cross a
// sentence end, need at least one real content word, and a shorter phrase
// that only ever appears inside a longer repeated one is not listed twice.
const PHRASE_STOPWORDS = new Set(("a an the and but or nor so yet for of to in on at by with from up down out over into onto off about as than then that this these those it its it's is was were be been being am are " +
  "i me my we us our you your he him his she her they them their there here what which who whom when where why how not no do did does had has have " +
  "would could should will can may might must just very really too also only all any some one each every much more most such own same other " +
  "said says say asked like get got go went if while because though although").split(" "));

export function repeatedPhrases(text, { minCount = 3, limit = 15 } = {}) {
  const sentences = String(text || "").toLowerCase().replace(/[’‘]/g, "'").split(/[.!?…\n;:]+|["“”]|\s[—–-]\s|—/);
  const counts = new Map();
  for (const sentence of sentences) {
    const words = sentence.match(/[a-z]+(?:'[a-z]+)*/g) || [];
    for (let n = 3; n <= 5; n += 1) {
      for (let i = 0; i + n <= words.length; i += 1) {
        const gram = words.slice(i, i + n);
        if (!gram.some((word) => word.length >= 4 && !PHRASE_STOPWORDS.has(word))) continue;
        const key = gram.join(" ");
        counts.set(key, (counts.get(key) || 0) + 1);
      }
    }
  }
  const repeated = [...counts].filter(([, count]) => count >= minCount).map(([phrase, count]) => ({ phrase, count, size: phrase.split(" ").length }));
  // Drop a phrase that is only ever part of a longer listed one.
  const kept = repeated.filter((item) => !repeated.some((other) => other.size > item.size && other.count >= item.count && (" " + other.phrase + " ").includes(" " + item.phrase + " ")));
  return kept.sort((a, b) => b.count * b.size - a.count * a.size || a.phrase.localeCompare(b.phrase)).slice(0, limit).map(({ phrase, count }) => ({ phrase, count }));
}
