import assert from "node:assert/strict";
import {
  applyEdits, convertPov, convertTense, manuscriptStats, pacingTip, regularPastToBase, baseToPast, suggestActive,
} from "../public/writing-tools.js";

const tense = (text, dir) => applyEdits(text, convertTense(text, dir));
const pov = (text, dir, pronoun) => applyEdits(text, convertPov(text, dir, pronoun));

// Regular verb morphology.
for (const [past, base] of [["walked", "walk"], ["smiled", "smile"], ["stopped", "stop"], ["cried", "cry"], ["called", "call"], ["danced", "dance"], ["opened", "open"], ["visited", "visit"], ["played", "play"], ["raised", "raise"], ["needed", "need"], ["hated", "hate"], ["waited", "wait"], ["agreed", "agree"], ["changed", "change"], ["entered", "enter"], ["moved", "move"], ["named", "name"]]) {
  assert.equal(regularPastToBase(past), base, past);
}
for (const [base, past] of [["walk", "walked"], ["smile", "smiled"], ["stop", "stopped"], ["cry", "cried"], ["go", "went"], ["open", "opened"], ["play", "played"]]) {
  assert.equal(baseToPast(base), past, base);
}

// Past → present keeps dialogue intact and handles agreement.
assert.equal(tense("She walked to the door and opened it.", "past-to-present"), "She walks to the door and opens it.");
assert.equal(tense("I was tired. They were late. He had gone.", "past-to-present"), "I am tired. They are late. He has gone.");
assert.equal(tense("Mara never smiled. We ran home.", "past-to-present"), "Mara never smiles. We run home.");
assert.equal(tense("“I was there,” she said.", "past-to-present"), "“I was there,” she says.");
assert.equal(tense("He didn't know.", "past-to-present"), "He doesn't know.");
// Noun-phrase subjects convert their verb; adjectives such as "tired" are left alone.
assert.equal(tense("The tired dog slept.", "past-to-present"), "The tired dog sleeps.");
assert.equal(tense("“You missed it,” the porter said. The children laughed.", "past-to-present"), "“You missed it,” the porter says. The children laugh.");

// Present → past.
assert.equal(tense("She walks to the door. I am cold. They run.", "present-to-past"), "She walked to the door. I was cold. They ran.");
assert.equal(tense("He doesn't care. We have time.", "present-to-past"), "He didn't care. We had time.");
assert.equal(tense("“I am here,” he says.", "present-to-past"), "“I am here,” he said.");

// First → third person, dialogue untouched.
assert.equal(pov("I opened my door. Nobody saw me.", "first-to-third", "she"), "She opened her door. Nobody saw her.");
assert.equal(pov("I am tired, so I rest myself.", "first-to-third", "he"), "He is tired, so he rests himself.");
assert.equal(pov("“I know,” I said.", "first-to-third", "she"), "“I know,” she said.");
assert.equal(pov("I was late.", "first-to-third", "they"), "They were late.");
// Third → first.
assert.equal(pov("She grabbed her coat and pulled it on. Tom saw her.", "third-to-first", "she"), "I grabbed my coat and pulled it on. Tom saw me.");
assert.equal(pov("He is ready. He walks out.", "third-to-first", "he"), "I am ready. I walk out.");

// Passive → active suggestions.
assert.equal(suggestActive("The ball was thrown by John.").rewrite, "John threw the ball.");
assert.equal(suggestActive("The letters were written by her mother.").rewrite, "Her mother wrote the letters.");
assert.equal(suggestActive("The house is cleaned by the maids every week.").rewrite, "The maids clean the house every week.");
assert.equal(suggestActive("The cake is eaten by the dog.").rewrite, "The dog eats the cake.");
assert.equal(suggestActive("She was caught by them.").rewrite, "They caught her.");
assert.equal(suggestActive("The door has been opened by Sam.").rewrite, "Sam has opened the door.");
const agentless = suggestActive("The window was broken.");
assert.equal(agentless.rewrite, null);
assert.match(agentless.note, /broke/);

// Stats.
const stats = manuscriptStats("The cat sat. “Hello there,” said the dog.\nA new paragraph begins here.");
assert.equal(stats.words, 13);
assert.equal(stats.sentences, 3);
assert.equal(stats.paragraphs, 2);
assert.ok(stats.flesch_reading_ease > 60);
assert.equal(stats.dialogue_share, 15);
assert.match(pacingTip("Overlong sentence — consider splitting"), /break/);

console.log("Writing tools tests passed.");

// Repeated phrases.
import { repeatedPhrases } from "../public/writing-tools.js";
{
  const text = "She took a deep breath. He took a deep breath and waited. They took a deep breath. For a moment, nothing. For a moment the sea was calm. For a moment she smiled. And then it was over. And then it was not. And then it was.";
  const found = repeatedPhrases(text);
  assert.deepEqual(found.map((item) => item.phrase + ":" + item.count), ["took a deep breath:3", "for a moment:3"]);
  assert.deepEqual(repeatedPhrases("A deep breath. A deep breath."), [], "needs three uses");
  assert.deepEqual(repeatedPhrases("“Took a deep” breath. took a deep breath, took a deep."), [{ phrase: "took a deep", count: 3 }], "quotes split phrases");
  console.log("Repeated phrase tests passed.");
}
