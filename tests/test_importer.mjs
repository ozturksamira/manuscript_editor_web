// Tests for the manuscript importer's heading detection (public/importer.js).
// Usage: node tests/test_importer.mjs
import assert from "node:assert/strict";
import { headingLooksLikeProse, chapterMarker, planHeadings, textToBlocks, textToHtml, pdfPagesToBlocks, blocksToHtml } from "../public/importer.js";

// Clear chapter and part markers.
for (const line of ["Chapter 1", "CHAPTER ONE", "Chapter Twenty-Three", "Chapter 12: The Fall", "Chapter XIV", "chapter 3 — Lanterns", "Chapter Seven The Harbour", "Prologue", "EPILOGUE", "Epilogue: Ten Years Later", "Interlude", "Acknowledgements", "Author's Note", "Chapter 4: Who Knows?", "Chapter One."]) {
  assert.equal(chapterMarker(line), "chapter", line);
}
for (const line of ["Part One", "PART II: The Return", "Book Three", "Act 2"]) assert.equal(chapterMarker(line), "part", line);

// Ordinary sentences, dialogue, subheads and lists are never markers.
for (const line of [
  "Part of me wanted to stay.",
  "Book one was the best of them.",
  "Chapter one of my life was simple, she said.",
  "Chapter 3 was where it all went wrong.",
  "“Chapter One,” she read aloud.",
  "The Morning After",
  "She Walked Into The Sea",
  "NO!",
  "THE END OF EVERYTHING",
  "1. Buy milk and bread",
  "Introduction to the problem was difficult, he thought.",
  "Act like you mean it",
  "Prologues are overrated, honestly.",
  "",
]) assert.equal(chapterMarker(line), null, line);

const tags = (blocks) => planHeadings(blocks).map((block) => block.tag).join(",");
const p = (text, extra = {}) => ({ tag: "p", text, ...extra });

// Markers become h1; everything else stays a paragraph.
assert.equal(tags([p("Chapter One"), p("It was dark."), p("The Storm"), p("Rain fell."), p("Chapter Two"), p("Morning.")]), "h1,p,p,p,h1,p");

// Word heading styles are trusted; markers are not added when styled chapters exist.
assert.equal(tags([{ tag: "h1", text: "The Beginning", styled: true }, p("Text."), { tag: "h2", text: "A Scene", styled: true }, p("More."), { tag: "h1", text: "The Middle", styled: true }, p("Chapter 9 was what she called it.")]), "h1,p,h2,p,h1,p");

// A heading style used on a whole sentence is demoted.
assert.equal(tags([{ tag: "h1", text: "She did not know what to do next, so she waited by the door for an hour.", styled: true }, p("Text.")]), "p,p");

// Bold-only short lines are chapter titles only as a repeated, spaced pattern.
const filler = (n) => Array.from({ length: n }, (_, i) => p("Body sentence " + i + "."));
assert.equal(tags([p("Warning", { bold: true }), ...filler(3)]), "p,p,p,p", "one bold line is emphasis");
const boldChapters = [p("The Harbour", { bold: true }), ...filler(7), p("Lanterns", { bold: true }), ...filler(7), p("Morning", { bold: true }), ...filler(7)];
assert.equal(planHeadings(boldChapters).filter((block) => block.tag === "h1").length, 3);
const boldEmphasis = [p("Stop", { bold: true }), p("Look", { bold: true }), p("Listen", { bold: true }), ...filler(5)];
assert.equal(planHeadings(boldEmphasis).filter((block) => block.tag === "h1").length, 0, "clustered bold lines are emphasis");

// Bare numbers count only as a sequence from 1.
assert.equal(tags([p("1"), ...filler(3), p("2"), ...filler(3)]), "h1,p,p,p,h1,p,p,p");
assert.equal(tags([p("1984"), ...filler(2), p("42"), ...filler(2)]), "p,p,p,p,p,p");

// Plain text: blank-line paragraphs, a heading line directly above its text,
// one-paragraph-per-line files and Markdown headings.
const txt = "Chapter One\nIt was a dark and stormy night.\nThe wind howled.\n\nShe waited.\n\nThe Long Night\n\nNothing happened.\n\nChapter Two\n\nMorning came.";
assert.equal(textToHtml(txt), "<h1>Chapter One</h1><p>It was a dark and stormy night.<br>The wind howled.</p><p>She waited.</p><p>The Long Night</p><p>Nothing happened.</p><h1>Chapter Two</h1><p>Morning came.</p>");
const perLine = "CHAPTER 1\nMara woke early.\nShe dressed.\nShe left.\nCHAPTER 2\nThe ferry was late.";
assert.equal(textToHtml(perLine), "<h1>CHAPTER 1</h1><p>Mara woke early.</p><p>She dressed.</p><p>She left.</p><h1>CHAPTER 2</h1><p>The ferry was late.</p>");
assert.equal(textToHtml("# My Novel\n\n## Chapter 1\n\nText.\n\n### A scene\n\nMore."), "<h1>My Novel</h1><h2>Chapter 1</h2><p>Text.</p><h3>A scene</h3><p>More.</p>");
assert.equal(textToHtml("\uFEFFJust one line."), "<p>Just one line.</p>");
assert.equal(textToHtml(""), "<p><br></p>");
assert.ok(!textToHtml("<script>x</script>").includes("<script>"), "text is escaped");
assert.equal(textToBlocks("A\n\n\n\nB").length, 2);

// PDF: lines rebuilt from positions; big repeated type and markers are
// chapters; running heads and page numbers are dropped; hyphens are joined.
const item = (str, x, y, size = 12) => ({ str, x, y, size });
const pages = [
  { items: [item("THE HARBOUR NOVEL", 200, 760, 9), item("Chapter One", 72, 700, 20), item("It was a dark and stormy night. The", 90, 660), item("wind howled against the win-", 72, 645), item("dow and the lamp flickered.", 72, 630), item("She waited.", 90, 600), item("1", 300, 40, 9)] },
  { items: [item("THE HARBOUR NOVEL", 200, 760, 9), item("The ferry was late again that morning.", 90, 700), item("2", 300, 40, 9)] },
  { items: [item("THE HARBOUR NOVEL", 200, 760, 9), item("Chapter Two", 72, 700, 20), item("Morning came slowly.", 90, 660), item("3", 300, 40, 9)] },
];
const pdfBlocks = planHeadings(pdfPagesToBlocks(pages));
assert.deepEqual(pdfBlocks.map((block) => block.tag + ":" + block.text), [
  "h1:Chapter One",
  "p:It was a dark and stormy night. The wind howled against the window and the lamp flickered.",
  "p:She waited.",
  "p:The ferry was late again that morning.",
  "h1:Chapter Two",
  "p:Morning came slowly.",
]);
// A one-off large title (the book title) does not split the manuscript.
const titled = planHeadings(pdfPagesToBlocks([{ items: [item("The Harbour", 200, 700, 28), item("A novel in one long piece of text.", 90, 600)] }]));
assert.deepEqual(titled.map((block) => block.tag), ["p", "p"]);

assert.equal(blocksToHtml([{ tag: "h1", text: "A <b>" }, { tag: "p", text: "x", html: "<em>x</em>" }]), "<h1>A &lt;b&gt;</h1><p><em>x</em></p>");
// Tidying headings in existing projects.
for (const text of ["She looked at the sea and wondered whether he would ever come back to her.", "“Get out of here,” she said.", "He was not coming back, she knew it.", "1. Buy milk", "It was late and she was tired."]) assert.equal(headingLooksLikeProse(text), true, text);
for (const text of ["Chapter One", "The Harbour", "Where the Light Falls", "What Happened?", "Epilogue: Ten Years Later", "Chapter 12: The Fall."]) assert.equal(headingLooksLikeProse(text), false, text);
// Scene breaks become separators, never text or headings.
assert.equal(textToHtml("Chapter One\n\nShe left.\n\n* * *\n\nHe stayed.\n\n#\n\nMorning.\n\n***\n\nNight."), "<h1>Chapter One</h1><p>She left.</p><hr><p>He stayed.</p><hr><p>Morning.</p><hr><p>Night.</p>");
console.log("Importer tests passed.");
