import assert from "node:assert/strict";
import { styleIssues, STYLE_KINDS } from "../public/style-check.js";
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

// Thesaurus re-inflects verbs and keeps capitalisation.
assert.deepEqual(synonymsFor("looked").slice(0, 3), ["glanced", "gazed", "peered"]);
assert.deepEqual(synonymsFor("Looking").slice(0, 2), ["Glancing", "Gazing"]);
assert.deepEqual(synonymsFor("looks").slice(0, 2), ["glances", "gazes"]);
assert.equal(synonymsFor("ran")[0], "sprinted");
assert.ok(synonymsFor("big").includes("huge"));
assert.ok(synonymsFor("things").includes("objects"));
assert.deepEqual(synonymsFor("xylophone"), []);
assert.deepEqual(synonymsFor("two words"), []);

console.log("Style check and thesaurus tests passed.");
