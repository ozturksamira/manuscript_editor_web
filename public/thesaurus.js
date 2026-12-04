// A compact, offline thesaurus tuned for fiction: the words writers lean on
// most, with alternatives that keep roughly the same meaning. Verbs are
// stored in their base form and re-inflected to match the word looked up
// ("looked" → "glanced", "looking" → "glancing").
import { pastToBase, participleToBase, thirdPersonToBase, baseToPast, thirdPerson } from "./writing-tools.js";

const VERBS = {
  look: "glance, gaze, peer, stare, study, watch, eye, scan, survey, observe",
  see: "notice, spot, glimpse, catch sight of, make out, spy, witness, observe",
  watch: "observe, regard, monitor, eye, follow, track, study",
  stare: "gaze, gape, glare, gawk, peer, fix on",
  glance: "glimpse, peek, peep, flick a look, dart a look",
  say: "reply, answer, remark, add, murmur, tell, state, mention, offer",
  tell: "inform, explain, recount, relate, confide, assure",
  ask: "inquire, question, query, wonder aloud, press",
  whisper: "murmur, breathe, mutter, hiss, mouth",
  shout: "yell, bellow, roar, holler, cry out, bark",
  scream: "shriek, screech, howl, wail, yell",
  walk: "stroll, stride, amble, wander, pace, march, trudge, saunter, tread",
  run: "sprint, dash, race, bolt, hurry, rush, charge, flee",
  go: "head, move, travel, proceed, set off",
  come: "arrive, approach, appear, turn up, draw near",
  move: "shift, stir, edge, step, budge, slide",
  turn: "spin, swivel, pivot, wheel, twist, rotate",
  smile: "grin, beam, smirk, simper",
  laugh: "chuckle, giggle, snicker, cackle, guffaw, chortle",
  cry: "weep, sob, wail, whimper, blubber",
  nod: "bob, dip, incline, agree, gesture",
  shrug: "lift a shoulder, roll a shoulder, dismiss",
  sigh: "exhale, breathe out, groan",
  grab: "seize, snatch, grasp, clutch, grip, take hold of",
  take: "seize, grasp, collect, accept, pick up, carry",
  hold: "grip, clasp, clutch, cradle, carry, keep",
  pull: "tug, drag, haul, yank, draw, heave",
  push: "shove, press, thrust, nudge, drive",
  put: "place, set, lay, rest, position, leave",
  get: "obtain, fetch, gain, receive, collect, acquire",
  give: "hand, pass, offer, present, provide",
  make: "create, build, craft, form, produce",
  think: "consider, believe, reckon, suppose, ponder, reflect",
  know: "realize, understand, recognize, be aware",
  feel: "sense, notice, experience, detect",
  want: "wish, long, crave, desire, yearn, need",
  start: "begin, commence, set about, launch into",
  begin: "start, commence, set about, embark on",
  stop: "halt, pause, cease, quit, freeze",
  try: "attempt, strive, struggle, endeavour, venture",
  leave: "depart, exit, go, abandon, withdraw",
  open: "unlock, unlatch, unfasten, push open, swing open",
  close: "shut, slam, seal, fasten",
  sit: "settle, perch, slump, sink, lounge",
  stand: "rise, get up, straighten, loom",
  fall: "drop, tumble, collapse, slip, plunge, topple",
  jump: "leap, spring, hop, vault, bound",
  hit: "strike, punch, slap, smack, thump, knock",
  break: "shatter, smash, crack, snap, split",
  find: "discover, locate, uncover, spot, come across",
  hear: "catch, overhear, make out, pick up",
  answer: "reply, respond, retort, counter",
  shake: "tremble, shiver, quake, quiver, rattle",
  wait: "linger, pause, hang back, stay, hold on",
  hurry: "rush, hasten, race, dash, scurry",
  climb: "scale, clamber, scramble, ascend",
  throw: "toss, hurl, fling, lob, pitch",
  touch: "brush, graze, stroke, tap, pat",
  eat: "devour, nibble, gulp, wolf down, munch",
  drink: "sip, gulp, swallow, swig",
  kill: "slay, murder, finish off, end",
  hate: "loathe, despise, detest, resent",
  love: "adore, cherish, treasure, worship",
  like: "enjoy, appreciate, favour, fancy",
  help: "aid, assist, support, back",
  show: "reveal, display, expose, present",
  hide: "conceal, cover, mask, bury, tuck away",
  seem: "appear, look, sound",
  use: "employ, apply, wield, handle",
  call: "summon, phone, name, cry",
  kiss: "peck, brush lips with",
  blink: "flutter, wink",
  breathe: "inhale, exhale, gasp, pant",
  realize: "grasp, understand, notice, see",
  decide: "choose, resolve, settle on, determine",
  notice: "spot, observe, register, catch",
  remember: "recall, recollect, think back",
  wonder: "ponder, puzzle, speculate, muse",
  grin: "smile, beam, smirk",
  frown: "scowl, glower, grimace",
  rush: "hurry, dash, race, hurtle",
  gasp: "pant, choke, wheeze, splutter",
  shiver: "tremble, quiver, shudder",
  lean: "tilt, incline, slouch, prop",
  reach: "stretch, extend, arrive at",
  bring: "carry, fetch, deliver, take",
  keep: "hold, retain, preserve, maintain",
  let: "allow, permit",
  need: "require, lack, want",
  appear: "emerge, surface, materialize, show up",
};

const OTHER = {
  big: "large, huge, vast, enormous, massive, hulking, towering",
  large: "big, sizable, vast, broad, hefty",
  small: "little, tiny, slight, compact, modest, miniature",
  little: "small, tiny, slight, wee, meagre",
  good: "fine, decent, excellent, solid, worthy, pleasant",
  bad: "poor, awful, dreadful, nasty, foul, grim",
  happy: "glad, cheerful, content, delighted, joyful, elated",
  sad: "unhappy, sorrowful, glum, gloomy, downcast, forlorn",
  angry: "furious, cross, irate, livid, seething, enraged",
  scared: "afraid, frightened, fearful, terrified, uneasy",
  afraid: "scared, frightened, fearful, anxious, wary",
  tired: "weary, exhausted, drained, sleepy, spent, worn out",
  beautiful: "lovely, striking, gorgeous, graceful, elegant, radiant",
  pretty: "lovely, attractive, charming, fair",
  ugly: "unsightly, hideous, plain, grotesque",
  dark: "dim, shadowy, gloomy, murky, black, unlit",
  bright: "brilliant, vivid, glowing, dazzling, luminous",
  cold: "chilly, icy, frosty, freezing, bitter, raw",
  hot: "warm, scorching, sweltering, burning, sultry",
  quiet: "silent, hushed, still, soft, muted",
  loud: "noisy, booming, deafening, thunderous, shrill",
  old: "ancient, aged, elderly, worn, weathered, faded",
  new: "fresh, recent, novel, modern, unused",
  strange: "odd, peculiar, curious, unusual, eerie, bizarre",
  weird: "odd, strange, bizarre, uncanny, offbeat",
  important: "crucial, vital, essential, key, significant",
  fast: "quick, swift, rapid, speedy, brisk",
  quick: "fast, swift, brisk, rapid, hasty",
  slow: "unhurried, sluggish, leisurely, plodding, gradual",
  soft: "gentle, tender, smooth, faint, hushed",
  hard: "tough, difficult, firm, solid, rigid",
  easy: "simple, effortless, painless, smooth",
  difficult: "hard, tough, demanding, tricky, arduous",
  nice: "kind, pleasant, lovely, agreeable, warm",
  great: "excellent, superb, wonderful, splendid, grand",
  sudden: "abrupt, unexpected, swift, sharp",
  suddenly: "abruptly, without warning, all at once, at once",
  quickly: "swiftly, rapidly, briskly, hastily, fast",
  slowly: "gradually, unhurriedly, gently, leisurely",
  quietly: "softly, silently, gently, hushedly",
  really: "truly, genuinely, honestly, indeed",
  very: "extremely, deeply, terribly, highly",
  just: "only, simply, merely, barely",
  almost: "nearly, practically, virtually, all but",
  maybe: "perhaps, possibly, conceivably",
  finally: "at last, eventually, in the end, ultimately",
  gently: "softly, tenderly, lightly, carefully",
  carefully: "cautiously, gingerly, warily, delicately",
  thing: "object, item, matter, detail, affair",
  things: "objects, items, belongings, matters, details",
  eyes: "gaze, stare, look",
  face: "features, expression, countenance, visage",
  voice: "tone, words, speech",
  moment: "instant, second, beat, heartbeat",
  room: "chamber, space, hall, study",
  house: "home, cottage, dwelling, place",
  road: "street, lane, track, path, way",
  path: "trail, track, way, route, lane",
  door: "doorway, entrance, gate, threshold",
  light: "glow, gleam, shine, glimmer",
  heart: "chest, core, pulse",
  smell: "scent, odour, aroma, whiff, stench",
  sound: "noise, din, murmur, ring",
  silence: "hush, quiet, stillness, calm",
  fear: "dread, terror, panic, alarm, unease",
  anger: "rage, fury, wrath, ire",
  pain: "ache, hurt, sting, agony",
  idea: "thought, notion, plan, inkling",
  friend: "companion, ally, comrade, confidant",
  man: "fellow, figure, stranger, gentleman",
  woman: "lady, figure, stranger",
  wet: "damp, soaked, drenched, sodden",
  empty: "bare, vacant, hollow, deserted",
  huge: "vast, enormous, immense, colossal",
  tiny: "minute, miniature, small, wee",
  silent: "quiet, hushed, mute, still",
  calm: "serene, peaceful, still, composed",
  sure: "certain, confident, positive, convinced",
};

function parse(map) {
  const out = {};
  for (const [key, value] of Object.entries(map)) out[key] = value.split(",").map((s) => s.trim()).filter(Boolean);
  return out;
}
const VERB_MAP = parse(VERBS);
const OTHER_MAP = parse(OTHER);

// Inflect the first word of a (possibly multi-word) synonym.
function inflectPhrase(phrase, inflect) {
  const [head, ...rest] = phrase.split(" ");
  return [inflect(head), ...rest].join(" ");
}
export function toIng(base) {
  if (base.endsWith("ie")) return base.slice(0, -2) + "ying";
  if (/[^e]e$/.test(base) && base !== "be") return base.slice(0, -1) + "ing";
  if (/^[^aeiou]*[aeiou][bdfgklmnprtvz]$/.test(base) && base.length <= 4) return base + base.slice(-1) + "ing";
  return base + "ing";
}
function ingToBase(word) {
  if (!word.endsWith("ing") || word.length < 5) return null;
  const stem = word.slice(0, -3);
  if (stem.endsWith("y") && VERB_MAP[stem.slice(0, -1) + "ie"]) return stem.slice(0, -1) + "ie";
  if (VERB_MAP[stem]) return stem;
  if (VERB_MAP[stem + "e"]) return stem + "e";
  if (/(.)\1$/.test(stem) && VERB_MAP[stem.slice(0, -1)]) return stem.slice(0, -1);
  return null;
}
function matchCase(original, replacement) {
  if (original.length > 1 && original === original.toUpperCase()) return replacement.toUpperCase();
  if (original[0] && original[0] === original[0].toUpperCase() && original[0] !== original[0].toLowerCase()) return replacement[0].toUpperCase() + replacement.slice(1);
  return replacement;
}

export function synonymsFor(word, limit = 8) {
  const original = String(word || "").trim();
  const lower = original.toLowerCase().replace(/[’]/g, "'");
  if (!lower || /\s/.test(lower)) return [];
  let result = null;
  if (OTHER_MAP[lower]) result = OTHER_MAP[lower];
  else if (VERB_MAP[lower]) result = VERB_MAP[lower];
  else {
    const past = pastToBase(lower) || participleToBase(lower);
    const ing = ingToBase(lower);
    const third = thirdPersonToBase(lower);
    if (past && VERB_MAP[past]) result = VERB_MAP[past].map((s) => inflectPhrase(s, baseToPast));
    else if (ing) result = VERB_MAP[ing].map((s) => inflectPhrase(s, toIng));
    else if (third && VERB_MAP[third]) result = VERB_MAP[third].map((s) => inflectPhrase(s, thirdPerson));
    else if (lower.endsWith("s") && OTHER_MAP[lower.slice(0, -1)]) {
      result = OTHER_MAP[lower.slice(0, -1)].map((s) => (s.includes(" ") ? s : s.replace(/y$/, "ie") + "s"));
    }
  }
  return (result || []).filter((s) => s.toLowerCase() !== lower).slice(0, limit).map((s) => matchCase(original, s));
}

export function hasSynonyms(word) { return synonymsFor(word, 1).length > 0; }
