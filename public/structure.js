// Magnolia Margin story structure: common beat sheets and where each beat
// falls in a manuscript as written. Pure functions with no DOM access, so they
// run in the browser and in Node tests.
//
// Positions are shares of the whole book (0–1). They are guides from craft
// books, not rules: real novels drift a few per cent either way.

export const TEMPLATES = {
  "three-act": {
    label: "Three acts",
    beats: [
      ["inciting-incident", "Inciting incident", 0.12, "Something breaks the hero's normal life."],
      ["act-one-turn", "End of act one", 0.25, "The hero commits; there's no going back."],
      ["midpoint", "Midpoint", 0.5, "A reversal or revelation raises the stakes."],
      ["act-two-turn", "End of act two", 0.75, "The lowest point, or the last piece falls into place."],
      ["climax", "Climax", 0.9, "The final confrontation."],
      ["resolution", "Resolution", 0.98, "The new normal."],
    ],
  },
  "fifteen-beat": {
    label: "15 beats (screenwriting style)",
    beats: [
      ["opening-image", "Opening image", 0.0, "A snapshot of the hero's world before."],
      ["theme-stated", "Theme stated", 0.05, "Someone hints at what the hero must learn."],
      ["set-up", "Set-up", 0.06, "The hero's life, flaws and what's missing."],
      ["catalyst", "Catalyst", 0.1, "The event that starts the story."],
      ["debate", "Debate", 0.15, "Doubt: should the hero go?"],
      ["break-into-two", "Break into act two", 0.2, "The hero chooses the new world."],
      ["b-story", "B story", 0.22, "A new relationship that carries the theme."],
      ["fun-and-games", "Fun and games", 0.3, "The promise of the premise."],
      ["midpoint", "Midpoint", 0.5, "A false victory or false defeat; stakes rise."],
      ["bad-guys-close-in", "Pressure closes in", 0.55, "Enemies regroup; doubts and flaws return."],
      ["all-is-lost", "All is lost", 0.75, "The worst moment; something or someone dies."],
      ["dark-night", "Dark night of the soul", 0.78, "The hero sits with the loss."],
      ["break-into-three", "Break into act three", 0.8, "The answer, often from the B story."],
      ["finale", "Finale", 0.85, "The hero proves the change."],
      ["final-image", "Final image", 0.99, "The world after, mirroring the opening."],
    ],
  },
  hero: {
    label: "Hero's journey",
    beats: [
      ["ordinary-world", "Ordinary world", 0.0, "Home, before the adventure."],
      ["call", "Call to adventure", 0.1, "A challenge or a summons."],
      ["refusal", "Refusal of the call", 0.15, "Fear holds the hero back."],
      ["mentor", "Meeting the mentor", 0.2, "Advice, a gift, courage."],
      ["threshold", "Crossing the threshold", 0.25, "Into the unknown."],
      ["tests", "Tests, allies, enemies", 0.3, "Learning the new world's rules."],
      ["approach", "Approach", 0.45, "Preparing for the central ordeal."],
      ["ordeal", "The ordeal", 0.5, "Facing the greatest fear; a kind of death."],
      ["reward", "Reward", 0.6, "Seizing the sword: what was won."],
      ["road-back", "The road back", 0.75, "Consequences follow the hero home."],
      ["resurrection", "Resurrection", 0.9, "A final test; the hero is reborn."],
      ["return", "Return with the elixir", 0.98, "Home, changed, with something to share."],
    ],
  },
  "seven-point": {
    label: "Seven points",
    beats: [
      ["hook", "Hook", 0.0, "The starting state, opposite of the ending."],
      ["plot-turn-1", "Plot turn 1", 0.15, "The call: the story begins to move."],
      ["pinch-1", "Pinch 1", 0.35, "Pressure from the antagonist forces action."],
      ["midpoint", "Midpoint", 0.5, "The hero turns from reacting to acting."],
      ["pinch-2", "Pinch 2", 0.65, "More pressure; the plan fails, allies fall."],
      ["plot-turn-2", "Plot turn 2", 0.85, "The hero finds the last piece they need."],
      ["resolution", "Resolution", 1.0, "The climax and the end state."],
    ],
  },
};

const WORD_RE = /[A-Za-z0-9](?:[A-Za-z0-9'’-]*[A-Za-z0-9])?/g;

// The character offset where the nth word (0-based) starts, or -1.
export function wordOffset(text, n) {
  WORD_RE.lastIndex = 0;
  let match;
  let i = 0;
  while ((match = WORD_RE.exec(String(text || "")))) {
    if (i === n) return match.index;
    i += 1;
  }
  return -1;
}

export function countWords(text) {
  return (String(text || "").match(WORD_RE) || []).length;
}

// chapters: [{ title, words }] in book order. basis: the length the beats
// are measured against (the current length, or a target). Returns each
// beat with its word position, the chapter it lands in (index or -1 when
// that point isn't written yet) and the word within that chapter.
export function placeBeats(templateKey, chapters, basis) {
  const template = TEMPLATES[templateKey];
  if (!template) return [];
  const total = chapters.reduce((sum, chapter) => sum + chapter.words, 0);
  const length = Math.max(1, basis || total);
  return template.beats.map(([key, name, at, hint]) => {
    const word = Math.min(Math.round(at * length), Math.max(0, length - 1));
    let chapter = -1;
    let within = 0;
    if (word < total) {
      let seen = 0;
      for (let i = 0; i < chapters.length; i += 1) {
        if (word < seen + chapters[i].words) { chapter = i; within = word - seen; break; }
        seen += chapters[i].words;
      }
    }
    return { key, name, at, hint, word, chapter, within };
  });
}
