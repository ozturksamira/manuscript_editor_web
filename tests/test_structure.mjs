// Unit tests for public/structure.js (beat sheets placed on a manuscript).
// Usage: node tests/test_structure.mjs
import assert from "node:assert/strict";
import { TEMPLATES, placeBeats, wordOffset, countWords } from "../public/structure.js";

for (const [key, template] of Object.entries(TEMPLATES)) {
  assert.ok(template.label, key + " has a label");
  const keys = template.beats.map((beat) => beat[0]);
  assert.equal(new Set(keys).size, keys.length, key + " beat keys are unique");
  for (const [beatKey, name, at] of template.beats) {
    assert.match(beatKey, /^[a-z0-9-]+$/, "beat keys are safe to store");
    assert.ok(name && at >= 0 && at <= 1, beatKey + " has a name and a position");
  }
  const positions = template.beats.map((beat) => beat[2]);
  assert.deepEqual(positions, [...positions].sort((a, b) => a - b), key + " beats are in order");
}

// Four chapters of 100, 300, 400 and 200 words: 1,000 in all.
const chapters = [{ title: "One", words: 100 }, { title: "Two", words: 300 }, { title: "Three", words: 400 }, { title: "Four", words: 200 }];
const three = placeBeats("three-act", chapters, 1000);
const byKey = Object.fromEntries(three.map((beat) => [beat.key, beat]));
assert.deepEqual([byKey["inciting-incident"].word, byKey["inciting-incident"].chapter, byKey["inciting-incident"].within], [120, 1, 20]);
assert.deepEqual([byKey.midpoint.word, byKey.midpoint.chapter, byKey.midpoint.within], [500, 2, 100]);
assert.equal(byKey.climax.chapter, 3);

// Against a 2,000-word target, the second half isn't written yet.
const target = Object.fromEntries(placeBeats("three-act", chapters, 2000).map((beat) => [beat.key, beat]));
assert.equal(target.midpoint.word, 1000);
assert.equal(target.midpoint.chapter, -1);
assert.equal(target["act-one-turn"].chapter, 2);

// The last beat never runs past the end.
const seven = placeBeats("seven-point", chapters, 1000);
assert.equal(seven[seven.length - 1].word, 999);
assert.equal(seven[seven.length - 1].chapter, 3);
assert.deepEqual(placeBeats("unknown", chapters, 1000), []);
assert.equal(placeBeats("hero", [], 0)[0].chapter, -1, "an empty book places nothing");

assert.equal(wordOffset("One two, three’s four", 2), 9);
assert.equal(wordOffset("One two", 5), -1);
assert.equal(countWords("It’s a well-known fact."), 4);
console.log("Structure tests passed.");
