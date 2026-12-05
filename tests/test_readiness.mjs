// Tests for the submission check (public/readiness.js).
// Usage: node tests/test_readiness.mjs
import assert from "node:assert/strict";
import { readinessReport, chapterNumber, curlyQuotes, fixDashes, fixSpacing } from "../public/readiness.js";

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
console.log("Readiness tests passed.");
