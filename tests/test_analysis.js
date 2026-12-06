import assert from "node:assert/strict";
import { analyseText, countWords } from "../public/analysis.js";

const repeated = analyseText("The lantern burned. The lantern swung. The lantern shook. The lantern glowed.");
assert.equal(repeated.words.find((item) => item.word === "lantern")?.count, 4);
assert.equal(repeated.word_count, 12);

const passive = analyseText("The ball was caught by the dog.");
assert.equal(passive.passive.length > 0, true);

const fast = analyseText("He ran. He jumped. He shouted. He struck the door.");
assert.equal(fast.pacing.some((item) => item.reason.startsWith("Too fast")), true);

const slow = analyseText(
  "The hallway was very quiet and extremely narrow, with beautiful old portraits on every wall. " +
  "The wallpaper was faded and the carpet was worn, and the air was unusually still. " +
  "She looked at the pictures and thought about their colours for a long time. " +
  "The room remained silent as she carefully studied each frame."
);
assert.equal(slow.pacing.some((item) => item.reason.startsWith("Too slow")), true);

const flat = analyseText(
  "She walked across the room. She walked toward the door. She walked beside the table. " +
  "She walked past the window. She walked around the chair. She walked toward the hall. " +
  "She walked through the doorway. She walked into the corridor."
);
assert.equal(flat.pacing.some((item) => item.reason.startsWith("Flat dynamics")), true);

const stopTest = analyseText("I am a writer and you are here. I am here because I write. But no one went back and away as before.");
assert.equal(stopTest.words.some((item) => ["i", "am", "and", "you", "are", "because", "but", "no", "back", "away", "as"].includes(item.word)), false);
assert.equal(countWords("I am a writer and you are here."), 8);

// Character names (capitalised mid-sentence, never lowercase) are not overused words.
const names = analyseText(
  "I met Eleanor at noon. Then Eleanor left. We followed Eleanor home. Later Eleanor slept. " +
  "The garden was quiet. A garden grew there. Her garden bloomed. Garden paths wound away."
);
assert.equal(names.words.some((item) => item.word === "eleanor"), false);
assert.deepEqual(names.names, [{ word: "Eleanor", count: 4 }]);
// Ordinary words are counted case-insensitively, including sentence-initial capitals.
assert.equal(names.words.find((item) => item.word === "garden")?.count, 4);
// Words that also appear in lowercase are counted even when capitalised in quotes.
const quoted = analyseText("Wait here. “Wait,” she said. He told her to wait. “Wait!”");
assert.equal(quoted.words.find((item) => item.word === "wait")?.count, 4);
// Recurring names report the capitalised form.
assert.deepEqual(analyseText("John ran. John jumped. John screamed. John shouted.").names, [{ word: "John", count: 4 }]);

// Overlong sentences are flagged under pacing, in document order.
const overlong = analyseText(
  "It was short. " +
  "The procession wound through the market and past the fountain and under the arches where the merchants " +
  "had hung their lanterns and banners for the festival that would begin at dusk and continue through the night until dawn while the children sang old songs."
);
const longFlag = overlong.pacing.find((item) => item.reason.startsWith("Overlong sentence"));
assert.ok(longFlag);
assert.equal(longFlag.start, 14);
const starts = fast.pacing.map((item) => item.start);
assert.deepEqual(starts, [...starts].sort((a, b) => a - b));

// No cap on how many issues a long manuscript can have.
const vocabulary = Array.from({ length: 160 }, (_, i) => "word" + String.fromCharCode(97 + (i % 26)) + String.fromCharCode(97 + Math.floor(i / 26)));
const big = analyseText(Array.from({ length: 200 }, (_, i) => `The ${vocabulary[i % 160]} was taken by the ${vocabulary[(i + 1) % 160]} ${vocabulary[(i + 2) % 160]} ${vocabulary[(i + 3) % 160]}.`).join(" ") + " " + Array.from({ length: 130 }, () => "word ".repeat(70).trim() + ".").join(" "));
assert.ok(big.passive.length > 120, "passive findings are not capped: " + big.passive.length);
assert.ok(big.words.length > 100, "overused words are not capped: " + big.words.length);
assert.ok(big.pacing.length > 100, "pacing findings are not capped: " + big.pacing.length);

console.log("Cloudflare analysis tests passed.");
