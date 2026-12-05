// Tests for the submission check (public/readiness.js).
// Usage: node tests/test_readiness.mjs
import assert from "node:assert/strict";
import { readinessReport, renumberTitle, renumberTitles, chapterNumber, curlyQuotes, fixDashes, fixSpacing } from "../public/readiness.js";

for (const [title, n] of [["Chapter 1", 1], ["Chapter Twelve: The Fall", 12], ["CHAPTER XIV", 14], ["Chapter Twenty-Three", 23], ["Chapter One.", 1], ["Prologue", null], ["The Harbour", null]]) {
  assert.equal(chapterNumber(title), n, title);
}

const body = (n) => Array.from({ length: n }, (_, i) => "word" + i).join(" ");
function manuscript(parts) {
  let text = "";
  const chapters = [];
  for (const [title, content] of parts) {
    const start = text.length;
    text += title + "\n" + content + "\n";
    chapters.push({ title, start, end: text.length });
  }
  return { text, chapters };
}

const clean = manuscript([["Chapter One", body(80) + " “Hello,” she said."], ["Chapter Two", body(80)]]);
let report = readinessReport({ title: "The Harbour", ...clean });
assert.equal(report.passed, report.total, JSON.stringify(report.checks.filter((c) => !c.ok)));

const messy = manuscript([
  ["Chapter One", body(80) + " She met TK at the [check name] place -- then left.  \"Hi,\" she said. “Bye.”"],
  ["Chapter Three", body(10)],
  ["Chapter Three", body(80)],
]);
report = readinessReport({ title: "Untitled manuscript", openComments: 2, ...messy });
const failed = Object.fromEntries(report.checks.filter((c) => !c.ok).map((c) => [c.id, c]));
assert.deepEqual(Object.keys(failed).sort(), ["comments", "dashes", "empty", "numbering", "placeholders", "quotes", "spacing", "title"]);
assert.equal(failed.placeholders.hits.length, 2);
assert.match(failed.numbering.detail, /expected chapter 2/);
assert.equal(messy.text.slice(failed.placeholders.hits[0].start, failed.placeholders.hits[0].end), "TK");
assert.equal(failed.quotes.fix, "curly");

assert.equal(curlyQuotes("\"Don't,\" she said. 'Fine.'"), "“Don’t,” she said. ‘Fine.’");
assert.equal(curlyQuotes("\"end", "x"), "”end", "a quote after a letter closes");
assert.equal(fixDashes("wait -- no"), "wait—no");
assert.equal(fixSpacing("One  two , three ."), "One two, three.");
// Renumbering keeps each title's style and subtitle.
for (const [title, n, expected] of [["Chapter 3: The Fall", 2, "Chapter 2: The Fall"], ["CHAPTER THREE", 4, "CHAPTER FOUR"], ["Chapter Nine", 21, "Chapter Twenty-One"], ["Chapter XIV", 9, "Chapter IX"], ["chapter iv — Lanterns", 5, "chapter v — Lanterns"], ["Chapter One The Harbour", 2, "Chapter Two The Harbour"], ["Prologue", 3, "Prologue"], ["Chapter Ten", 11, "Chapter Eleven"]]) {
  assert.equal(renumberTitle(title, n), expected, title);
}
assert.deepEqual(renumberTitles(["Prologue", "Chapter 1", "Chapter 3", "Interlude", "Chapter 2: Back"]), ["Prologue", "Chapter 1", "Chapter 2", "Interlude", "Chapter 3: Back"]);
assert.equal(failed.numbering.fix, "renumber");
console.log("Readiness tests passed.");

import { nameVariants } from "../public/readiness.js";
const names = "Then Katherine left. He saw Katherine there, and Katherine smiled. Later Katharine came. They met Marcus and Marcus. It was Mark.";
const found = nameVariants(names);
assert.deepEqual(found.map((item) => [item.rare, item.common]), [["Katharine", "Katherine"]]);
assert.equal(names.slice(found[0].hits[0].start, found[0].hits[0].end), "Katharine");
report = readinessReport({ title: "T", text: names, chapters: [] });
assert.equal(report.checks.find((c) => c.id === "names").ok, false);

// POV: only checked once some chapter has one; then every chapter should.
const povText = "Chapter One\nWords.\nChapter Two\nMore.";
const povChapters = [{ title: "Chapter One", start: 0, end: 19 }, { title: "Chapter Two", start: 19, end: povText.length }];
assert.ok(!readinessReport({ title: "T", text: povText, chapters: povChapters }).checks.some((item) => item.id === "pov"), "no POV check without POVs");
const povReport = readinessReport({ title: "T", text: povText, chapters: povChapters, pov: { "Chapter One": "Mara" } });
const povCheck = povReport.checks.find((item) => item.id === "pov");
assert.equal(povCheck.ok, false);
assert.equal(povCheck.detail, "1 chapter without a POV on the corkboard: “Chapter Two”.");
assert.deepEqual(povCheck.hits, [{ start: 19, end: 30 }]);
assert.equal(readinessReport({ title: "T", text: povText, chapters: povChapters, pov: { "Chapter One": "Mara", "Chapter Two": "Jonas" } }).checks.find((item) => item.id === "pov").ok, true);
console.log("Name variant tests passed.");
