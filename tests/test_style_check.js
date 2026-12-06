import assert from "node:assert/strict";
import { styleIssues, STYLE_KINDS, normaliseWatchWords } from "../public/style-check.js";
import { synonymsFor } from "../public/thesaurus.js";

const text = [
  "It was a dark and stormy night. Mara felt the cold, dark, silent wind against the glass.",
  "The ethereal, luminous moon cast shimmering, gossamer threads across the verdant meadow, glistening resplendently.",
  "“Get out,” he hissed. “Fine,” she said softly. He was very tired. “I'm very tired,” she said.",
  "She ran. She hid. She waited. She listened.",
  "She quickly, quietly, carefully opened the door.",
].join("\n");
const issues = styleIssues(text);
const byKind = (kind) => issues.filter((item) => item.kind === kind);

// Every finding points at real text.
for (const item of issues) {
  assert.ok(STYLE_KINDS[item.kind], "known kind " + item.kind);
  assert.equal(text.slice(item.phrase_start, item.phrase_end), item.phrase, "phrase offsets for " + item.kind);
  assert.equal(text.slice(item.start, item.end), item.sentence, "sentence offsets for " + item.kind);
}
assert.equal(byKind("cliche")[0].phrase, "It was a dark and stormy night");
assert.deepEqual(byKind("filter").map((i) => i.phrase), ["felt"]);
assert.equal(byKind("stacked")[0].phrase, "cold, dark, silent");
assert.equal(byKind("purple").length, 1);
assert.deepEqual(byKind("bookism").map((i) => i.phrase), ["hissed"]);
assert.deepEqual(byKind("adverbTag").map((i) => i.phrase), ["softly"]);
// Intensifiers in narration get a one-word fix; dialogue is left alone.
assert.deepEqual(byKind("intensifier").map((i) => [i.phrase, i.replacement]), [["very tired", "exhausted"]]);
assert.deepEqual(styleIssues("It was very, very cold. Really very tired, she sat.").filter((i) => i.kind === "intensifier").map((i) => [i.phrase, i.replacement]), [["very, very cold", "freezing"], ["Really very tired", "Exhausted"]], "stacked intensifiers are replaced whole");
assert.equal(byKind("openings")[0].detail, "4 sentences start with “She”");
assert.equal(byKind("adverbs")[0].detail, "quickly, quietly, carefully");
// Results are in reading order.
assert.deepEqual(issues.map((i) => i.phrase_start), [...issues.map((i) => i.phrase_start)].sort((a, b) => a - b));

// Plain, clean prose produces no notes.
assert.deepEqual(styleIssues("The ferry left at noon. Ana waved from the pier, then walked home through the market."), []);
assert.deepEqual(styleIssues(""), []);

// Echoes: a distinctive word repeated close by, but not names or dialogue.
const echo = styleIssues("The lantern swung over the harbour, and the harbour lights blinked back.");
assert.deepEqual(echo.filter((i) => i.kind === "echo").map((i) => i.phrase), ["harbour"]);
assert.equal(styleIssues("Eleanor ran. Eleanor hid away.").filter((i) => i.kind === "echo").length, 0);

// Typos, unclosed quotations and inconsistent name spellings.
const typos = styleIssues("She went to the the market.  Then she paused , unsure. Knock knock.\n“Wait here, she said.\nLater, Katherine smiled. Then Katherine left. Afterwards Katharine came back.");
const fixes = (kind) => typos.filter((i) => i.kind === kind).map((i) => [i.phrase, i.replacement]);
assert.deepEqual(fixes("repeat"), [["the the", "the"]]);
assert.deepEqual(fixes("spacing"), [["market.  Then", "market. Then"], ["paused ,", "paused,"]]);
assert.deepEqual(typos.filter((i) => i.kind === "quote").map((i) => i.phrase.slice(0, 5)), ["“Wait"]);
assert.deepEqual(fixes("nameVariant"), [["Katharine", "Katherine"]]);
// Speech that continues into the next paragraph is not an unclosed quote.
assert.equal(styleIssues("“This speech continues\n“into the next paragraph.”").filter((i) => i.kind === "quote").length, 0);

// Thesaurus re-inflects verbs and keeps capitalisation.
assert.deepEqual(synonymsFor("looked").slice(0, 3), ["glanced", "gazed", "peered"]);
assert.deepEqual(synonymsFor("Looking").slice(0, 2), ["Glancing", "Gazing"]);
assert.deepEqual(synonymsFor("looks").slice(0, 2), ["glances", "gazes"]);
assert.equal(synonymsFor("ran")[0], "sprinted");
assert.ok(synonymsFor("big").includes("huge"));
assert.ok(synonymsFor("things").includes("objects"));
assert.deepEqual(synonymsFor("xylophone"), []);
assert.deepEqual(synonymsFor("two words"), []);

// Watch words: the writer's own list, matched whole and in any case.
assert.deepEqual(normaliseWatchWords("just, that ,Suddenly,,just"), ["just", "that", "suddenly"]);
assert.deepEqual(styleIssues("She just knew. Just then, justice came. That was that.", { watchWords: ["just", "that"] }).filter((i) => i.kind === "watch").map((i) => i.phrase), ["just", "Just", "That", "that"]);
assert.equal(styleIssues("She just knew.").filter((i) => i.kind === "watch").length, 0);
// Usage slips are fixed with the right form, in the right case.
const slips = styleIssues("She could of left. It was more then enough. The dog wagged it's own tail. Alot happened. We waited with baited breath. Then she left, more or less.").filter((i) => i.kind === "usage").map((i) => [i.phrase, i.replacement]);
assert.deepEqual(slips, [["could of", "could have"], ["more then", "more than"], ["it's own", "its own"], ["Alot", "A lot"], ["baited breath", "bated breath"]]);
assert.equal(styleIssues("Then he looked at her, and then he left. Her own life was more than that.").filter((i) => i.kind === "usage").length, 0, "ordinary uses are not flagged");
// Dialogue punctuation.
const dialogue = styleIssues("“Come here.” she said. “No,” She said. “Fine,” he said. “Go.” He left. “Why?” she asked. “Stay.” Mara said.").filter((i) => i.kind === "dialoguePunct").map((i) => [i.phrase, i.replacement]);
assert.deepEqual(dialogue, [[".”", ",”"], ["She", "she"], [".”", ",”"]]);
console.log("Style check and thesaurus tests passed.");

// No cap on style findings in a long manuscript.
const manyStyle = styleIssues(Array.from({ length: 300 }, (_, i) => `Case ${i} ran out the statue of limitations.`).join(" "));
assert.ok(manyStyle.length > 250, "style findings are not capped: " + manyStyle.length);
