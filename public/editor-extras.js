// Magnolia Margin editor extras: command palette, synonym bubble, writing
// sprints, typewriter scrolling, reading lenses (long sentences, dialogue),
// read aloud, writing streaks, character tracker and dialog focus handling.
//
// Loaded after editor-tools.js and uses its helpers (window.mmTools) as well
// as the editor's globals (editor, buildTextIndex, rangeForOffsets, …).
(function () {
  "use strict";

  const T = window.mmTools;
  if (!T) return;
  const { el, createModal, openModal, closeModal, openModals } = T;
  const $ = (id) => document.getElementById(id);
  const isMac = /Mac|iPhone|iPad/.test(navigator.platform || "");
  const primaryKey = (event) => (isMac ? event.metaKey : event.ctrlKey);
  const WORD_RE = /[A-Za-z](?:[A-Za-z'’-]*[A-Za-z])?/g;
  const store = {
    get(key, fallback) { try { const value = localStorage.getItem(key); return value == null ? fallback : JSON.parse(value); } catch { return fallback; } },
    set(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); } catch {} },
  };
  const highlightsSupported = () => Boolean(window.CSS && CSS.highlights && typeof Highlight === "function");
  const sectionsList = () => Array.from(editor.querySelectorAll(":scope > .mm-section"));

  // ---------------------------------------------------------- dialog focus
  // Keep keyboard focus inside whichever dialog is open, and hand it back to
  // the control that opened the dialog when it closes.
  const FOCUSABLE = "a[href],button:not([disabled]),input:not([disabled]):not([type=hidden]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex='-1'])";
  const returnFocus = new WeakMap();
  function visibleFocusables(root) {
    return Array.from(root.querySelectorAll(FOCUSABLE)).filter((node) => node.offsetParent !== null || node === document.activeElement);
  }
  function topDialog() {
    const open = Array.from(document.querySelectorAll(".modal-backdrop.open, .palette-backdrop.open"));
    return open[open.length - 1] || null;
  }
  function watchDialog(backdrop) {
    if (backdrop.dataset.mmWatched) return;
    backdrop.dataset.mmWatched = "1";
    let wasOpen = backdrop.classList.contains("open");
    new MutationObserver(() => {
      const isOpen = backdrop.classList.contains("open");
      if (isOpen === wasOpen) return;
      wasOpen = isOpen;
      if (isOpen) {
        const active = document.activeElement;
        if (active && !backdrop.contains(active)) returnFocus.set(backdrop, active);
        setTimeout(() => {
          if (!backdrop.contains(document.activeElement)) {
            const first = visibleFocusables(backdrop)[0];
            if (first) first.focus();
          }
        }, 60);
      } else {
        const target = returnFocus.get(backdrop);
        returnFocus.delete(backdrop);
        if (target && document.contains(target) && !topDialog()) setTimeout(() => target.focus({ preventScroll: true }), 0);
      }
    }).observe(backdrop, { attributes: true, attributeFilter: ["class"] });
  }
  document.querySelectorAll(".modal-backdrop").forEach(watchDialog);
  new MutationObserver((records) => {
    for (const record of records) for (const node of record.addedNodes) {
      if (node.nodeType === 1 && (node.classList.contains("modal-backdrop") || node.classList.contains("palette-backdrop"))) watchDialog(node);
    }
  }).observe(document.body, { childList: true });
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Tab") return;
    const dialog = topDialog();
    if (!dialog) return;
    const items = visibleFocusables(dialog);
    if (!items.length) { event.preventDefault(); return; }
    const first = items[0], last = items[items.length - 1];
    if (!dialog.contains(document.activeElement)) { event.preventDefault(); first.focus(); return; }
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
  }, true);

  // ------------------------------------------------------------ view menu
  const viewButton = el("button", { class: "utility-button", type: "button", id: "viewToolButton", title: "Reading lenses, typewriter scrolling and read aloud", "aria-haspopup": "true", "aria-expanded": "false", text: "View" });
  const sprintButton = el("button", { class: "utility-button", type: "button", id: "sprintToolButton", title: "Start a timed writing sprint", text: "Sprint" });
  const paletteButton = el("button", { class: "utility-button icon-only", type: "button", id: "paletteToolButton", title: "Command palette (" + T.mod + "+K)", "aria-label": "Command palette", text: isMac ? "⌘" : "⌨" });
  T.utility.insertBefore(viewButton, T.utilityButtons.focus);
  T.utility.insertBefore(sprintButton, T.utilityButtons.focus);
  T.utility.insertBefore(paletteButton, T.utilityButtons.theme);

  const viewMenu = el("div", { class: "view-menu", id: "viewMenu", role: "menu", hidden: true });
  document.body.appendChild(viewMenu);
  const viewState = Object.assign({ typewriter: false, lens: false, dialogue: false, smart: false }, store.get("mm.view", {}));
  function viewToggle(key, label, note) {
    const input = el("input", { type: "checkbox", id: "view-" + key, role: "menuitemcheckbox" });
    input.checked = Boolean(viewState[key]);
    input.addEventListener("change", () => setView(key, input.checked));
    return el("label", { class: "view-option", for: "view-" + key }, [input, el("span", {}, [el("strong", { text: label }), el("small", { text: note })])]);
  }
  viewMenu.append(
    viewToggle("typewriter", "Typewriter scrolling", "Keep the line you are writing in the middle of the page"),
    viewToggle("lens", "Readability lens", "Tint long sentences: amber over 25 words, red over 40"),
    viewToggle("dialogue", "Highlight dialogue", "Shade everything inside quotation marks"),
    viewToggle("smart", "Smart quotes and dashes", "Turn \" and ' into curly quotes and -- into an em dash as you type"),
    el("div", { class: "view-divider" }),
    el("button", { type: "button", class: "view-action", id: "readAloudButton", role: "menuitem", text: "▶ Read aloud", onclick: () => { closeViewMenu(); startReading(); } }),
    el("label", { class: "view-rate" }, ["Voice speed", el("input", { type: "range", id: "readRate", min: "0.6", max: "1.6", step: "0.1", value: String(store.get("mm.readRate", 1)), oninput: (event) => store.set("mm.readRate", Number(event.target.value)) })]),
  );
  function positionMenu(menu, anchor) {
    const rect = anchor.getBoundingClientRect();
    menu.style.top = Math.round(rect.bottom + 6 + window.scrollY) + "px";
    menu.style.left = Math.round(Math.max(8, Math.min(window.innerWidth - menu.offsetWidth - 8, rect.right - menu.offsetWidth)) + window.scrollX) + "px";
  }
  function openViewMenu() {
    viewMenu.hidden = false;
    viewButton.setAttribute("aria-expanded", "true");
    positionMenu(viewMenu, viewButton);
    const first = viewMenu.querySelector("input");
    if (first) first.focus();
  }
  function closeViewMenu() {
    viewMenu.hidden = true;
    viewButton.setAttribute("aria-expanded", "false");
  }
  viewButton.addEventListener("click", () => (viewMenu.hidden ? openViewMenu() : closeViewMenu()));
  document.addEventListener("mousedown", (event) => {
    if (!viewMenu.hidden && !viewMenu.contains(event.target) && event.target !== viewButton) closeViewMenu();
  });
  function setView(key, on) {
    viewState[key] = Boolean(on);
    store.set("mm.view", viewState);
    const box = $("view-" + key);
    if (box) box.checked = viewState[key];
    viewButton.classList.toggle("active", ["typewriter", "lens", "dialogue"].some((name) => viewState[name]));
    if (key === "typewriter") { document.body.classList.toggle("typewriter-mode", viewState.typewriter); if (on) centerCaret(); }
    else if (key !== "smart") paintLenses();
  }

  // ------------------------------------------------------ typewriter mode
  function scrollParent(node) {
    let current = node;
    while (current && current !== document.body) {
      const style = getComputedStyle(current);
      if (/(auto|scroll)/.test(style.overflowY) && current.scrollHeight > current.clientHeight + 2) return current;
      current = current.parentElement;
    }
    return document.scrollingElement || document.documentElement;
  }
  function caretRect() {
    const selection = window.getSelection();
    if (!selection.rangeCount || !editor.contains(selection.anchorNode)) return null;
    const range = selection.getRangeAt(0).cloneRange();
    range.collapse(false);
    let rect = range.getClientRects()[0];
    if (!rect) {
      const node = range.startContainer.nodeType === 1 ? range.startContainer : range.startContainer.parentElement;
      rect = node && node.getBoundingClientRect();
    }
    return rect || null;
  }
  let typewriterFrame = 0;
  function centerCaret() {
    if (!viewState.typewriter) return;
    cancelAnimationFrame(typewriterFrame);
    typewriterFrame = requestAnimationFrame(() => {
      const rect = caretRect();
      if (!rect) return;
      const scroller = scrollParent(editor);
      const isPage = scroller === document.scrollingElement || scroller === document.documentElement;
      const viewTop = isPage ? 0 : scroller.getBoundingClientRect().top;
      const viewHeight = isPage ? window.innerHeight : scroller.clientHeight;
      const target = viewTop + viewHeight * 0.45;
      const delta = rect.top - target;
      if (Math.abs(delta) > 6) scroller.scrollBy({ top: delta, behavior: "smooth" });
    });
  }
  editor.addEventListener("input", centerCaret);
  editor.addEventListener("keyup", (event) => { if (/^(Arrow|Page|Home|End|Enter)/.test(event.key)) centerCaret(); });
  editor.addEventListener("click", centerCaret);

  // ------------------------------------------------------ smart typography
  // Curly quotes chosen from the character before the caret, and "--" → "—".
  function charBeforeCaret() {
    const selection = window.getSelection();
    if (!selection.rangeCount) return "";
    const range = selection.getRangeAt(0);
    const probe = document.createRange();
    probe.selectNodeContents(range.startContainer.nodeType === 3 ? range.startContainer.parentElement.closest("p,h1,h2,h3,h4,h5,h6,blockquote,li") || editor : range.startContainer);
    probe.setEnd(range.startContainer, range.startOffset);
    const before = probe.toString();
    return before.slice(-1);
  }
  function smartQuote(kind, previous) {
    const opening = !previous || /[\s(\[{—–“‘\u00a0]/.test(previous);
    if (kind === '"') return opening ? "“" : "”";
    return opening ? "‘" : "’";
  }
  editor.addEventListener("beforeinput", (event) => {
    if (!viewState.smart || event.inputType !== "insertText" || !event.data) return;
    const selection = window.getSelection();
    if (event.data === '"' || event.data === "'") {
      event.preventDefault();
      document.execCommand("insertText", false, smartQuote(event.data, selection.isCollapsed ? charBeforeCaret() : ""));
    } else if (event.data === "-" && selection.isCollapsed && charBeforeCaret() === "-" && typeof selection.modify === "function") {
      event.preventDefault();
      selection.modify("extend", "backward", "character");
      document.execCommand("insertText", false, "—");
    }
  });

  // --------------------------------------------------------------- lenses
  function sentenceSpans(text) {
    const spans = [];
    const re = /[^.!?\n]+(?:[.!?]+["”’)]*|$)/g;
    let match;
    while ((match = re.exec(text))) {
      if (!match[0].length) { re.lastIndex += 1; continue; }
      const lead = match[0].length - match[0].trimStart().length;
      const body = match[0].trim();
      if (!body) continue;
      spans.push({ start: match.index + lead, end: match.index + lead + body.length, words: (body.match(WORD_RE) || []).length });
    }
    return spans;
  }
  function dialogueSpans(text) {
    const spans = [];
    const re = /[“"][^”"\n]*[”"]/g;
    let match;
    while ((match = re.exec(text))) spans.push({ start: match.index, end: match.index + match[0].length });
    return spans;
  }
  function paintLenses() {
    if (!highlightsSupported()) return;
    ["mm-lens-long", "mm-lens-verylong", "mm-dialogue"].forEach((name) => CSS.highlights.delete(name));
    if (!viewState.lens && !viewState.dialogue) return;
    const index = buildTextIndex();
    const toRanges = (spans) => spans.map((span) => rangeForOffsets(index, span.start, span.end)).filter(Boolean);
    if (viewState.lens) {
      const spans = sentenceSpans(index.text);
      CSS.highlights.set("mm-lens-long", new Highlight(...toRanges(spans.filter((s) => s.words > 25 && s.words <= 40))));
      CSS.highlights.set("mm-lens-verylong", new Highlight(...toRanges(spans.filter((s) => s.words > 40))));
    }
    if (viewState.dialogue) CSS.highlights.set("mm-dialogue", new Highlight(...toRanges(dialogueSpans(index.text))));
  }
  let lensTimer = 0;
  editor.addEventListener("input", () => {
    if (!viewState.lens && !viewState.dialogue) return;
    clearTimeout(lensTimer);
    lensTimer = setTimeout(paintLenses, 450);
  });
  document.addEventListener("mm:project-loaded", () => setTimeout(paintLenses, 50));

  // ----------------------------------------------------------- read aloud
  const readerBar = el("div", { class: "reader-bar", id: "readerBar", role: "status", hidden: true }, [
    el("span", { class: "reader-dot", "aria-hidden": "true" }),
    el("span", { id: "readerText", text: "Reading aloud…" }),
    el("button", { type: "button", class: "reader-button", id: "readerPause", text: "Pause", onclick: () => togglePause() }),
    el("button", { type: "button", class: "reader-button", id: "readerStop", text: "Stop", onclick: () => stopReading() }),
  ]);
  document.body.appendChild(readerBar);
  let reading = null;
  function readingSource() {
    const index = buildTextIndex();
    const selection = window.getSelection();
    if (selection.rangeCount && !selection.isCollapsed && editor.contains(selection.anchorNode)) {
      const offsets = getSelectionOffsets();
      if (offsets && offsets.end > offsets.start) return { index, start: offsets.start, end: offsets.end, label: "selection" };
    }
    const active = editor.querySelector(".mm-section-active") || editor;
    const local = buildTextIndex(active);
    const firstNode = local.nodes[0] && local.nodes[0].node;
    const start = firstNode ? ((index.nodes.find((item) => item.node === firstNode) || {}).start || 0) : 0;
    let from = start;
    // Start from the caret when it sits inside the chapter.
    if (selection.rangeCount && editor.contains(selection.anchorNode)) {
      const offsets = getSelectionOffsets();
      if (offsets && offsets.start > start && offsets.start < start + local.text.length) from = offsets.start;
    }
    return { index, start: from, end: start + local.text.length, label: active === editor ? "manuscript" : "chapter" };
  }
  function startReading() {
    if (!("speechSynthesis" in window) || typeof SpeechSynthesisUtterance !== "function") {
      showToast("Read aloud is not supported in this browser.");
      return;
    }
    stopReading(true);
    const source = readingSource();
    const text = source.index.text.slice(source.start, source.end);
    const queue = sentenceSpans(text).map((span) => ({ start: source.start + span.start, end: source.start + span.end }));
    if (!queue.length) { showToast("There is nothing to read here yet."); return; }
    reading = { queue, position: 0, paused: false, label: source.label };
    readerBar.hidden = false;
    document.body.classList.add("reading-aloud");
    speakNext();
  }
  function speakNext() {
    if (!reading) return;
    if (reading.position >= reading.queue.length) { stopReading(); showToast("Finished reading."); return; }
    const item = reading.queue[reading.position];
    const index = buildTextIndex();
    const sentence = index.text.slice(item.start, item.end);
    const range = rangeForOffsets(index, item.start, item.end);
    if (range && highlightsSupported()) CSS.highlights.set("mm-reading", new Highlight(range));
    if (range && typeof scrollRangeIntoEditor === "function") scrollRangeIntoEditor(range);
    $("readerText").textContent = "Reading the " + reading.label + " · sentence " + (reading.position + 1) + " of " + reading.queue.length;
    const utterance = new SpeechSynthesisUtterance(sentence);
    utterance.rate = Number(store.get("mm.readRate", 1)) || 1;
    utterance.lang = document.documentElement.lang || "en";
    const current = reading;
    utterance.onend = () => { if (reading === current && !reading.paused) { reading.position += 1; speakNext(); } };
    utterance.onerror = (event) => { if (reading === current && event.error !== "interrupted" && event.error !== "canceled") { stopReading(); showToast("Read aloud stopped: " + event.error + "."); } };
    speechSynthesis.speak(utterance);
  }
  function togglePause() {
    if (!reading) return;
    if (reading.paused) {
      reading.paused = false;
      $("readerPause").textContent = "Pause";
      speakNext();
    } else {
      reading.paused = true;
      $("readerPause").textContent = "Resume";
      speechSynthesis.cancel();
    }
  }
  function stopReading(silent) {
    if ("speechSynthesis" in window) speechSynthesis.cancel();
    reading = null;
    readerBar.hidden = true;
    $("readerPause").textContent = "Pause";
    document.body.classList.remove("reading-aloud");
    if (highlightsSupported()) CSS.highlights.delete("mm-reading");
    if (!silent) editor.focus({ preventScroll: true });
  }
  window.mmReader = { start: startReading, stop: stopReading, state: () => reading };

  // -------------------------------------------------------- synonym bubble
  const bubble = el("div", { class: "synonym-bubble", id: "synonymBubble", role: "toolbar", "aria-label": "Synonyms", hidden: true });
  document.body.appendChild(bubble);
  bubble.addEventListener("mousedown", (event) => event.preventDefault()); // keep the selection
  let bubbleTimer = 0;
  let bubbleRange = null;
  function hideBubble() { bubble.hidden = true; bubbleRange = null; }
  function showBubbleFor(range, word) {
    const options = window.thesaurus ? window.thesaurus.synonymsFor(word, 6) : [];
    if (!options.length) { hideBubble(); return; }
    bubble.replaceChildren(el("span", { class: "bubble-label", text: "Try" }));
    options.forEach((option) => bubble.append(el("button", { type: "button", class: "bubble-chip", text: option, onclick: () => replaceSelectionWith(option) })));
    bubbleRange = range.cloneRange();
    bubble.hidden = false;
    const rect = range.getBoundingClientRect();
    bubble.style.top = Math.round(rect.bottom + 8 + window.scrollY) + "px";
    bubble.style.left = Math.round(Math.max(8, Math.min(window.innerWidth - bubble.offsetWidth - 8, rect.left + rect.width / 2 - bubble.offsetWidth / 2)) + window.scrollX) + "px";
  }
  function replaceSelectionWith(text) {
    if (!bubbleRange) return;
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(bubbleRange);
    editor.focus({ preventScroll: true });
    if (!document.execCommand("insertText", false, text)) {
      bubbleRange.deleteContents();
      bubbleRange.insertNode(document.createTextNode(text));
      editor.dispatchEvent(new Event("input", { bubbles: true }));
    }
    hideBubble();
  }
  function selectedWord() {
    const selection = window.getSelection();
    if (!selection.rangeCount || selection.isCollapsed || !editor.contains(selection.anchorNode) || !editor.contains(selection.focusNode)) return null;
    const text = selection.toString().trim();
    if (!/^[A-Za-z][A-Za-z'’-]{1,30}$/.test(text)) return null;
    return { range: selection.getRangeAt(0), word: text };
  }
  document.addEventListener("selectionchange", () => {
    clearTimeout(bubbleTimer);
    bubbleTimer = setTimeout(() => {
      const found = selectedWord();
      if (found) showBubbleFor(found.range, found.word); else if (!bubble.matches(":hover")) hideBubble();
    }, 280);
  });
  editor.addEventListener("scroll", hideBubble, { passive: true });
  window.addEventListener("resize", hideBubble);
  function synonymsForSelection() {
    const found = selectedWord();
    if (!found) { showToast("Select a single word in the manuscript first."); return; }
    showBubbleFor(found.range, found.word);
    if (bubble.hidden) showToast("No suggestions for “" + found.word + "” yet.");
  }

  // ------------------------------------------------------------- sprints
  const sprintModal = createModal("sprint", "Writing sprint", "Pick a length, write without stopping, and see how far you got.");
  const sprintTarget = el("input", { class: "settings-field", id: "sprintTarget", type: "number", min: "0", step: "50", placeholder: "Word target (optional)" });
  const sprintHistory = el("div", { class: "sprint-history", id: "sprintHistory" });
  const durations = [5, 10, 15, 25, 45];
  sprintModal.body.append(
    el("div", { class: "sprint-durations", role: "group", "aria-label": "Sprint length" }, durations.map((minutes) => el("button", { type: "button", class: "sprint-duration", "data-minutes": String(minutes), text: minutes + " min", onclick: () => startSprint(minutes) }))),
    sprintTarget,
    el("h3", { class: "tool-subhead", text: "Recent sprints" }),
    sprintHistory,
  );
  const sprintChip = el("button", { type: "button", class: "sprint-chip", id: "sprintChip", hidden: true, title: "Click to end the sprint early" }, [
    el("span", { class: "sprint-ring", "aria-hidden": "true" }),
    el("span", { id: "sprintClock", text: "" }),
    el("span", { id: "sprintWords", class: "sprint-words", text: "" }),
  ]);
  $("wordCount").before(sprintChip);
  let sprint = store.get("mm.sprint", null);
  let sprintTick = 0;
  function sprintKey() { return "mm.sprints"; }
  function renderSprintHistory() {
    const list = store.get(sprintKey(), []);
    sprintHistory.replaceChildren();
    if (!list.length) { sprintHistory.append(el("p", { class: "tool-note", text: "No sprints yet. Your best runs will show up here." })); return; }
    const best = Math.max(...list.map((item) => item.words));
    list.slice(0, 8).forEach((item) => {
      sprintHistory.append(el("div", { class: "sprint-row" + (item.words === best && best > 0 ? " best" : "") }, [
        el("span", { text: new Date(item.at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) }),
        el("span", { text: item.minutes + " min" }),
        el("strong", { text: item.words.toLocaleString() + " words" }),
        el("span", { text: Math.round(item.words / Math.max(1, item.minutes)) + " wpm" + (item.words === best && best > 0 ? " · best" : "") }),
      ]));
    });
  }
  function startSprint(minutes) {
    const target = Math.max(0, Number(sprintTarget.value) || 0);
    sprint = { minutes, target, startedAt: Date.now(), endsAt: Date.now() + minutes * 60000, baseline: T.currentWords(), projectId: activeProjectId };
    store.set("mm.sprint", sprint);
    closeModal(sprintModal.backdrop);
    runSprintClock();
    editor.focus({ preventScroll: true });
    showToast(minutes + "-minute sprint started. Go!");
  }
  function sprintWords() {
    if (!sprint || String(sprint.projectId) !== String(activeProjectId)) return 0;
    return Math.max(0, T.currentWords() - sprint.baseline);
  }
  function formatClock(ms) {
    const total = Math.max(0, Math.ceil(ms / 1000));
    return Math.floor(total / 60) + ":" + String(total % 60).padStart(2, "0");
  }
  function runSprintClock() {
    clearInterval(sprintTick);
    if (!sprint) { sprintChip.hidden = true; sprintButton.classList.remove("active"); return; }
    sprintChip.hidden = false;
    sprintButton.classList.add("active");
    const update = () => {
      if (!sprint) return;
      const left = sprint.endsAt - Date.now();
      const words = sprintWords();
      $("sprintClock").textContent = formatClock(left);
      $("sprintWords").textContent = "+" + words.toLocaleString() + (sprint.target ? " / " + sprint.target.toLocaleString() : "");
      const done = 1 - Math.max(0, left) / (sprint.minutes * 60000);
      sprintChip.style.setProperty("--sprint-progress", String(Math.round(done * 360)) + "deg");
      if (left <= 0) finishSprint();
    };
    update();
    sprintTick = setInterval(update, 1000);
  }
  function finishSprint(early) {
    if (!sprint) return;
    clearInterval(sprintTick);
    const words = sprintWords();
    const minutes = early ? Math.max(1, Math.round((Date.now() - sprint.startedAt) / 60000)) : sprint.minutes;
    const target = sprint.target;
    const list = store.get(sprintKey(), []);
    const best = list.reduce((max, item) => Math.max(max, item.words), 0);
    list.unshift({ at: new Date().toISOString(), minutes, words, target });
    store.set(sprintKey(), list.slice(0, 30));
    sprint = null;
    store.set("mm.sprint", null);
    runSprintClock();
    const hitTarget = target && words >= target;
    const personalBest = words > best && words > 0;
    showSprintResult(words, minutes, target, hitTarget, personalBest);
  }
  const resultModal = createModal("sprintResult", "Sprint complete", "");
  function showSprintResult(words, minutes, target, hitTarget, personalBest) {
    resultModal.body.replaceChildren(
      el("div", { class: "sprint-result" }, [
        el("div", { class: "sprint-big", text: words.toLocaleString() }),
        el("div", { class: "sprint-sub", text: "words in " + minutes + " minute" + (minutes === 1 ? "" : "s") + " · " + Math.round(words / Math.max(1, minutes)) + " per minute" }),
        target ? el("p", { class: "tool-note", text: hitTarget ? "You hit your target of " + target.toLocaleString() + " words." : (target - words).toLocaleString() + " words short of your " + target.toLocaleString() + "-word target. Still: words on the page." }) : null,
        personalBest ? el("p", { class: "sprint-badge", text: "New personal best" }) : null,
      ]),
      el("div", { class: "tool-actions" }, [
        el("button", { type: "button", class: "issue-action", text: "Another sprint", onclick: () => { closeModal(resultModal.backdrop); openSprint(); } }),
        el("button", { type: "button", class: "primary", id: "sprintDone", text: "Back to writing", onclick: () => { closeModal(resultModal.backdrop); editor.focus({ preventScroll: true }); } }),
      ]),
    );
    if (hitTarget || personalBest) celebrate();
    openModal(resultModal.backdrop);
  }
  function celebrate() {
    if (window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const layer = el("div", { class: "confetti", "aria-hidden": "true" });
    const colours = ["#745248", "#c9a27e", "#8d5a97", "#6f8f5f", "#b3563f", "#4f7a8a"];
    for (let i = 0; i < 70; i += 1) {
      layer.append(el("i", { style: `left:${Math.random() * 100}%;background:${colours[i % colours.length]};animation-delay:${Math.random() * 0.6}s;animation-duration:${1.6 + Math.random() * 1.4}s;transform:rotate(${Math.random() * 360}deg)` }));
    }
    document.body.appendChild(layer);
    setTimeout(() => layer.remove(), 3600);
  }
  function openSprint() {
    if (sprint) {
      if (window.confirm("End the current sprint now?")) finishSprint(true);
      return;
    }
    renderSprintHistory();
    openModal(sprintModal.backdrop);
  }
  sprintButton.addEventListener("click", openSprint);
  sprintChip.addEventListener("click", openSprint);
  if (sprint && sprint.endsAt > Date.now()) runSprintClock();
  else if (sprint) { sprint = null; store.set("mm.sprint", null); }
  window.mmSprint = { start: startSprint, finish: finishSprint, state: () => sprint };

  // ------------------------------------------------ activity & streaks
  // Record each day's net words per project, from the first and latest
  // word count seen that day.
  function dayKey(date) {
    const d = date || new Date();
    return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
  }
  function activityKey() { return "mm.activity." + String(activeProjectId || ""); }
  function recordActivity() {
    if (!activeProjectId) return;
    const log = store.get(activityKey(), {});
    const today = dayKey();
    const words = T.currentWords();
    if (!log[today]) {
      const previous = Object.keys(log).sort().pop();
      log[today] = { start: previous ? log[previous].last : words, last: words };
    } else log[today].last = words;
    const keys = Object.keys(log).sort();
    while (keys.length > 400) delete log[keys.shift()];
    store.set(activityKey(), log);
  }
  document.addEventListener("mm:project-loaded", () => setTimeout(recordActivity, 0));
  document.addEventListener("mm:saved", recordActivity);
  function activitySummary() {
    const log = store.get(activityKey(), {});
    const net = (key) => (log[key] ? log[key].last - log[key].start : 0);
    const days = [];
    const today = new Date();
    for (let i = 83; i >= 0; i -= 1) {
      const date = new Date(today.getFullYear(), today.getMonth(), today.getDate() - i);
      days.push({ key: dayKey(date), date, words: net(dayKey(date)) });
    }
    let streak = 0;
    for (let i = days.length - 1; i >= 0; i -= 1) {
      if (days[i].words > 0) streak += 1;
      else if (i === days.length - 1) continue; // today may not have started yet
      else break;
    }
    const week = days.slice(-7).reduce((sum, day) => sum + Math.max(0, day.words), 0);
    return { days, streak, week };
  }

  // Character tracker: how often each detected name appears in each chapter.
  function characterRows() {
    const analysis = (typeof currentAnalysis !== "undefined" && currentAnalysis) || {};
    const names = (analysis.names || []).slice(0, 8).map((item) => item.word);
    if (!names.length) return null;
    const chapters = sectionsList().map((section, index) => ({
      title: section.firstElementChild && /^H[1-6]$/.test(section.firstElementChild.tagName) ? sectionTitle(section, index) : "Opening",
      text: buildTextIndex(section).text,
    }));
    if (!chapters.length) chapters.push({ title: "Manuscript", text: buildTextIndex().text });
    return {
      chapters,
      rows: names.map((name) => {
        const re = new RegExp("\\b" + name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\b", "g");
        return { name, counts: chapters.map((chapter) => (chapter.text.match(re) || []).length) };
      }),
    };
  }

  (window.mmInsightsHooks = window.mmInsightsHooks || []).push((container) => {
    const summary = activitySummary();
    container.append(el("h3", { class: "tool-subhead", text: "Writing streak" }));
    const most = Math.max(1, ...summary.days.map((day) => day.words));
    const grid = el("div", { class: "activity-grid", id: "activityGrid", role: "img", "aria-label": "Words written each day for the last 12 weeks" });
    // Rows are weekdays (Monday first), so pad the first column.
    const offset = (summary.days[0].date.getDay() + 6) % 7;
    for (let i = 0; i < offset; i += 1) grid.append(el("span", { class: "activity-pad", "aria-hidden": "true" }));
    summary.days.forEach((day) => {
      const level = day.words <= 0 ? 0 : Math.min(4, Math.ceil((day.words / most) * 4));
      grid.append(el("span", { class: "activity-cell level-" + level, title: day.date.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" }) + ": " + (day.words > 0 ? "+" + day.words.toLocaleString() + " words" : "no new words") }));
    });
    container.append(el("div", { class: "activity-wrap" }, [
      grid,
      el("div", { class: "activity-stats" }, [
        el("div", {}, [el("strong", { id: "streakDays", text: String(summary.streak) }), el("span", { text: summary.streak === 1 ? "day streak" : "day streak" })]),
        el("div", {}, [el("strong", { text: summary.week.toLocaleString() }), el("span", { text: "words this week" })]),
      ]),
    ]));
    const characters = characterRows();
    if (characters && characters.chapters.length) {
      container.append(el("h3", { class: "tool-subhead", text: "Characters by chapter" }));
      const peak = Math.max(1, ...characters.rows.flatMap((row) => row.counts));
      const table = el("div", { class: "character-table", style: "--chapters:" + characters.chapters.length });
      table.append(el("span", { class: "character-head" }), ...characters.chapters.map((chapter, index) => el("span", { class: "character-head", title: chapter.title, text: String(index + 1) })));
      characters.rows.forEach((row) => {
        table.append(el("button", { type: "button", class: "character-name", text: row.name, title: "Find “" + row.name + "”", onclick: () => { closeModal($("insightsBackdrop")); T.openFindBar(row.name, { wholeWord: true, matchCase: true }); } }));
        row.counts.forEach((count, index) => {
          const level = count ? 0.18 + 0.82 * (count / peak) : 0;
          table.append(el("span", { class: "character-cell" + (level > 0.5 ? " strong" : ""), title: row.name + " · " + characters.chapters[index].title + ": " + count, style: "--level:" + level.toFixed(2) }, count ? String(count) : ""));
        });
      });
      container.append(table);
    }
  });

  // --------------------------------------------------- chapter reordering
  // Top-level chapters in Contents can be dragged into a new order, or moved
  // with Alt+Shift+↑/↓ while focused. One undo restores the old order.
  const outlineList = $("outlineList");
  function headingSections() {
    return sectionsList().map((section, index) => ({ section, index, titled: Boolean(section.firstElementChild && /^H[1-6]$/.test(section.firstElementChild.tagName)) }));
  }
  function firstMovableIndex() {
    const list = headingSections();
    return list.length && !list[0].titled ? 1 : 0;
  }
  function moveChapter(from, to) {
    const list = headingSections();
    const min = firstMovableIndex();
    if (from === to || from < min || to < min || from >= list.length || to >= list.length || !list[from].titled) return false;
    const title = sectionTitle(list[from].section, from);
    T.runBulkChange("Moved “" + title + "”", () => {
      const node = list[from].section;
      const anchor = list[to].section;
      if (to > from) anchor.after(node); else anchor.before(node);
      normalizeSections(true);
      refreshOutline();
      setActiveSection(to, false);
      return 1;
    });
    requestAnimationFrame(() => {
      const target = outlineList.querySelector('.outline-item[data-chapter-index="' + to + '"]');
      if (target) target.focus({ preventScroll: true });
    });
    return true;
  }
  function decorateOutline() {
    const list = headingSections();
    const min = firstMovableIndex();
    const starters = new Map(list.filter((item) => item.titled).map((item) => [item.section.firstElementChild, item.index]));
    const headings = Array.from(editor.querySelectorAll("h1,h2,h3,h4,h5,h6"));
    outlineList.querySelectorAll(".outline-item").forEach((button) => {
      const heading = headings[Number(button.dataset.headingIndex)];
      const chapter = starters.get(heading);
      if (chapter === undefined || chapter < min || list.length - min < 2) return;
      button.dataset.chapterIndex = String(chapter);
      button.draggable = true;
      button.classList.add("movable");
      button.setAttribute("aria-description", "Drag, or press Alt+Shift+Up or Down, to move this chapter");
    });
  }
  new MutationObserver(() => {
    if (!outlineList.querySelector(".outline-item.movable, .outline-item[data-chapter-index]")) decorateOutline();
  }).observe(outlineList, { childList: true });
  decorateOutline();
  let dragFrom = -1;
  outlineList.addEventListener("dragstart", (event) => {
    const item = event.target.closest(".outline-item.movable");
    if (!item) return;
    dragFrom = Number(item.dataset.chapterIndex);
    item.classList.add("dragging");
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", item.textContent);
  });
  outlineList.addEventListener("dragover", (event) => {
    const item = event.target.closest(".outline-item.movable");
    if (dragFrom < 0 || !item) return;
    event.preventDefault();
    outlineList.querySelectorAll(".drop-before,.drop-after").forEach((node) => node.classList.remove("drop-before", "drop-after"));
    const to = Number(item.dataset.chapterIndex);
    if (to !== dragFrom) item.classList.add(to > dragFrom ? "drop-after" : "drop-before");
  });
  outlineList.addEventListener("dragleave", (event) => {
    const item = event.target.closest(".outline-item");
    if (item) item.classList.remove("drop-before", "drop-after");
  });
  outlineList.addEventListener("drop", (event) => {
    const item = event.target.closest(".outline-item.movable");
    if (dragFrom < 0 || !item) return;
    event.preventDefault();
    const to = Number(item.dataset.chapterIndex);
    const from = dragFrom;
    dragFrom = -1;
    moveChapter(from, to);
  });
  outlineList.addEventListener("dragend", () => {
    dragFrom = -1;
    outlineList.querySelectorAll(".dragging,.drop-before,.drop-after").forEach((node) => node.classList.remove("dragging", "drop-before", "drop-after"));
  });
  outlineList.addEventListener("keydown", (event) => {
    const item = event.target.closest(".outline-item.movable");
    if (!item || !event.altKey || !event.shiftKey || (event.key !== "ArrowUp" && event.key !== "ArrowDown")) return;
    event.preventDefault();
    event.stopPropagation();
    const from = Number(item.dataset.chapterIndex);
    moveChapter(from, from + (event.key === "ArrowUp" ? -1 : 1));
  });
  window.mmChapters = { move: moveChapter };
  T.addShortcut("Alt + Shift + ↑ / Alt + Shift + ↓", "Move the focused chapter in Contents");

  // ------------------------------------------------------ command palette
  const paletteInput = el("input", { id: "paletteInput", class: "palette-input", type: "text", placeholder: "Type a command or chapter…", autocomplete: "off", "aria-label": "Command", role: "combobox", "aria-controls": "paletteList", "aria-expanded": "true" });
  const paletteList = el("div", { id: "paletteList", class: "palette-list", role: "listbox" });
  const palette = el("div", { class: "palette-backdrop", id: "paletteBackdrop" }, [
    el("section", { class: "palette", role: "dialog", "aria-modal": "true", "aria-label": "Command palette" }, [paletteInput, paletteList, el("div", { class: "palette-foot", text: "↑↓ to move · Enter to run · Esc to close" })]),
  ]);
  document.body.appendChild(palette);
  watchDialog(palette);
  palette.addEventListener("mousedown", (event) => { if (event.target === palette) closePalette(); });
  const click = (id) => () => { const node = $(id); if (node) node.click(); };
  function commands() {
    const list = [
      { label: "Analyse manuscript", hint: T.mod + "+Enter", run: () => analyseProject() },
      { label: "Analyse current chapter", hint: T.mod + "+Shift+Enter", run: () => analyseChapter() },
      { label: "Find in manuscript", hint: T.mod + "+F", run: () => T.openFindBar("") },
      { label: "Find and replace", hint: T.mod + "+H", run: () => T.openFindBar("", { replace: true }) },
      { label: "Synonyms for the selected word", hint: "", run: synonymsForSelection, keepSelection: true },
      { label: "Rewrite: change tense or point of view", run: click("rewriteToolButton") },
      { label: "Manuscript insights", run: () => T.showInsights() },
      { label: "Snapshots and history", run: () => T.openHistory() },
      { label: "Save a snapshot now", run: () => { window.mmSnapshots.add("Snapshot from command palette", undefined, { force: true }); showToast("Snapshot saved."); } },
      { label: "Start a writing sprint", run: openSprint },
      { label: "Read aloud from here", run: startReading },
      { label: "Stop reading aloud", run: () => stopReading() },
      { label: (viewState.typewriter ? "Turn off" : "Turn on") + " typewriter scrolling", run: () => setView("typewriter", !viewState.typewriter) },
      { label: (viewState.lens ? "Hide" : "Show") + " readability lens", run: () => setView("lens", !viewState.lens) },
      { label: (viewState.dialogue ? "Hide" : "Highlight") + " dialogue", run: () => setView("dialogue", !viewState.dialogue) },
      { label: "Toggle focus mode", hint: T.mod + "+.", run: () => T.setFocusMode(!document.body.classList.contains("focus-mode")) },
      { label: "Toggle night theme", run: () => T.setTheme(!document.body.classList.contains("theme-night")) },
      { label: "Save now", hint: T.mod + "+S", run: () => saveProject().then((ok) => { if (ok) showToast("Saved."); }) },
      { label: "Export as DOCX", run: () => exportProjectFile("docx") },
      { label: "Export as PDF", run: () => exportProjectFile("pdf") },
      { label: "Export as EPUB e-book", run: () => exportProjectFile("epub") },
      { label: "Export as Markdown", run: () => exportProjectFile("md") },
      { label: "Export as plain text", run: () => exportProjectFile("txt") },
      { label: "New project", run: () => createProject() },
      { label: "Keyboard shortcuts", hint: "?", run: () => T.openShortcuts() },
      { label: "All projects", run: () => { location.href = "/projects/"; } },
    ];
    const activeIndex = T.activeSectionIndex();
    if (activeIndex >= firstMovableIndex() && headingSections().length - firstMovableIndex() > 1) {
      list.push({ label: "Move this chapter earlier", run: () => { if (!moveChapter(activeIndex, activeIndex - 1)) showToast("This chapter is already first."); } });
      list.push({ label: "Move this chapter later", run: () => { if (!moveChapter(activeIndex, activeIndex + 1)) showToast("This chapter is already last."); } });
    }
    sectionsList().forEach((section, index) => {
      const heading = section.firstElementChild && /^H[1-6]$/.test(section.firstElementChild.tagName);
      list.push({ label: "Go to " + (heading ? sectionTitle(section, index) : "Opening"), hint: "Chapter " + (index + 1), run: () => { setMobilePane("writing"); setActiveSection(index, true); } });
    });
    return list;
  }
  function fuzzyScore(query, text) {
    if (!query) return 1;
    const q = query.toLowerCase(), t = text.toLowerCase();
    const direct = t.indexOf(q);
    if (direct >= 0) return 1000 - direct * 2 - (t.length - q.length) * 0.1 + (direct === 0 || t[direct - 1] === " " ? 50 : 0);
    let score = 0, position = 0, streak = 0;
    for (const ch of q) {
      const found = t.indexOf(ch, position);
      if (found < 0) return 0;
      streak = found === position ? streak + 1 : 0;
      score += 10 + streak * 5 - (found - position);
      position = found + 1;
    }
    return Math.max(1, score);
  }
  let paletteItems = [];
  let paletteCursor = 0;
  let savedSelection = null;
  function renderPalette() {
    const query = paletteInput.value.trim();
    paletteItems = commands().map((command) => ({ command, score: fuzzyScore(query, command.label + " " + (command.hint || "")) })).filter((item) => item.score > 0).sort((a, b) => b.score - a.score).slice(0, 12).map((item) => item.command);
    paletteCursor = Math.min(paletteCursor, Math.max(0, paletteItems.length - 1));
    paletteList.replaceChildren();
    if (!paletteItems.length) { paletteList.append(el("div", { class: "palette-empty", text: "No matching commands." })); return; }
    paletteItems.forEach((command, index) => {
      const option = el("div", { class: "palette-item" + (index === paletteCursor ? " active" : ""), role: "option", id: "palette-option-" + index, "aria-selected": String(index === paletteCursor) }, [el("span", { text: command.label }), command.hint ? el("kbd", { text: command.hint }) : null]);
      option.addEventListener("mousemove", () => { if (paletteCursor !== index) { paletteCursor = index; renderPalette(); } });
      option.addEventListener("click", () => runPaletteItem(index));
      paletteList.append(option);
    });
    paletteInput.setAttribute("aria-activedescendant", "palette-option-" + paletteCursor);
    const active = paletteList.querySelector(".active");
    if (active && active.scrollIntoView) active.scrollIntoView({ block: "nearest" });
  }
  function openPalette() {
    const selection = window.getSelection();
    savedSelection = selection.rangeCount && editor.contains(selection.anchorNode) ? selection.getRangeAt(0).cloneRange() : null;
    openModals().forEach(closeModal);
    closeViewMenu();
    paletteInput.value = "";
    paletteCursor = 0;
    palette.classList.add("open");
    renderPalette();
    paletteInput.focus();
  }
  function closePalette() { palette.classList.remove("open"); }
  function runPaletteItem(index) {
    const command = paletteItems[index];
    if (!command) return;
    closePalette();
    if (command.keepSelection && savedSelection) {
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(savedSelection);
    }
    setTimeout(() => command.run(), 10);
  }
  paletteInput.addEventListener("input", () => { paletteCursor = 0; renderPalette(); });
  paletteInput.addEventListener("keydown", (event) => {
    if (event.key === "ArrowDown") { event.preventDefault(); paletteCursor = (paletteCursor + 1) % Math.max(1, paletteItems.length); renderPalette(); }
    else if (event.key === "ArrowUp") { event.preventDefault(); paletteCursor = (paletteCursor - 1 + paletteItems.length) % Math.max(1, paletteItems.length); renderPalette(); }
    else if (event.key === "Enter") { event.preventDefault(); runPaletteItem(paletteCursor); }
    else if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); closePalette(); }
  });
  paletteButton.addEventListener("click", openPalette);
  window.mmPalette = { open: openPalette, close: closePalette, commands };

  document.addEventListener("keydown", (event) => {
    if (primaryKey(event) && !event.altKey && (event.key.toLowerCase() === "k" || (event.shiftKey && event.key.toLowerCase() === "p"))) {
      event.preventDefault();
      if (palette.classList.contains("open")) closePalette(); else openPalette();
      return;
    }
    if (event.key === "Escape") {
      if (palette.classList.contains("open")) { closePalette(); event.preventDefault(); event.stopImmediatePropagation(); return; }
      if (!viewMenu.hidden) { closeViewMenu(); viewButton.focus(); event.stopImmediatePropagation(); return; }
      if (!bubble.hidden) { hideBubble(); event.stopImmediatePropagation(); return; }
      if (reading) { stopReading(); event.stopImmediatePropagation(); }
    }
  }, true);
  T.addShortcut(T.mod + " + K", "Command palette");
  T.addShortcut("Select a word", "Show synonyms");

  // Apply saved view preferences.
  document.body.classList.toggle("typewriter-mode", Boolean(viewState.typewriter));
  viewButton.classList.toggle("active", ["typewriter", "lens", "dialogue"].some((name) => viewState[name]));
  if (viewState.lens || viewState.dialogue) setTimeout(paintLenses, 300);
})();
