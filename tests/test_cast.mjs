// Tests for the cast list (public/cast.js).
// Usage: node tests/test_cast.mjs
import assert from "node:assert/strict";
import { findCast } from "../public/cast.js";

const chapterOne = "Chapter One\nAnna walked to the harbour. She saw Tomas by the boats, and Tomas waved. Later Anna's brother called. When it rained, Anna went home.\n";
const chapterTwo = "Chapter Two\nThe ferry was late. Tomas said nothing. On Monday, Anna and Tomas met Mrs Hale. It was cold. But the cold passed, and Hale left. Mrs Hale returned with Hale's dog.\n";
const text = chapterOne + chapterTwo;
const chapters = [
  { title: "Chapter One", start: 0, end: chapterOne.length },
  { title: "Chapter Two", start: chapterOne.length, end: text.length },
];
const cast = findCast(text, chapters);
assert.deepEqual(cast.map((c) => c.name), ["Anna", "Hale", "Tomas"]);
assert.equal(cast[0].count, 4, "possessives count");
assert.deepEqual(cast[0].chapters, [0, 1]);
assert.equal(text.slice(cast[2].first.start, cast[2].first.end), "Tomas");
// Words that start sentences ("The", "It", "When", "But") are not names.
assert.ok(!cast.some((c) => ["The", "It", "When", "But", "Monday", "Mrs", "Chapter"].includes(c.name)));
// A capitalised word that also appears in lower case is not a name.
const rose = findCast("He bought Rose a rose, a rose, a rose. Then Rose left and Rose cried. Rose smiled.");
assert.deepEqual(rose.map((c) => c.name), []);
const rose2 = findCast("He gave Rose a gift, and Rose smiled. Then Rose left and Rose cried.");
assert.deepEqual(rose2.map((c) => c.name), ["Rose"]);
console.log("Cast tests passed.");
import { countName } from "../public/cast.js";
const added = countName(text, chapters, "Mrs Hale");
assert.equal(added.count, 2);
assert.deepEqual(added.chapters, [1]);
assert.equal(countName(text, chapters, "Ann").count, 0, "whole words only");
console.log("countName tests passed.");
import { dialogueBy } from "../public/cast.js";
{
  const text = [
    "Mara set the cup down. “No.”",
    "“Why not?” Jonas asked.",
    "Mara looked at Jonas. “Because,” said Mara, “it's late.”",
    "“Who knows,” someone said.",
    "Jonas laughed and Mara frowned. \"Fine.\"",
  ].join("\n");
  const lines = dialogueBy(text, ["Mara", "Jonas"]);
  assert.deepEqual(lines.Mara.map((q) => q.text), ["No.", "Because,", "it's late."]);
  assert.deepEqual(lines.Jonas.map((q) => q.text), ["Why not?", "Fine."]);
  assert.equal(text.slice(lines.Jonas[0].start, lines.Jonas[0].end), "“Why not?”");
  console.log("Dialogue attribution tests passed.");
}
