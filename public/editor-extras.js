// Magnolia Margin editor extras: command palette, synonym bubble, writing
// sprints, typewriter scrolling, reading lenses (long sentences, dialogue),
// read aloud, writing streaks, character tracker and dialog focus handling.
// Further down: picking up where you left off, the submission check and the
// Characters panel (cast list with notes).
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
  // When part of an open dialog re-renders and removes the focused control,
  // put focus back on its replacement (same id) or the dialog's first control
  // instead of letting it drop to the page behind.
  let lastDialogFocus = null;
  document.addEventListener("focusin", (event) => {
    const dialog = topDialog();
    lastDialogFocus = dialog && dialog.contains(event.target) ? event.target : null;
  });
  new MutationObserver(() => {
    if (!lastDialogFocus || lastDialogFocus.isConnected) return;
    const dialog = topDialog();
    if (!dialog) { lastDialogFocus = null; return; }
    if (document.activeElement && document.activeElement !== document.body) return;
    const replacement = lastDialogFocus.id ? dialog.querySelector("#" + CSS.escape(lastDialogFocus.id)) : null;
    const target = replacement || visibleFocusables(dialog)[0];
    lastDialogFocus = null;
    if (target) target.focus({ preventScroll: true });
  }).observe(document.body, { childList: true, subtree: true });
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Tab") return;
    const dialog = topDialog();
    if (!dialog) return;
    const items = visibleFocusables(dialog);
    if (!items.length) { event.preventDefault(); return; }
    // Move focus ourselves rather than letting the browser pick the next
    // stop: dialogs re-render parts of themselves, and a re-rendered control
    // would otherwise let focus slip out to the page behind.
    event.preventDefault();
    const active = document.activeElement;
    let index = items.indexOf(active);
    if (index < 0 && dialog.contains(active)) {
      // Focus is on something not in the list (e.g. the dialog itself): find
      // the nearest control after it in document order.
      const following = items.findIndex((item) => active.compareDocumentPosition(item) & Node.DOCUMENT_POSITION_FOLLOWING);
      if (following < 0) index = event.shiftKey ? items.length : items.length - 1;
      else index = event.shiftKey ? following : following - 1;
    }
    let next;
    if (index < 0 && !dialog.contains(active)) next = event.shiftKey ? items[items.length - 1] : items[0];
    else next = items[(index + (event.shiftKey ? -1 : 1) + items.length) % items.length];
    next.focus();
  }, true);

  // ------------------------------------------------------------ view menu
  const viewButton = el("button", { class: "utility-button", type: "button", id: "viewToolButton", title: "Reading lenses, typewriter scrolling and read aloud", "aria-haspopup": "true", "aria-expanded": "false", text: "View" });
  const sprintButton = el("button", { class: "utility-button", type: "button", id: "sprintToolButton", title: "Start a timed writing sprint", text: "Sprint" });
  const paletteButton = el("button", { class: "utility-button icon-only", type: "button", id: "paletteToolButton", title: "Command palette (" + T.mod + "+K)", "aria-label": "Command palette", text: isMac ? "⌘" : "⌨" });
  T.utilityGroups.review.appendChild(viewButton);
  T.utilityGroups.write.insertBefore(sprintButton, T.utilityButtons.focus);
  T.topbarTools.insertBefore(paletteButton, T.utilityButtons.theme);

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
  function showBubbleFor(range, word, options) {
    options = options || {};
    const synonyms = word && window.thesaurus ? window.thesaurus.synonymsFor(word, 6) : [];
    if (!synonyms.length && !options.comment) { hideBubble(); return; }
    bubble.replaceChildren();
    if (options.comment) bubble.append(el("button", { type: "button", class: "bubble-chip bubble-comment", id: "bubbleComment", title: "Comment on this passage (" + T.mod + "+Alt+M)", text: "＋ Comment", onclick: () => { hideBubble(); addCommentFromSelection(); } }));
    if (options.cut) bubble.append(el("button", { type: "button", class: "bubble-chip bubble-cut", id: "bubbleCut", title: "Move this passage to Cuts, where you can get it back later (" + T.mod + "+Alt+X)", text: "✂ Cut", onclick: () => { hideBubble(); moveSelectionToCuts(); } }));
    if (synonyms.length) bubble.append(el("span", { class: "bubble-label", text: "Try" }));
    synonyms.forEach((option) => bubble.append(el("button", { type: "button", class: "bubble-chip", text: option, onclick: () => replaceSelectionWith(option) })));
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
      if (found) { showBubbleFor(found.range, found.word, { comment: true }); return; }
      const passage = selectedPassage();
      if (passage) showBubbleFor(passage, null, { comment: true, cut: true });
      else if (!bubble.matches(":hover")) hideBubble();
    }, 280);
  });
  editor.addEventListener("scroll", hideBubble, { passive: true });
  window.addEventListener("resize", hideBubble);
  function selectedPassage() {
    const selection = window.getSelection();
    if (!selection.rangeCount || selection.isCollapsed || !editor.contains(selection.anchorNode) || !editor.contains(selection.focusNode)) return null;
    const text = selection.toString().trim();
    return text.length >= 2 && text.length <= 500 ? selection.getRangeAt(0) : null;
  }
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
    const now = Date.now();
    if (!log[today]) {
      const previous = Object.keys(log).sort().pop();
      log[today] = { start: previous ? log[previous].last : words, last: words, first: now, at: now };
    } else { log[today].last = words; log[today].at = now; }
    const keys = Object.keys(log).sort();
    while (keys.length > 400) delete log[keys.shift()];
    store.set(activityKey(), log);
    syncActivity(false);
  }
  // The log also travels with the project's notes, so a streak kept on the
  // laptop carries on on the tablet. Each day merges by time: the earliest
  // record gives the day's starting count, the latest gives where it ended.
  function mergeActivity(a, b) {
    const out = {};
    for (const key of new Set([...Object.keys(a || {}), ...Object.keys(b || {})])) {
      const x = a && a[key], y = b && b[key];
      if (!x || !y) { out[key] = { ...(x || y) }; continue; }
      const xFirst = x.first || Infinity, yFirst = y.first || Infinity;
      out[key] = {
        start: xFirst <= yFirst ? x.start : y.start,
        last: (x.at || 0) >= (y.at || 0) ? x.last : y.last,
        first: Math.min(x.first || 0, y.first || 0) || x.first || y.first || 0,
        at: Math.max(x.at || 0, y.at || 0),
      };
    }
    return Object.fromEntries(Object.keys(out).sort().slice(-400).map((key) => [key, out[key]]));
  }
  let activitySyncedAt = 0;
  function syncActivity(force) {
    if (!activeProjectId || !window.mmProjectData) return;
    if (!force && Date.now() - activitySyncedAt < 120000) return;
    const local = store.get(activityKey(), {});
    const remote = window.mmProjectData.get("activity");
    const merged = mergeActivity(local, remote);
    if (JSON.stringify(merged) === JSON.stringify(remote)) return;
    activitySyncedAt = Date.now();
    window.mmProjectData.set("activity", merged);
  }
  document.addEventListener("mm:project-data", () => {
    const merged = mergeActivity(store.get(activityKey(), {}), window.mmProjectData.get("activity"));
    store.set(activityKey(), merged);
    activitySyncedAt = 0;
    syncActivity(true);
  });
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") syncActivity(true); });
  document.addEventListener("mm:project-loaded", () => setTimeout(recordActivity, 0));
  // Milestones: 1,000, 5,000, 10,000 words, then every 10,000. Passing one
  // is worth a word of congratulation and a snapshot to come back to.
  function milestoneFor(words) {
    if (words >= 10000) return Math.floor(words / 10000) * 10000;
    if (words >= 5000) return 5000;
    if (words >= 1000) return 1000;
    return 0;
  }
  const milestoneKey = () => "mm.milestone." + String(activeProjectId || "");
  document.addEventListener("mm:project-loaded", () => setTimeout(() => {
    if (store.get(milestoneKey(), null) == null) store.set(milestoneKey(), milestoneFor(T.currentWords()));
  }, 0));
  function checkMilestone() {
    if (!activeProjectId) return;
    const reached = milestoneFor(T.currentWords());
    const before = Number(store.get(milestoneKey(), 0)) || 0;
    if (reached <= before) { if (reached < before) store.set(milestoneKey(), reached); return; }
    store.set(milestoneKey(), reached);
    showToast("You've passed " + reached.toLocaleString() + " words in “" + (titleInput.value || "this manuscript") + "”. A snapshot is saved in History.");
    if (window.mmSnapshots) window.mmSnapshots.add("Milestone: " + reached.toLocaleString() + " words", undefined, { force: true });
  }
  document.addEventListener("mm:saved", checkMilestone);
  window.mmMilestones = { milestoneFor, check: checkMilestone };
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

  // The daily log as a spreadsheet: for challenges, accountability groups
  // or the writer's own records.
  function activityCsv() {
    const log = store.get(activityKey(), {});
    const rows = [["date", "words at start", "words at end", "net words"]];
    Object.keys(log).sort().forEach((key) => rows.push([key, log[key].start, log[key].last, log[key].last - log[key].start]));
    return rows.map((row) => row.join(",")).join("\r\n") + "\r\n";
  }
  function downloadActivity() {
    const title = titleInput.value || "manuscript";
    const blob = new Blob([activityCsv()], { type: "text/csv;charset=utf-8" });
    const link = el("a", { href: URL.createObjectURL(blob), download: (title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "manuscript") + "-writing-log.csv" });
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(link.href), 2000);
  }
  window.mmActivity = { csv: activityCsv, download: downloadActivity, merge: mergeActivity, sync: syncActivity };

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
    container.append(el("button", { type: "button", class: "link-button", id: "activityCsv", text: "Download writing log (CSV)", onclick: () => downloadActivity() }));
    // Whole-manuscript target with a projected finish date at the recent pace.
    const targetKey = "mm.target." + String(activeProjectId || "");
    const target = Number(store.get(targetKey, 0)) || 0;
    const deadlineKey = "mm.deadline." + String(activeProjectId || "");
    const wordsNow = T.currentWords();
    const recent = summary.days.slice(-14);
    const pace = recent.reduce((sum, day) => sum + Math.max(0, day.words), 0) / 14;
    const targetInput = el("input", { type: "number", min: "0", step: "1000", class: "settings-field target-input", id: "targetInput", placeholder: "e.g. 80000", value: target ? String(target) : "", "aria-label": "Manuscript word target" });
    const targetOut = el("div", { class: "target-out", id: "targetOut" });
    const renderTarget = (value) => {
      targetOut.replaceChildren();
      if (!value) { targetOut.append(el("p", { class: "tool-note", text: "Set a target length to track progress and see when you'll reach it at your current pace." })); return; }
      const share = Math.min(100, Math.round((wordsNow / value) * 100));
      const left = Math.max(0, value - wordsNow);
      let forecast = left === 0 ? "Target reached — congratulations!" : "Write a little each day and a finish date will appear here.";
      if (left > 0 && pace >= 1) {
        const days = Math.ceil(left / pace);
        const when = new Date(Date.now() + days * 86400000);
        forecast = "At your recent pace of " + Math.round(pace).toLocaleString() + " words a day, you'll reach it around " + when.toLocaleDateString(undefined, { dateStyle: "long" }) + ".";
      }
      // Deadline: the words a day needed to finish in time.
      const deadline = store.get(deadlineKey, "");
      let plan = null;
      if (deadline && left > 0) {
        const end = new Date(deadline + "T23:59:59");
        const daysLeft = Math.ceil((end.getTime() - Date.now()) / 86400000);
        if (Number.isFinite(daysLeft)) {
          if (daysLeft <= 0) plan = { text: "The deadline has passed — set a new date to replan.", state: "late" };
          else {
            const needed = Math.ceil(left / daysLeft);
            const onTrack = pace >= needed;
            plan = { text: "To finish by " + end.toLocaleDateString(undefined, { dateStyle: "long" }) + ": " + needed.toLocaleString() + " words a day for " + daysLeft + (daysLeft === 1 ? " day" : " days") + (pace >= 1 ? (onTrack ? " — you're on track." : " — about " + Math.round(needed - pace).toLocaleString() + " more a day than your recent pace.") : "."), state: onTrack ? "ok" : "behind" };
          }
        }
      }
      targetOut.append(
        el("div", { class: "target-bar", role: "progressbar", "aria-valuemin": "0", "aria-valuemax": "100", "aria-valuenow": String(share) }, [el("span", { style: "width:" + share + "%" })]),
        el("p", { class: "target-line", id: "targetLine", text: wordsNow.toLocaleString() + " of " + value.toLocaleString() + " words (" + share + "%) · " + left.toLocaleString() + " to go" }),
        el("p", { class: "tool-note", id: "targetForecast", text: forecast }),
      );
      if (plan) targetOut.append(el("p", { class: "deadline-plan " + plan.state, id: "deadlinePlan", text: plan.text }));
    };
    targetInput.addEventListener("change", () => {
      const value = Math.max(0, Math.round(Number(targetInput.value) || 0));
      store.set(targetKey, value);
      renderTarget(value);
    });
    const deadlineInput = el("input", { type: "date", class: "settings-field target-input", id: "deadlineInput", value: store.get(deadlineKey, "") || "", "aria-label": "Deadline" });
    deadlineInput.addEventListener("change", () => {
      store.set(deadlineKey, /^\d{4}-\d{2}-\d{2}$/.test(deadlineInput.value) ? deadlineInput.value : "");
      renderTarget(Math.max(0, Math.round(Number(targetInput.value) || 0)));
    });
    container.append(el("h3", { class: "tool-subhead", text: "Manuscript target" }), el("div", { class: "target-row" }, [targetInput, el("span", { class: "tool-note", text: "words by" }), deadlineInput]), targetOut);
    renderTarget(target);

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
      container.append(el("button", { type: "button", class: "link-button", text: "Open Characters for notes on each →", onclick: () => { closeModal($("insightsBackdrop")); window.mmCast.open(); } }));
    }

    // Point-of-view balance, from the POV set on each corkboard card.
    const chapterMeta = window.mmProjectData ? window.mmProjectData.get("chapters") : {};
    const povWords = new Map();
    sectionsList().forEach((section, index) => {
      const first = section.firstElementChild;
      if (!first || !/^H[1-6]$/.test(first.tagName)) return;
      const meta = chapterMeta[sectionTitle(section, index)];
      if (!meta || !meta.pov) return;
      const words = (buildTextIndex(section).text.match(WORD_RE) || []).length;
      const entry = povWords.get(meta.pov) || { words: 0, chapters: 0 };
      entry.words += words;
      entry.chapters += 1;
      povWords.set(meta.pov, entry);
    });
    if (povWords.size) {
      container.append(el("h3", { class: "tool-subhead", text: "Point of view" }));
      const most = Math.max(1, ...[...povWords.values()].map((entry) => entry.words));
      const total = [...povWords.values()].reduce((sum, entry) => sum + entry.words, 0) || 1;
      const box = el("div", { class: "pov-balance", id: "povBalance" });
      [...povWords].sort((a, b) => b[1].words - a[1].words).forEach(([name, entry]) => box.append(el("div", { class: "rhythm-row" }, [
        el("span", { class: "rhythm-label", text: name }),
        el("span", { class: "rhythm-track" }, [el("span", { class: "rhythm-bar", style: "width:" + Math.round((entry.words / most) * 100) + "%" })]),
        el("span", { class: "rhythm-count", title: entry.words.toLocaleString() + " words in " + entry.chapters + (entry.chapters === 1 ? " chapter" : " chapters"), text: Math.round((entry.words / total) * 100) + "%" }),
      ])));
      container.append(box);
    }

    // Reader drop-off: how many readers of the share link reached each
    // chapter, so the writer can see where people stop.
    const progress = window.mmNotes ? window.mmNotes.readerProgress() : [];
    if (progress.length) {
      const spans = window.mmChapterSpans ? window.mmChapterSpans(buildTextIndex()) : [];
      const total = Math.max(...progress.map((item) => item.chapters), 0);
      const finished = progress.filter((item) => item.finished).length;
      container.append(el("h3", { class: "tool-subhead", text: "Where readers stop" }));
      container.append(el("p", { class: "tool-note", id: "readerFunnelSummary", text: progress.length + (progress.length === 1 ? " reader has" : " readers have") + " opened your share link · " + finished + " reached the end." }));
      if (total > 0) {
        const box = el("div", { class: "reader-funnel", id: "readerFunnel" });
        for (let n = 1; n <= total; n += 1) {
          const reached = progress.filter((item) => item.furthest >= n).length;
          const share = Math.round((reached / progress.length) * 100);
          const previous = n === 1 ? progress.length : progress.filter((item) => item.furthest >= n - 1).length;
          const drop = previous > 0 && reached < previous && (previous - reached) / previous >= 0.3;
          box.append(el("div", { class: "rhythm-row" + (drop ? " funnel-drop" : ""), title: drop ? "Several readers stopped before this chapter" : "" }, [
            el("span", { class: "rhythm-label", text: (spans[n - 1] && spans[n - 1].title) || "Chapter " + n }),
            el("span", { class: "rhythm-track" }, [el("span", { class: "rhythm-bar", style: "width:" + share + "%" })]),
            el("span", { class: "rhythm-count", text: reached + " · " + share + "%" }),
          ]));
        }
        container.append(box);
      }
    }

    // Beta readers' quick reactions, per chapter, with the spots where they
    // slowed down or got lost listed so the writer can go straight there.
    const reactions = window.mmNotes ? window.mmNotes.readerReactions() : [];
    if (reactions.length) {
      const KINDS = [["loved", "♥", "Loved"], ["funny", "☺", "Funny"], ["gripping", "⚡", "Gripping"], ["slow", "…", "Slow"], ["confused", "?", "Confusing"]];
      const index = buildTextIndex();
      const spans = window.mmChapterSpans ? window.mmChapterSpans(index) : [];
      const rows = new Map();
      const trouble = [];
      for (const item of reactions) {
        const spot = window.mmNotes.locate(item, index);
        const chapter = spot ? spans.find((span) => spot.start >= span.start && spot.start < span.end) : null;
        const key = chapter ? chapter.title : "Passages since changed";
        const row = rows.get(key) || { order: chapter ? chapter.start : Infinity, counts: {} };
        row.counts[item.reaction] = (row.counts[item.reaction] || 0) + 1;
        rows.set(key, row);
        if (item.reaction === "slow" || item.reaction === "confused") trouble.push({ item, spot, chapter: key });
      }
      container.append(el("h3", { class: "tool-subhead", text: "Reader reactions" }));
      const table = el("div", { class: "reaction-table", id: "reactionTable" });
      table.append(el("span", { class: "reaction-head" }), ...KINDS.map(([, icon, label]) => el("span", { class: "reaction-head", title: label, text: icon + " " + label })));
      [...rows].sort((a, b) => a[1].order - b[1].order).forEach(([title, row]) => {
        table.append(el("span", { class: "reaction-chapter", text: title }));
        KINDS.forEach(([kind]) => table.append(el("span", { class: "reaction-cell" + (row.counts[kind] ? " has " + kind : ""), text: row.counts[kind] ? String(row.counts[kind]) : "" })));
      });
      container.append(table);
      if (trouble.length) {
        container.append(el("p", { class: "tool-note", text: "Where readers slowed down or got lost:" }));
        const list = el("ul", { class: "reaction-trouble", id: "reactionTrouble" });
        trouble.slice(0, 15).forEach(({ item, spot, chapter }) => list.append(el("li", {}, [
          el("span", { class: "reaction-kind " + item.reaction, text: item.reaction === "slow" ? "Slow" : "Confusing" }),
          el("span", { class: "reaction-quote", text: "“" + (item.quote.length > 90 ? item.quote.slice(0, 88) + "…" : item.quote) + "”", title: chapter }),
          spot ? el("button", { type: "button", class: "issue-action", text: "Show", onclick: () => { closeModal($("insightsBackdrop")); jumpToOffsets(spot.start, spot.end); } }) : null,
        ])));
        container.append(list);
      }
    }
    if (reactions.length || progress.length) {
      container.append(el("button", { type: "button", class: "link-button", id: "clearReactions", text: "Clear reactions and reading progress (e.g. after revising)", onclick: async () => {
        if (!window.confirm("Clear all reader reactions and reading progress? Comments are kept.")) return;
        try {
          const response = await fetch("/api/projects/" + encodeURIComponent(activeProjectId) + "/reader-reactions", { method: "DELETE" });
          if (!response.ok) throw new Error("failed");
          await window.mmNotes.reloadReaderComments();
          closeModal($("insightsBackdrop"));
          showToast("Reader reactions cleared.");
        } catch { showToast("Couldn't clear the reactions. Try again."); }
      } }));
    }

    // Phrases the writer keeps reaching for, across the whole manuscript.
    const writing = window.writingTools;
    if (writing && writing.repeatedPhrases) {
      const phrases = writing.repeatedPhrases(buildTextIndex().text);
      container.append(el("h3", { class: "tool-subhead", text: "Repeated phrases" }));
      if (!phrases.length) container.append(el("p", { class: "tool-note", id: "phrasesNone", text: "No phrase of three or more words turns up three times or more. Nicely varied." }));
      else {
        container.append(el("p", { class: "tool-note", text: "Phrases used three times or more. Some are a voice; others are habits readers start to notice." }));
        container.append(el("div", { class: "phrase-list", id: "phraseList" }, phrases.map((item) => el("button", { type: "button", class: "phrase-chip", title: "Find every “" + item.phrase + "”",
          onclick: () => { closeModal($("insightsBackdrop")); setMobilePane("writing"); T.openFindBar(item.phrase, { wholeWord: true, matchCase: false }); } }, [
          el("span", { text: item.phrase }), el("strong", { text: "×" + item.count }),
        ]))));
      }
    }
  });

  // ------------------------------------------------- comments & notebook
  // Comments are anchored by the quoted text plus a little context on each
  // side, so they survive edits elsewhere in the manuscript. They and the
  // notebook are saved to the account, with a browser copy as a fallback.
  let notes = { comments: [], notebook: "" };
  let notesProject = null;
  let notesTimer = 0;
  const notesKey = (id) => "mm.notes." + String(id || "");
  const notesUrl = (id) => "/api/projects/" + encodeURIComponent(id) + "/notes";
  // Chapter statuses and synopses (corkboard) and the cast list travel with
  // the notes, so they follow the writer to any device. They used to live
  // only in this browser: adopt those copies the first time.
  const LEGACY_KEYS = { statuses: "mm.cork.", synopses: "mm.synopsis.", cast: "mm.cast." };
  const isEmpty = (value) => !value || (typeof value === "object" && !Object.keys(value).length);
  function adoptLegacyData(projectId) {
    let adopted = false;
    for (const [name, prefix] of Object.entries(LEGACY_KEYS)) {
      const legacy = store.get(prefix + String(projectId || ""), null);
      if (isEmpty(notes[name]) && !isEmpty(legacy)) { notes[name] = legacy; adopted = true; }
      if (legacy) { try { localStorage.removeItem(prefix + String(projectId || "")); } catch {} }
    }
    return adopted;
  }
  const projectData = {
    get(name, fallback = {}) { const value = notes[name]; return value == null ? JSON.parse(JSON.stringify(fallback)) : JSON.parse(JSON.stringify(value)); },
    set(name, value) {
      if (String(notesProject) !== String(activeProjectId)) return;
      notes[name] = value;
      scheduleNotesSave();
    },
  };
  window.mmProjectData = projectData;
  // Feedback from beta readers (left on a share link) lives on the server
  // in its own list; it is shown with the comments and counted in the badge.
  let readerComments = [];
  let readerReactions = [];
  let readerProgress = [];
  const readerUrl = (id, commentId) => "/api/projects/" + encodeURIComponent(id) + "/reader-comments" + (commentId ? "/" + commentId : "");
  async function loadReaderComments() {
    const projectId = activeProjectId;
    try {
      const response = await fetch(readerUrl(projectId));
      if (!response.ok || String(projectId) !== String(activeProjectId)) return;
      const data = await response.json();
      readerComments = (data.comments || []).map((item) => ({ ...item, reader: true }));
      readerReactions = data.reactions || [];
      readerProgress = data.progress || [];
    } catch { return; }
    renderNotesBadge();
    paintComments();
    if (notesModal.backdrop.classList.contains("open")) renderNotes();
  }
  async function updateReaderComment(item, method, body) {
    try {
      const response = await fetch(readerUrl(activeProjectId, item.id), { method, headers: { "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
      if (!response.ok) throw new Error("failed");
    } catch { showToast("That change didn't reach the server. Try again."); }
    await loadReaderComments();
  }
  function allComments() { return notes.comments.concat(readerComments); }
  function notesCount() { return allComments().filter((item) => !item.resolved).length; }
  async function loadNotes() {
    const projectId = activeProjectId;
    notesProject = projectId;
    notes = store.get(notesKey(projectId), { comments: [], notebook: "" });
    renderNotesBadge();
    try {
      const response = await fetch(notesUrl(projectId));
      if (!response.ok || String(projectId) !== String(activeProjectId)) return;
      const data = await response.json();
      const local = store.get(notesKey(projectId), null);
      const server = data.notes || { comments: [], notebook: "" };
      // Keep a newer unsynced browser copy (e.g. written offline) and push it up.
      if (local && local.pending) { notes = local; scheduleNotesSave(); }
      else { notes = server; store.set(notesKey(projectId), notes); }
      if (adoptLegacyData(projectId)) scheduleNotesSave();
    } catch {}
    document.dispatchEvent(new CustomEvent("mm:project-data"));
    renderNotesBadge();
    paintComments();
    if (!notesModal.backdrop.classList.contains("open")) return;
    renderNotes();
  }
  function scheduleNotesSave() {
    const projectId = notesProject;
    notes.pending = true;
    store.set(notesKey(projectId), notes);
    renderNotesBadge();
    clearTimeout(notesTimer);
    notesTimer = setTimeout(async () => {
      const payload = { comments: notes.comments, notebook: notes.notebook };
      for (const name of Object.keys(LEGACY_KEYS)) if (notes[name]) payload[name] = notes[name];
      if (notes.cuts) payload.cuts = notes.cuts;
      if (notes.pitch) payload.pitch = notes.pitch;
      if (notes.chapters) payload.chapters = notes.chapters;
      if (notes.bible) payload.bible = notes.bible;
      if (notes.structure) payload.structure = notes.structure;
      if (notes.activity) payload.activity = notes.activity;
      try {
        const response = await fetch(notesUrl(projectId), { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ notes: payload }) });
        if (!response.ok) throw new Error("save failed");
        if (String(projectId) === String(notesProject)) {
          delete notes.pending;
          store.set(notesKey(projectId), notes);
          notesStatus.textContent = "Saved to your account.";
        }
      } catch {
        notesStatus.textContent = "Saved in this browser. It will sync when the server is reachable.";
      }
    }, 600);
  }
  document.addEventListener("mm:project-loaded", () => { readerComments = []; readerReactions = []; readerProgress = []; loadNotes(); loadReaderComments(); });

  function locateComment(comment, index) {
    if (!comment.quote) return null;
    const text = (index || buildTextIndex()).text;
    let best = null, from = 0, found;
    while ((found = text.indexOf(comment.quote, from)) >= 0) {
      const before = text.slice(Math.max(0, found - comment.prefix.length), found);
      const after = text.slice(found + comment.quote.length, found + comment.quote.length + comment.suffix.length);
      let score = 0;
      for (let i = 1; i <= Math.min(before.length, comment.prefix.length) && before[before.length - i] === comment.prefix[comment.prefix.length - i]; i += 1) score += 1;
      for (let i = 0; i < Math.min(after.length, comment.suffix.length) && after[i] === comment.suffix[i]; i += 1) score += 1;
      if (!best || score > best.score) best = { start: found, end: found + comment.quote.length, score };
      from = found + 1;
    }
    return best;
  }
  function paintComments() {
    if (!highlightsSupported()) return;
    CSS.highlights.delete("mm-comment");
    const open = allComments().filter((item) => !item.resolved);
    if (!open.length) return;
    const index = buildTextIndex();
    const ranges = open.map((item) => locateComment(item, index)).filter(Boolean).map((spot) => rangeForOffsets(index, spot.start, spot.end)).filter(Boolean);
    if (ranges.length) CSS.highlights.set("mm-comment", new Highlight(...ranges));
  }
  let commentPaintTimer = 0;
  editor.addEventListener("input", () => { clearTimeout(commentPaintTimer); commentPaintTimer = setTimeout(paintComments, 500); });

  const composer = createModal("comment", "Add a comment", "");
  const composerQuote = el("blockquote", { class: "comment-quote", id: "commentQuote" });
  const composerText = el("textarea", { class: "settings-field comment-input", id: "commentText", rows: "4", maxlength: "2000", placeholder: "Your note on this passage…" });
  let pendingAnchor = null;
  composer.body.append(composerQuote, composerText, el("div", { class: "tool-actions" }, [
    el("button", { type: "button", class: "issue-action", text: "Cancel", onclick: () => closeModal(composer.backdrop) }),
    el("button", { type: "button", class: "primary", id: "commentSave", text: "Add comment", onclick: () => saveComment() }),
  ]));
  composerText.addEventListener("keydown", (event) => { if (event.key === "Enter" && primaryKey(event)) { event.preventDefault(); saveComment(); } });
  function addCommentFromSelection() {
    const offsets = getSelectionOffsets();
    const index = buildTextIndex();
    if (!offsets || offsets.end <= offsets.start) { showToast("Select the passage you want to comment on first."); return; }
    let { start, end } = offsets;
    while (start < end && /\s/.test(index.text[start])) start += 1;
    while (end > start && /\s/.test(index.text[end - 1])) end -= 1;
    const quote = index.text.slice(start, end).slice(0, 500);
    if (!quote) return;
    pendingAnchor = { quote, prefix: index.text.slice(Math.max(0, start - 32), start), suffix: index.text.slice(start + quote.length, start + quote.length + 32) };
    composerQuote.textContent = quote.length > 220 ? quote.slice(0, 217) + "…" : quote;
    composerText.value = "";
    openModal(composer.backdrop);
    setTimeout(() => composerText.focus(), 30);
  }
  function saveComment() {
    const body = composerText.value.trim();
    if (!pendingAnchor) return;
    if (!body) { composerText.focus(); return; }
    notes.comments.push(Object.assign({ id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), text: body, created_at: new Date().toISOString(), resolved: false }, pendingAnchor));
    pendingAnchor = null;
    closeModal(composer.backdrop);
    scheduleNotesSave();
    paintComments();
    showToast("Comment added.");
  }

  const notesButton = el("button", { class: "utility-button utility-small", type: "button", id: "notesToolButton", title: "Comments and project notebook" }, ["Notes", el("span", { class: "notes-badge", id: "notesBadge", hidden: true })]);
  T.utilityGroups.review.appendChild(notesButton);
  const notesModal = createModal("notes", "Notes", "Comments on passages, and a notebook for everything else: characters, places, plot threads.");
  const notesTabs = el("div", { class: "notes-tabs", role: "tablist" });
  const commentsPane = el("div", { class: "notes-pane", id: "commentsPane", role: "tabpanel" });
  const notebookArea = el("textarea", { class: "notebook", id: "notebookText", rows: "14", maxlength: "100000", placeholder: "Character names and ages, timelines, research links, ideas for later…", "aria-label": "Project notebook" });
  const notebookPane = el("div", { class: "notes-pane", id: "notebookPane", role: "tabpanel", hidden: true }, [notebookArea]);
  const cutsPane = el("div", { class: "notes-pane", id: "cutsPane", role: "tabpanel", hidden: true });
  const notesStatus = el("p", { class: "tool-note", id: "notesStatus", "aria-live": "polite" });
  let showResolved = false;
  const tab = (id, label, pane) => el("button", { type: "button", class: "notes-tab", id, role: "tab", text: label, onclick: () => {
    notesTabs.querySelectorAll(".notes-tab").forEach((node) => { node.classList.toggle("active", node.id === id); node.setAttribute("aria-selected", String(node.id === id)); });
    commentsPane.hidden = pane !== commentsPane;
    notebookPane.hidden = pane !== notebookPane;
    cutsPane.hidden = pane !== cutsPane;
    if (pane === notebookPane) notebookArea.focus();
    if (pane === cutsPane) renderCuts();
  } });
  notesTabs.append(tab("commentsTab", "Comments", commentsPane), tab("notebookTab", "Notebook", notebookPane), tab("cutsTab", "Cuts", cutsPane));
  notesModal.body.append(notesTabs, commentsPane, notebookPane, cutsPane, notesStatus);
  notebookArea.addEventListener("input", () => { notes.notebook = notebookArea.value; scheduleNotesSave(); });
  function renderNotesBadge() {
    const count = notesCount();
    const badge = $("notesBadge");
    badge.hidden = !count;
    badge.textContent = String(count);
  }
  function renderNotes() {
    notebookArea.value = notes.notebook || "";
    commentsPane.replaceChildren();
    const index = buildTextIndex();
    const list = allComments()
      .map((item) => ({ item, spot: locateComment(item, index) }))
      .filter(({ item }) => showResolved || !item.resolved)
      .sort((a, b) => (a.spot ? a.spot.start : Infinity) - (b.spot ? b.spot.start : Infinity));
    const resolvedCount = allComments().filter((item) => item.resolved).length;
    if (!list.length) commentsPane.append(el("p", { class: "tool-note", text: allComments().length ? "All comments are resolved." : "No comments yet. Select a passage in the manuscript and choose “＋ Comment”. Beta readers can comment too, on a share link (Project ▾ Share with beta readers)." }));
    list.forEach(({ item, spot }) => {
      const resolve = item.reader
        ? () => updateReaderComment(item, "PATCH", { resolved: !item.resolved })
        : () => { item.resolved = !item.resolved; scheduleNotesSave(); paintComments(); renderNotes(); };
      const remove = item.reader
        ? () => { if (window.confirm("Delete this reader's comment?")) updateReaderComment(item, "DELETE"); }
        : () => { notes.comments = notes.comments.filter((other) => other !== item); scheduleNotesSave(); paintComments(); renderNotes(); };
      commentsPane.append(el("div", { class: "comment-row" + (item.resolved ? " resolved" : "") + (spot || !item.quote ? "" : " orphaned") + (item.reader ? " reader" : "") + (item.quote ? "" : " overall") }, [
        item.reader ? el("span", { class: "reader-tag", text: "Reader" + (item.reader_name ? " · " + item.reader_name : "") + (item.quote ? "" : " · overall thoughts") }) : null,
        item.quote ? el("blockquote", { class: "comment-quote", text: item.quote.length > 160 ? item.quote.slice(0, 157) + "…" : item.quote }) : null,
        el("p", { class: "comment-text", text: item.text }),
        el("div", { class: "comment-meta" }, [
          el("span", { text: (spot || !item.quote ? "" : "Passage no longer found · ") + new Date(item.created_at || Date.now()).toLocaleDateString(undefined, { dateStyle: "medium" }) }),
          el("span", { class: "comment-actions" }, [
            spot ? el("button", { type: "button", class: "issue-action", text: "Show", onclick: () => { closeModal(notesModal.backdrop); jumpToOffsets(spot.start, spot.end); } }) : null,
            el("button", { type: "button", class: "issue-action", text: item.resolved ? "Reopen" : "Resolve", onclick: resolve }),
            el("button", { type: "button", class: "issue-action", text: "Delete", onclick: remove }),
          ]),
        ]),
      ]));
    });
    if (allComments().length) commentsPane.append(el("button", { type: "button", class: "link-button", id: "commentsDownload", text: "Download all comments (.md)", onclick: () => downloadComments() }));
    if (resolvedCount) commentsPane.append(el("button", { type: "button", class: "link-button", id: "toggleResolved", text: showResolved ? "Hide resolved" : "Show " + resolvedCount + " resolved", onclick: () => { showResolved = !showResolved; renderNotes(); } }));
  }
  // Every comment, the writer's and readers', by chapter with its passage:
  // for an editor, a critique partner or working through offline.
  function commentsMarkdown() {
    const index = buildTextIndex();
    const spans = window.mmChapterSpans ? window.mmChapterSpans(index) : [];
    const groups = new Map();
    allComments().map((item) => ({ item, spot: locateComment(item, index) }))
      .sort((a, b) => (a.spot ? a.spot.start : Infinity) - (b.spot ? b.spot.start : Infinity))
      .forEach(({ item, spot }) => {
        const chapter = spot ? spans.find((span) => spot.start >= span.start && spot.start < span.end) : null;
        const key = chapter ? chapter.title : item.quote ? "Passages no longer in the text" : "Overall";
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(item);
      });
    const out = ["# " + (titleInput.value || "Untitled manuscript") + " — comments", ""];
    for (const [title, items] of groups) {
      out.push("## " + title, "");
      for (const item of items) {
        const who = item.reader ? "Reader" + (item.reader_name ? " (" + item.reader_name + ")" : "") : "Me";
        if (item.quote) out.push("> " + item.quote.replace(/\n/g, "\n> "), "");
        out.push("**" + who + "**" + (item.resolved ? " · resolved" : "") + ": " + String(item.text || "").trim().replace(/\n/g, "\n  "), "");
      }
    }
    return out.join("\n").trim() + "\n";
  }
  function downloadComments() {
    const blob = new Blob([commentsMarkdown()], { type: "text/markdown;charset=utf-8" });
    const link = el("a", { href: URL.createObjectURL(blob), download: ((titleInput.value || "manuscript").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "manuscript") + "-comments.md" });
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(link.href), 2000);
  }
  function openNotes(which) {
    renderNotes();
    notesStatus.textContent = notes.pending ? "Saving…" : "";
    openModal(notesModal.backdrop);
    $(which === "notebook" ? "notebookTab" : which === "cuts" ? "cutsTab" : "commentsTab").click();
  }

  // ------------------------------------------------------------------ cuts
  // Passages cut from the manuscript are kept here (and synced with the
  // notes), so a darling can be killed without being lost.
  let lastCaret = null;
  document.addEventListener("selectionchange", () => {
    const selection = window.getSelection();
    if (selection.rangeCount && editor.contains(selection.anchorNode)) lastCaret = selection.getRangeAt(0).cloneRange();
  });
  function moveSelectionToCuts() {
    const selection = window.getSelection();
    if (!selection.rangeCount || selection.isCollapsed || !editor.contains(selection.anchorNode) || !editor.contains(selection.focusNode)) {
      showToast("Select the passage you want to cut first.");
      return;
    }
    const text = selection.toString().replace(/\n{3,}/g, "\n\n").trim().slice(0, 20000);
    if (!text) return;
    const anchor = selection.anchorNode.nodeType === 1 ? selection.anchorNode : selection.anchorNode.parentElement;
    const section = anchor && anchor.closest(".mm-section");
    const sections = sectionsList();
    const index = section ? sections.indexOf(section) : -1;
    const chapter = index >= 0 && section.firstElementChild && /^H[1-6]$/.test(section.firstElementChild.tagName) ? sectionTitle(section, index) : "";
    editor.focus({ preventScroll: true });
    if (!document.execCommand("delete")) {
      selection.getRangeAt(0).deleteContents();
      editor.dispatchEvent(new Event("input", { bubbles: true }));
    }
    notes.cuts = [{ id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), text, chapter, created_at: new Date().toISOString() }, ...(notes.cuts || [])].slice(0, 200);
    scheduleNotesSave();
    showToast("Moved to Cuts. Find it in Notes ▸ Cuts.");
  }
  function putBack(cut) {
    closeModal(notesModal.backdrop);
    setMobilePane("writing");
    editor.focus({ preventScroll: true });
    const selection = window.getSelection();
    if (lastCaret && editor.contains(lastCaret.startContainer)) { selection.removeAllRanges(); selection.addRange(lastCaret); }
    const paragraphs = cut.text.split(/\n+/);
    // Mid-paragraph after text, start with a space so sentences don't run together.
    const at = selection.rangeCount ? selection.getRangeAt(0) : null;
    if (at && at.collapsed && at.startContainer.nodeType === 3 && at.startOffset > 0 && /\S/.test(at.startContainer.nodeValue[at.startOffset - 1])) paragraphs[0] = " " + paragraphs[0];
    paragraphs.forEach((part, i) => {
      if (i > 0) document.execCommand("insertParagraph");
      document.execCommand("insertText", false, part);
    });
    notes.cuts = (notes.cuts || []).filter((item) => item.id !== cut.id);
    scheduleNotesSave();
    showToast("Put back from Cuts.");
  }
  function renderCuts() {
    cutsPane.replaceChildren();
    const cuts = notes.cuts || [];
    if (!cuts.length) {
      cutsPane.append(el("p", { class: "tool-note", text: "Nothing cut yet. Select a passage and choose “✂ Cut” (or " + T.mod + "+Alt+X): it leaves the manuscript but waits here in case you want it back." }));
      return;
    }
    const words = cuts.reduce((sum, item) => sum + (item.text.match(WORD_RE) || []).length, 0);
    cutsPane.append(el("p", { class: "tool-note", id: "cutsSummary", text: cuts.length + (cuts.length === 1 ? " passage" : " passages") + " · " + words.toLocaleString() + " words kept out of the manuscript." }));
    cuts.forEach((cut) => {
      const count = (cut.text.match(WORD_RE) || []).length;
      cutsPane.append(el("div", { class: "cut-row", "data-cut": cut.id }, [
        el("p", { class: "cut-text", text: cut.text.length > 600 ? cut.text.slice(0, 597) + "…" : cut.text }),
        el("div", { class: "comment-meta" }, [
          el("span", { text: [cut.chapter ? "From “" + cut.chapter + "”" : "", count.toLocaleString() + (count === 1 ? " word" : " words"), new Date(cut.created_at || Date.now()).toLocaleDateString(undefined, { dateStyle: "medium" })].filter(Boolean).join(" · ") }),
          el("span", { class: "comment-actions" }, [
            el("button", { type: "button", class: "issue-action", text: "Put back at cursor", onclick: () => putBack(cut) }),
            el("button", { type: "button", class: "issue-action", text: "Copy", onclick: async () => { try { await navigator.clipboard.writeText(cut.text); showToast("Copied."); } catch { window.prompt("Copy the passage:", cut.text); } } }),
            el("button", { type: "button", class: "issue-action", text: "Delete", onclick: () => {
              if (!window.confirm("Delete this cut for good?")) return;
              notes.cuts = (notes.cuts || []).filter((item) => item.id !== cut.id);
              scheduleNotesSave();
              renderCuts();
            } }),
          ]),
        ]),
      ]));
    });
  }
  notesButton.addEventListener("click", () => openNotes());
  window.mmNotes = { open: openNotes, addFromSelection: addCommentFromSelection, state: () => notes, locate: locateComment, cut: moveSelectionToCuts, openCount: notesCount, readerComments: () => readerComments, readerReactions: () => readerReactions, readerProgress: () => readerProgress, commentsMarkdown, reloadReaderComments: loadReaderComments };
  T.addShortcut(T.mod + " + Alt + X", "Move the selected passage to Cuts");
  T.addShortcut(T.mod + " + Alt + M", "Comment on the selected passage");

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
    const outlineStatuses = projectData.get("statuses");
    const list = headingSections();
    const min = firstMovableIndex();
    const starters = new Map(list.filter((item) => item.titled).map((item) => [item.section.firstElementChild, item.index]));
    const headings = Array.from(editor.querySelectorAll("h1,h2,h3,h4,h5,h6"));
    outlineList.querySelectorAll(".outline-item").forEach((button) => {
      const heading = headings[Number(button.dataset.headingIndex)];
      const chapter = starters.get(heading);
      if (chapter !== undefined) {
        const chapterTitle = sectionTitle(list[chapter].section, chapter);
        const status = outlineStatuses[chapterTitle] || "";
        if (status) button.dataset.status = status; else delete button.dataset.status;
        const synopsis = projectData.get("synopses")[chapterTitle];
        if (synopsis) button.title = chapterTitle + " — " + synopsis; else button.title = chapterTitle;
      }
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
      { label: "Comment on the selected passage", hint: T.mod + "+Alt+M", run: addCommentFromSelection, keepSelection: true },
      { label: "Move the selected passage to Cuts", hint: T.mod + "+Alt+X", run: moveSelectionToCuts, keepSelection: true },
      { label: "Open Cuts (passages you've cut)", run: () => openNotes("cuts") },
      { label: "Open comments", run: () => openNotes("comments") },
      { label: "Open project notebook", run: () => openNotes("notebook") },
      { label: "Rewrite: change tense or point of view", run: click("rewriteToolButton") },
      { label: "Manuscript insights", run: () => T.showInsights() },
      { label: "Story bible: places, objects and terms", run: () => window.mmBible && window.mmBible.open() },
      { label: "Story structure: beat sheets", run: () => window.mmStructure && window.mmStructure.open() },
      { label: "Download story bible (characters, world, outline)", run: () => window.mmBible && window.mmBible.download() },
      { label: "Submission check: is the manuscript ready to send?", run: () => window.mmReadiness.open() },
      { label: "Split chapter here (new chapter from this paragraph)", run: () => window.mmChapterTools.split(), keepSelection: true },
      { label: "Merge this chapter into the previous one", run: () => window.mmChapterTools.merge() },
      { label: "Renumber chapters in order", run: () => window.mmRenumberChapters() },
      { label: "Insert scene break (* * *)", run: () => { editor.focus(); insertRule(); } },
      { label: "Watch words: flag words you overuse", run: () => window.openWatchWords() },
      { label: "Tidy headings: turn sentences marked as headings back into text", run: () => tidyHeadings() },
      { label: "Snapshots and history", run: () => T.openHistory() },
      { label: "Save a snapshot now", run: () => { window.mmSnapshots.add("Snapshot from command palette", undefined, { force: true }); showToast("Snapshot saved."); } },
      { label: "Start a writing sprint", run: openSprint },
      { label: "Corkboard: chapters as index cards", hint: T.mod + "+Alt+B", run: () => openCork() },
      { label: "Characters: cast list with notes", run: () => window.mmCast.open() },
      { label: "Share with beta readers (read-only link)", run: () => window.mmShare.open() },
      { label: "Pitch kit: logline, query letter, synopsis", run: () => window.mmPitch.open() },
      { label: "Stuck? Get a writing prompt", run: () => openNudge() },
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
      { label: "Export for submission (standard manuscript format, PDF or Word)…", run: () => { openExportProject(); setTimeout(() => document.getElementById("exportAuthor").focus(), 0); } },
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
    if (primaryKey(event) && event.altKey && (event.key.toLowerCase() === "m" || event.code === "KeyM")) {
      event.preventDefault();
      addCommentFromSelection();
      return;
    }
    if (primaryKey(event) && event.altKey && (event.key.toLowerCase() === "x" || event.code === "KeyX")) {
      event.preventDefault();
      moveSelectionToCuts();
      return;
    }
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

  // ------------------------------------------------------------ corkboard
  // Every chapter as an index card: drag cards to reorder chapters, mark each
  // one Draft / Revising / Done, and jump straight to it.
  const STATUSES = [
    { key: "", label: "No status" },
    { key: "draft", label: "Draft" },
    { key: "revising", label: "Revising" },
    { key: "done", label: "Done" },
  ];
  const cork = createModal("cork", "Corkboard", "Each chapter as an index card. Drag cards to reorder the manuscript, jot a one-line synopsis, note whose point of view and when, or tap a status to track your revision.");
  cork.modal.classList.add("cork-modal");
  const corkSummary = el("div", { class: "cork-summary", id: "corkSummary", "aria-live": "polite" });
  const corkGrid = el("ol", { class: "cork-grid", id: "corkGrid" });
  const copyOutline = el("button", { type: "button", class: "cork-copy", id: "corkCopy", text: "Copy outline", title: "Copy every chapter with its synopsis, status and length" });
  // Point-of-view filter: dims the other cards so one thread stands out.
  const corkPovFilter = el("div", { class: "cork-pov-filter", id: "corkPovFilter", role: "group", "aria-label": "Show one point of view" });
  let corkPov = "";
  const POV_COLOURS = ["#8a5a44", "#3f6e8c", "#5d7f4a", "#9a4f73", "#b07a2a", "#4b5d99", "#3d8578", "#8c4a3b"];
  function povColour(name) {
    let hash = 0;
    for (const char of String(name).toLowerCase()) hash = (hash * 31 + char.codePointAt(0)) >>> 0;
    return POV_COLOURS[hash % POV_COLOURS.length];
  }
  function renderPovFilter() {
    const povs = [...new Set(Object.values(projectData.get("chapters")).map((meta) => meta.pov).filter(Boolean))].sort();
    if (corkPov && !povs.includes(corkPov)) corkPov = "";
    corkPovFilter.hidden = povs.length < 1;
    const chip = (value, label) => {
      const button = el("button", { type: "button", class: "cork-pov-chip", "aria-pressed": String(corkPov === value), text: label });
      if (value) button.style.setProperty("--pov-color", povColour(value));
      button.addEventListener("click", () => { corkPov = corkPov === value ? "" : value; renderPovFilter(); applyPovFilter(); });
      return button;
    };
    corkPovFilter.replaceChildren(el("span", { class: "cork-pov-label", text: "POV" }), chip("", "All"), ...povs.map((name) => chip(name, name)));
  }
  function applyPovFilter() {
    corkGrid.querySelectorAll(".cork-card").forEach((card) => {
      const pov = card.querySelector(".cork-pov");
      card.classList.toggle("pov-dimmed", Boolean(corkPov) && (!pov || pov.value.trim() !== corkPov));
    });
  }
  // Manuscript order (the book as written) or story order (by each card's
  // "When", so flashbacks and parallel threads show where they really fall).
  let corkOrder = "book";
  const corkOrderSwitch = el("div", { class: "cork-order", id: "corkOrder", role: "group", "aria-label": "Card order" }, [["book", "Book order"], ["story", "Story order"]].map(([key, label]) => {
    const button = el("button", { type: "button", class: "cork-order-option", "data-order": key, "aria-pressed": String(key === corkOrder), text: label });
    button.addEventListener("click", () => { corkOrder = key; corkOrderSwitch.querySelectorAll("button").forEach((item) => item.setAttribute("aria-pressed", String(item.dataset.order === key))); renderCork(); });
    return button;
  }));
  cork.body.append(el("div", { class: "cork-bar" }, [corkSummary, corkOrderSwitch, corkPovFilter, copyOutline]), corkGrid);
  function outlineText() {
    const statuses = projectData.get("statuses");
    const synopses = projectData.get("synopses");
    const chapterMeta = projectData.get("chapters");
    const min = firstMovableIndex();
    const lines = [titleInput.value || "Untitled manuscript", ""];
    headingSections().forEach(({ section, index, titled }) => {
      const title = titled ? sectionTitle(section, index) : "Opening";
      const words = (chapterText(section).match(WORD_RE) || []).length;
      const status = (STATUSES.find((item) => item.key === statuses[title]) || {}).label;
      lines.push((titled ? (index + 1 - min) + ". " : "") + title + " (" + words.toLocaleString() + " words" + (statuses[title] ? ", " + status.toLowerCase() : "") + ")");
      if (synopses[title]) lines.push("   " + synopses[title]);
      const meta = chapterMeta[title];
      if (meta && (meta.pov || meta.when)) lines.push("   " + [meta.pov ? "POV: " + meta.pov : "", meta.when ? "When: " + meta.when : ""].filter(Boolean).join(" · "));
    });
    return lines.join("\n");
  }
  window.mmOutlineText = outlineText;
  copyOutline.addEventListener("click", async () => {
    const text = outlineText();
    try { await navigator.clipboard.writeText(text); showToast("Outline copied — paste it into your notes or a synopsis."); }
    catch { window.prompt("Copy the outline:", text); }
  });
  // Statuses and synopses arrive with the project's notes from the server.
  document.addEventListener("mm:project-data", () => {
    decorateOutline();
    if (cork.backdrop.classList.contains("open")) renderCork();
  });
  function saveChapterMeta(title, value) {
    const all = projectData.get("chapters");
    const pov = String(value.pov || "").replace(/\s+/g, " ").trim().slice(0, 60);
    const when = String(value.when || "").replace(/\s+/g, " ").trim().slice(0, 80);
    if (pov || when) all[title] = { pov, when }; else delete all[title];
    projectData.set("chapters", all);
  }
  // Names offered in the POV field: characters the writer has added or
  // written notes on, plus the names the analysis found.
  function corkCastNames() {
    const cast = projectData.get("cast");
    const analysis = (typeof currentAnalysis !== "undefined" && currentAnalysis) || {};
    const names = new Set([...(cast.added || []), ...Object.keys(cast.notes || {}), ...(analysis.names || []).slice(0, 12).map((item) => item.word)]);
    Object.values(projectData.get("chapters")).forEach((meta) => { if (meta.pov) names.add(meta.pov); });
    let list = document.getElementById("corkCastNames");
    if (!list) { list = el("datalist", { id: "corkCastNames" }); document.body.append(list); }
    list.replaceChildren(...[...names].filter(Boolean).sort().map((name) => el("option", { value: name })));
  }
  function saveSynopsis(title, value) {
    const all = projectData.get("synopses");
    const clean = String(value || "").replace(/\s+/g, " ").trim().slice(0, 400);
    if (clean) all[title] = clean; else delete all[title];
    projectData.set("synopses", all);
    decorateOutline();
  }
  function chapterText(section) {
    const first = section.firstElementChild;
    const heading = first && /^H[1-6]$/.test(first.tagName);
    const body = Array.from(section.children).filter((child, i) => !(heading && i === 0)).map((child) => child.textContent).join(" ");
    return body.replace(/\s+/g, " ").trim();
  }
  function renderCork() {
    corkCastNames();
    const statuses = projectData.get("statuses");
    const list = headingSections();
    const min = firstMovableIndex();
    const counts = { draft: 0, revising: 0, done: 0 };
    corkGrid.replaceChildren();
    list.forEach(({ section, index, titled }) => {
      const title = titled ? sectionTitle(section, index) : "Opening";
      const text = chapterText(section);
      const words = (text.match(WORD_RE) || []).length;
      const status = statuses[title] || "";
      if (counts[status] != null) counts[status] += 1;
      const movable = titled && index >= min;
      const statusButton = el("button", { type: "button", class: "cork-status cork-status-" + (status || "none"), "data-status": status, title: "Change status", text: (STATUSES.find((item) => item.key === status) || STATUSES[0]).label });
      statusButton.addEventListener("click", (event) => {
        event.stopPropagation();
        const next = STATUSES[(STATUSES.findIndex((item) => item.key === status) + 1) % STATUSES.length].key;
        const all = projectData.get("statuses");
        if (next) all[title] = next; else delete all[title];
        projectData.set("statuses", all);
        renderCork();
        decorateOutline();
        const again = corkGrid.querySelector('.cork-card[data-chapter-index="' + index + '"] .cork-status');
        if (again) again.focus();
      });
      const open = el("button", { type: "button", class: "cork-open", text: "Open →" });
      open.addEventListener("click", () => {
        closeModal(cork.backdrop);
        setMobilePane("writing");
        setActiveSection(index, true);
      });
      // One-line synopsis: what happens in this chapter, in the writer's words.
      const synopsis = projectData.get("synopses")[title] || "";
      const synopsisField = el("textarea", { class: "cork-synopsis", rows: "2", maxlength: "400", placeholder: "What happens here? Add a one-line synopsis…", "aria-label": "Synopsis for " + title });
      synopsisField.value = synopsis;
      synopsisField.addEventListener("focus", () => { card.draggable = false; });
      synopsisField.addEventListener("blur", () => { card.draggable = movable; saveSynopsis(title, synopsisField.value); });
      synopsisField.addEventListener("input", () => saveSynopsis(title, synopsisField.value));
      synopsisField.addEventListener("keydown", (event) => { if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); synopsisField.blur(); } });
      synopsisField.addEventListener("mousedown", (event) => event.stopPropagation());
      // Point of view and story time, for multi-POV books and timelines.
      const meta = projectData.get("chapters")[title] || {};
      const povField = el("input", { class: "cork-meta-input cork-pov", type: "text", maxlength: "60", list: "corkCastNames", placeholder: "POV", value: meta.pov || "", "aria-label": "Point-of-view character for " + title });
      const whenField = el("input", { class: "cork-meta-input cork-when", type: "text", maxlength: "80", placeholder: "When (e.g. Day 3, night)", value: meta.when || "", "aria-label": "When " + title + " happens" });
      for (const field of [povField, whenField]) {
        field.addEventListener("focus", () => { card.draggable = false; });
        field.addEventListener("blur", () => { card.draggable = movable; });
        field.addEventListener("mousedown", (event) => event.stopPropagation());
        field.addEventListener("keydown", (event) => { if (event.key === "Enter") { event.preventDefault(); field.blur(); } });
        field.addEventListener("input", () => { saveChapterMeta(title, { pov: povField.value, when: whenField.value }); paintPov(); });
      }
      povField.addEventListener("change", () => { renderPovFilter(); applyPovFilter(); });
      const paintPov = () => {
        const pov = povField.value.trim();
        card.classList.toggle("has-pov", Boolean(pov));
        if (pov) card.style.setProperty("--pov-color", povColour(pov)); else card.style.removeProperty("--pov-color");
      };
      const excerptLength = synopsis ? 110 : 170;
      const card = el("li", { class: "cork-card" + (movable ? " movable" : ""), "data-chapter-index": String(index), draggable: movable ? "true" : "false" }, [
        el("div", { class: "cork-pin", "aria-hidden": "true" }),
        el("div", { class: "cork-number", text: titled ? "Chapter " + (index + 1 - min) : "Before chapter one" }),
        el("h3", { class: "cork-title", text: title }),
        synopsisField,
        el("div", { class: "cork-meta-row" }, [povField, whenField]),
        el("p", { class: "cork-excerpt", text: text ? (text.length > excerptLength ? text.slice(0, excerptLength).replace(/\s+\S*$/, "") + "…" : text) : "Nothing written yet." }),
        el("div", { class: "cork-foot" }, [el("span", { class: "cork-words", text: words.toLocaleString() + (words === 1 ? " word" : " words") }), statusButton, open]),
      ]);
      paintPov();
      card.dataset.when = (meta.when || "").trim();
      corkGrid.appendChild(card);
    });
    if (corkOrder === "story") {
      // Natural order on the "When" text (Day 2 before Day 10); cards with no
      // "When" keep their book order at the end. Reordering is off here.
      const cards = Array.from(corkGrid.children);
      cards.sort((a, b) => {
        const aw = a.dataset.when, bw = b.dataset.when;
        if (!aw !== !bw) return aw ? -1 : 1;
        return (aw && bw ? aw.localeCompare(bw, undefined, { numeric: true, sensitivity: "base" }) : 0) || Number(a.dataset.chapterIndex) - Number(b.dataset.chapterIndex);
      });
      cards.forEach((card) => { card.draggable = false; card.classList.remove("movable"); corkGrid.appendChild(card); });
    }
    corkGrid.classList.toggle("story-order", corkOrder === "story");
    renderPovFilter();
    applyPovFilter();
    const total = list.length;
    corkSummary.textContent = total + (total === 1 ? " card" : " cards") + " · " + counts.done + " done · " + counts.revising + " revising · " + counts.draft + " in draft";
  }
  let corkDrag = null;
  corkGrid.addEventListener("dragstart", (event) => {
    const card = event.target.closest(".cork-card.movable");
    if (!card) return;
    corkDrag = Number(card.dataset.chapterIndex);
    card.classList.add("dragging");
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", String(corkDrag));
  });
  corkGrid.addEventListener("dragover", (event) => {
    if (corkDrag == null) return;
    const card = event.target.closest(".cork-card.movable");
    if (!card) return;
    event.preventDefault();
    corkGrid.querySelectorAll(".drop-target").forEach((node) => node.classList.remove("drop-target"));
    if (Number(card.dataset.chapterIndex) !== corkDrag) card.classList.add("drop-target");
  });
  corkGrid.addEventListener("drop", (event) => {
    const card = event.target.closest(".cork-card.movable");
    if (corkDrag == null || !card) return;
    event.preventDefault();
    const to = Number(card.dataset.chapterIndex);
    const from = corkDrag;
    corkDrag = null;
    if (moveChapter(from, to)) renderCork();
  });
  corkGrid.addEventListener("dragend", () => {
    corkDrag = null;
    corkGrid.querySelectorAll(".dragging,.drop-target").forEach((node) => node.classList.remove("dragging", "drop-target"));
  });
  corkGrid.addEventListener("keydown", (event) => {
    const card = event.target.closest(".cork-card.movable");
    if (!card || !event.altKey || !event.shiftKey || !/^Arrow(Left|Right|Up|Down)$/.test(event.key)) return;
    event.preventDefault();
    const from = Number(card.dataset.chapterIndex);
    const to = from + (event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 1);
    if (moveChapter(from, to)) {
      renderCork();
      const moved = corkGrid.querySelector('.cork-card[data-chapter-index="' + to + '"] .cork-open');
      if (moved) moved.focus();
    }
  });
  function openCork() {
    if (!editor.textContent.trim()) { showToast("Write or import something first, then the corkboard fills itself."); return; }
    renderCork();
    openModal(cork.backdrop);
  }
  window.mmCorkboard = { open: openCork, render: renderCork };
  viewMenu.insertBefore(el("button", { type: "button", class: "view-action", id: "corkboardButton", role: "menuitem", text: "▦ Corkboard", onclick: () => { closeViewMenu(); openCork(); } }), $("readAloudButton"));
  document.addEventListener("keydown", (event) => {
    if (primaryKey(event) && event.altKey && !event.shiftKey && event.code === "KeyB") { event.preventDefault(); openCork(); }
  });
  T.addShortcut(T.mod + " + Alt + B", "Corkboard of chapters");

  // ---------------------------------------------------------------- nudge
  // "Stuck?" prompts: a craft nudge to get the next paragraph moving, using
  // the manuscript's own character names when the analysis has found some.
  const NUDGES = [
    "Have {name} want something small and concrete in this scene, then put one obstacle in the way.",
    "Write the next paragraph using only what {name} can hear and smell.",
    "Cut to the moment ten minutes later. What changed?",
    "Let {name} lie about something, and let the reader notice.",
    "Describe the room through an object {name} would never notice.",
    "Give {name} a line of dialogue that answers a question nobody asked.",
    "End the scene one beat earlier than feels comfortable.",
    "Write the paragraph you are avoiding in the plainest words you have. Polish later.",
    "What does {name} do with their hands right now?",
    "Interrupt the scene: a knock, a call, the weather, a stranger.",
    "Give {name} a memory this place drags up, in two sentences at most.",
    "Raise the stakes by one notch: what does {name} lose if this goes wrong?",
    "Swap a summary for a moment: show one exchange in real time.",
    "Write the line {name} would say if they were braver.",
    "Change the light. Dusk, a power cut, a lamp knocked over.",
    "Let the scene's quietest character speak next.",
  ];
  const nudge = createModal("nudge", "Stuck?", "A small prompt to get the next paragraph moving. Take it, bend it or ignore it.");
  const nudgeText = el("blockquote", { class: "nudge-card", id: "nudgeText", "aria-live": "polite" });
  const nudgeAnother = el("button", { type: "button", class: "small-button", id: "nudgeAnother", text: "Another prompt" });
  const nudgeKeep = el("button", { type: "button", class: "small-button", id: "nudgeKeep", text: "Save to notebook" });
  nudge.body.append(nudgeText, el("div", { class: "nudge-actions" }, [nudgeAnother, nudgeKeep]));
  let lastNudge = -1;
  function nudgeNames() {
    const analysis = (typeof currentAnalysis !== "undefined" && currentAnalysis) || {};
    return (analysis.names || []).slice(0, 6).map((item) => item.word).filter(Boolean);
  }
  function nextNudge() {
    let index = Math.floor(Math.random() * NUDGES.length);
    if (index === lastNudge) index = (index + 1) % NUDGES.length;
    lastNudge = index;
    const names = nudgeNames();
    const name = names.length ? names[Math.floor(Math.random() * names.length)] : "your main character";
    nudgeText.textContent = NUDGES[index].replace(/\{name\}/g, name).replace(/^your/, "Your");
    nudgeKeep.disabled = false;
    nudgeKeep.textContent = "Save to notebook";
  }
  nudgeAnother.addEventListener("click", nextNudge);
  nudgeKeep.addEventListener("click", () => {
    const state = notes;
    const line = "Prompt: " + nudgeText.textContent;
    state.notebook = (state.notebook ? state.notebook.replace(/\s*$/, "") + "\n" : "") + line;
    notebookArea.value = state.notebook;
    scheduleNotesSave();
    nudgeKeep.disabled = true;
    nudgeKeep.textContent = "Saved ✓";
  });
  function openNudge() {
    nextNudge();
    openModal(nudge.backdrop);
  }
  window.mmNudge = { open: openNudge, next: nextNudge };
  viewMenu.insertBefore(el("button", { type: "button", class: "view-action", id: "nudgeButton", role: "menuitem", text: "✦ Stuck? Get a prompt", onclick: () => { closeViewMenu(); openNudge(); } }), $("readAloudButton"));

  // Heading shortcuts: Ctrl/Cmd+Alt+1/2/3 make a heading, Ctrl/Cmd+Alt+0 a paragraph.
  const blockForDigit = { "1": "h1", "2": "h2", "3": "h3", "0": "p" };
  document.addEventListener("keydown", (event) => {
    if (!primaryKey(event) || !event.altKey || event.shiftKey) return;
    const digit = (event.code || "").replace(/^(Digit|Numpad)/, "");
    const tag = blockForDigit[digit] || blockForDigit[event.key];
    if (!tag) return;
    const selection = window.getSelection();
    if (!selection.rangeCount || !editor.contains(selection.anchorNode)) return;
    event.preventDefault();
    document.execCommand("formatBlock", false, "<" + tag + ">");
    if (typeof normalizeSections === "function") normalizeSections();
    if (typeof refreshOutline === "function") refreshOutline();
    T.notifyEdited();
    showToast(tag === "p" ? "Normal paragraph" : "Heading " + tag.slice(1));
  });
  T.addShortcut(T.mod + " + Alt + 1 / 2 / 3", "Make a heading");
  T.addShortcut(T.mod + " + Alt + 0", "Back to a normal paragraph");

  // Drop a manuscript file anywhere on the editor to import it.
  const dropZone = T.el("div", { class: "drop-overlay", id: "dropOverlay", hidden: true });
  dropZone.innerHTML = '<div class="drop-card"><strong>Drop to import into this project</strong><span>.docx, .pdf, .txt or .md</span></div>';
  document.body.appendChild(dropZone);
  const fileField = document.getElementById("fileInput");
  let dragDepth = 0;
  const carriesFiles = (event) => Array.from((event.dataTransfer && event.dataTransfer.types) || []).includes("Files");
  window.addEventListener("dragenter", (event) => {
    if (!carriesFiles(event) || !fileField) return;
    dragDepth += 1;
    dropZone.hidden = false;
  });
  window.addEventListener("dragover", (event) => {
    if (!carriesFiles(event) || !fileField) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
  });
  window.addEventListener("dragleave", (event) => {
    if (!carriesFiles(event)) return;
    dragDepth = Math.max(0, dragDepth - 1);
    if (!dragDepth) dropZone.hidden = true;
  });
  window.addEventListener("drop", (event) => {
    if (!carriesFiles(event) || !fileField) return;
    event.preventDefault();
    dragDepth = 0;
    dropZone.hidden = true;
    const file = event.dataTransfer.files[0];
    if (!file) return;
    if (!/\.(docx|pdf|txt|md|markdown)$/i.test(file.name)) { showToast("Drop a .docx, .pdf, .txt or .md file to import it."); return; }
    window.importIntoOpenProject(file);
  });

  if (typeof activeProjectId !== "undefined" && activeProjectId) loadNotes();

  // Apply saved view preferences.
  document.body.classList.toggle("typewriter-mode", Boolean(viewState.typewriter));
  viewButton.classList.toggle("active", ["typewriter", "lens", "dialogue"].some((name) => viewState[name]));
  if (viewState.lens || viewState.dialogue) setTimeout(paintLenses, 300);
})();

// Projects imported before the stricter heading detection can hold sentences
// that were turned into headings (and so into chapters). This turns them back
// into paragraphs, with a snapshot and an Undo.
async function tidyHeadings() {
  let importer;
  try { importer = await import("/importer.js"); } catch (error) { showToast("Could not load the heading checker."); return 0; }
  const T = window.mmTools;
  const count = T.runBulkChange("Tidy headings", () => {
    let changed = 0;
    for (const heading of Array.from(editor.querySelectorAll("h1,h2,h3,h4,h5,h6"))) {
      if (!importer.headingLooksLikeProse(heading.textContent)) continue;
      const paragraph = document.createElement("p");
      paragraph.innerHTML = heading.innerHTML;
      heading.replaceWith(paragraph);
      changed += 1;
    }
    if (changed) { normalizeSections(true); refreshOutline(); }
    return changed;
  });
  if (!count) showToast("Every heading looks like a real heading.");
  return count;
}
window.mmTidyHeadings = tidyHeadings;

// Pick up where you left off: remember the chapter, caret and scroll position
// for each project in this browser, and return there when it is opened again.
(function rememberPlace() {
  const key = (id) => "mm.place." + id;
  let restoring = false;
  let timer = null;
  function caretOffset() {
    const selection = window.getSelection();
    if (!selection.rangeCount || !editor.contains(selection.anchorNode)) return null;
    const index = buildTextIndex();
    const entry = index.nodes.find((item) => item.node === selection.anchorNode);
    return entry ? entry.start + Math.min(selection.anchorOffset, entry.node.nodeValue.length) : null;
  }
  function remember() {
    if (restoring || !activeProjectId) return;
    const sections = Array.from(editor.querySelectorAll(":scope > .mm-section"));
    const section = sections.findIndex((node) => node.classList.contains("mm-section-active"));
    const previous = (() => { try { return JSON.parse(localStorage.getItem(key(activeProjectId)) || "null"); } catch { return null; } })() || {};
    const offset = caretOffset();
    const place = { section: Math.max(0, section), title: sections[section] ? sectionTitle(sections[section], section) : "", scroll: Math.round(editor.scrollTop), offset: offset === null ? previous.offset ?? null : offset, at: Date.now() };
    try { localStorage.setItem(key(activeProjectId), JSON.stringify(place)); } catch {}
  }
  const later = () => { clearTimeout(timer); timer = setTimeout(remember, 600); };
  document.addEventListener("selectionchange", () => { if (editor.contains(document.getSelection().anchorNode)) later(); });
  editor.addEventListener("scroll", later, { passive: true });
  window.addEventListener("pagehide", remember);
  document.addEventListener("mm:project-loaded", (event) => {
    let place = null;
    try { place = JSON.parse(localStorage.getItem(key(event.detail.id)) || "null"); } catch {}
    if (!place) return;
    const sections = Array.from(editor.querySelectorAll(":scope > .mm-section"));
    const target = Math.min(Number(place.section) || 0, Math.max(0, sections.length - 1));
    if (!target && !place.scroll && !place.offset) return;
    restoring = true;
    setActiveSection(target);
    requestAnimationFrame(() => {
      editor.scrollTop = Number(place.scroll) || 0;
      if (place.offset !== null && place.offset !== undefined) {
        const index = buildTextIndex();
        const range = rangeForOffsets(index, Math.min(place.offset, index.text.length), Math.min(place.offset, index.text.length));
        if (range && sections[target] && sections[target].contains(range.startContainer)) {
          const selection = window.getSelection();
          selection.removeAllRanges();
          selection.addRange(range);
        }
      }
      setTimeout(() => { restoring = false; }, 300);
      if (target > 0 || (Number(place.scroll) || 0) > 200) {
        showToast("Picked up where you left off" + (sections[target] ? " — " + sectionTitle(sections[target], target) : "") + ".");
      }
    });
  });
})();

// Submission check: what to tidy before the manuscript goes out (placeholders,
// stub chapters, chapter numbering, quote style, dashes, spacing, comments,
// title). Each item can jump to the first problem, and quote, dash and
// spacing problems can be fixed across the whole manuscript in one go.
(function submissionCheck() {
  const T = window.mmTools;
  const { el, createModal, openModal } = T;
  const modal = createModal("readiness", "Submission check", "A last look before your manuscript goes to an agent, editor or beta reader.");
  modal.modal.classList.add("readiness-modal");
  const score = el("div", { class: "readiness-score", id: "readinessScore", "aria-live": "polite" });
  const list = el("ul", { class: "readiness-list", id: "readinessList" });
  modal.body.append(score, list);
  let readiness = null;
  const load = async () => readiness || (readiness = await import("/readiness.js"));

  function chapterSpans(index) {
    const sections = Array.from(editor.querySelectorAll(":scope > .mm-section"));
    const starts = sections.map((section) => {
      const walker = document.createTreeWalker(section, NodeFilter.SHOW_TEXT);
      let node;
      while ((node = walker.nextNode())) {
        const entry = index.nodes.find((item) => item.node === node);
        if (entry) return entry.start;
      }
      return null;
    });
    const spans = [];
    sections.forEach((section, i) => {
      const first = section.firstElementChild;
      if (!first || !/^H[1-6]$/.test(first.tagName) || starts[i] === null) return;
      const next = starts.slice(i + 1).find((value) => value !== null);
      spans.push({ title: first.textContent.trim(), start: starts[i], end: next === undefined ? index.text.length : next, section: i });
    });
    return spans;
  }
  window.mmChapterSpans = chapterSpans;

  // Opened from a search on the projects page: find the passage straight away.
  document.addEventListener("mm:project-loaded", () => {
    const params = new URLSearchParams(location.search);
    const query = (params.get("find") || "").slice(0, 100);
    if (!query) return;
    params.delete("find");
    history.replaceState(history.state, "", location.pathname + (params.toString() ? "?" + params : "") + location.hash);
    setTimeout(() => T.openFindBar(query, { wholeWord: false, matchCase: false }), 150);
  });

  // Rewrite every text node with a function, as one undoable bulk change.
  function fixEverywhere(label, transform) {
    return T.runBulkChange(label, () => {
      let changed = 0;
      let previousText = "";
      let previousBlock = null;
      const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
      let node;
      while ((node = walker.nextNode())) {
        // Context runs within a paragraph, never across a paragraph break.
        const block = node.parentElement && node.parentElement.closest("p,h1,h2,h3,h4,h5,h6,li,blockquote");
        if (block !== previousBlock) { previousText = ""; previousBlock = block; }
        const before = node.nodeValue;
        const after = transform(before, previousText.slice(-1));
        if (after !== before) { node.nodeValue = after; changed += 1; }
        previousText = node.nodeValue || previousText;
      }
      return changed;
    });
  }

  async function render() {
    const lib = await load();
    const index = buildTextIndex();
    const comments = window.mmNotes ? window.mmNotes.openCount() : 0;
    const chapterMeta = window.mmProjectData ? window.mmProjectData.get("chapters") : {};
    const report = lib.readinessReport({ title: titleInput.value, text: index.text, chapters: chapterSpans(index), openComments: comments, pov: Object.fromEntries(Object.entries(chapterMeta).map(([key, meta]) => [key, meta && meta.pov])) });
    score.replaceChildren(
      el("strong", { text: report.passed + " of " + report.total }),
      el("span", { text: report.passed === report.total ? " checks passed — ready to send." : " checks passed." }),
    );
    score.classList.toggle("all-good", report.passed === report.total);
    list.replaceChildren(...report.checks.map((item) => {
      const actions = [];
      if (!item.ok && item.hits.length) {
        actions.push(el("button", { type: "button", class: "readiness-action", text: item.hits.length > 1 ? "Show first" : "Show", onclick: () => { T.closeModal(modal.backdrop); setMobilePane("writing"); jumpToOffsets(item.hits[0].start, item.hits[0].end); } }));
      }
      if (!item.ok && item.fix === "renumber") actions.push(el("button", { type: "button", class: "readiness-action primary", text: "Renumber chapters", onclick: async () => { if (await renumberChapters()) render(); } }));
      const fixes = { curly: ["Make all quotes curly", (value, before) => lib.curlyQuotes(value, before)], dashes: ["Use em dashes", (value) => lib.fixDashes(value)], spacing: ["Fix spacing", (value) => lib.fixSpacing(value)] };
      if (!item.ok && item.fix && fixes[item.fix]) {
        const [label, transform] = fixes[item.fix];
        actions.push(el("button", { type: "button", class: "readiness-action primary", text: label, onclick: () => { const count = fixEverywhere(label, transform); if (count) render(); } }));
      }
      if (!item.ok && item.action === "comments") actions.push(el("button", { type: "button", class: "readiness-action", text: "Open comments", onclick: () => { T.closeModal(modal.backdrop); window.mmNotes.open("comments"); } }));
      if (!item.ok && item.id === "title") actions.push(el("button", { type: "button", class: "readiness-action", text: "Rename", onclick: () => { T.closeModal(modal.backdrop); titleInput.focus(); titleInput.select(); } }));
      return el("li", { class: "readiness-item " + (item.ok ? "ok" : "warn"), "data-check": item.id }, [
        el("span", { class: "readiness-mark", "aria-hidden": "true", text: item.ok ? "✓" : "!" }),
        el("div", { class: "readiness-text" }, [el("strong", { text: item.label }), el("p", { text: item.detail })]),
        actions.length ? el("div", { class: "readiness-actions" }, actions) : null,
      ]);
    }));
  }
  // Renumber "Chapter N" headings in order (after chapters were moved),
  // keeping corkboard statuses and synopses with their chapters.
  async function renumberChapters() {
    const lib = await load();
    const headings = Array.from(editor.querySelectorAll(":scope > .mm-section")).map((section) => section.firstElementChild).filter((node) => node && /^H[1-6]$/.test(node.tagName));
    const before = headings.map((node) => node.textContent.trim());
    const after = lib.renumberTitles(before);
    const renamed = new Map();
    const count = T.runBulkChange("Renumber chapters", () => {
      let changed = 0;
      headings.forEach((node, i) => {
        if (after[i] === before[i]) return;
        node.textContent = after[i];
        renamed.set(before[i], after[i]);
        changed += 1;
      });
      if (changed) refreshOutline();
      return changed;
    });
    if (!count) { showToast("Chapter numbers are already in order."); return 0; }
    for (const name of ["statuses", "synopses", "chapters"]) {
      const map = window.mmProjectData.get(name);
      const next = {};
      for (const [title, value] of Object.entries(map)) next[renamed.has(title) ? renamed.get(title) : title] = value;
      window.mmProjectData.set(name, next);
    }
    if (window.mmCorkboard) window.mmCorkboard.render();
    return count;
  }
  window.mmRenumberChapters = renumberChapters;

  // Split the chapter at the caret's paragraph, or merge the current chapter
  // into the one before it. Numbered chapters are renumbered afterwards.
  function caretBlock() {
    const selection = window.getSelection();
    if (!selection.rangeCount || !editor.contains(selection.anchorNode)) return null;
    const node = selection.anchorNode.nodeType === 1 ? selection.anchorNode : selection.anchorNode.parentElement;
    const block = node && node.closest(".mm-section > *");
    return block && editor.contains(block) ? block : null;
  }
  const isNumbered = (title) => /^chapter\s+\S/i.test(title);
  async function splitChapter() {
    const block = caretBlock();
    if (!block) { showToast("Put the cursor in the paragraph where the new chapter should start."); return false; }
    const section = block.closest(".mm-section");
    const first = section.firstElementChild;
    if (block === first || /^H[1-6]$/.test(block.tagName)) { showToast("Put the cursor in a paragraph inside the chapter, not on its heading."); return false; }
    const lib = await load();
    const level = first && /^H[1-6]$/.test(first.tagName) ? first.tagName.toLowerCase() : (editor.querySelector(":scope > .mm-section > h1,:scope > .mm-section > h2") || { tagName: "H1" }).tagName.toLowerCase();
    const currentTitle = first && /^H[1-6]$/.test(first.tagName) ? first.textContent.trim() : "";
    const base = (currentTitle.match(/^(chapter\s+[A-Za-z0-9]+(?:-[A-Za-z]+)?)/i) || [])[1];
    const number = base ? lib.chapterNumber(base) : null;
    const title = base && number !== null ? lib.renumberTitle(base, number + 1) : "New chapter";
    const heading = document.createElement(level);
    T.runBulkChange("Split chapter", () => {
      heading.textContent = title;
      block.before(heading);
      normalizeSections(true);
      refreshOutline();
      return 1;
    });
    const sections = Array.from(editor.querySelectorAll(":scope > .mm-section"));
    const index = sections.findIndex((node) => node.contains(heading));
    if (index >= 0) setActiveSection(index, true);
    if (base && number !== null) await renumberChapters();
    const range = document.createRange();
    range.selectNodeContents(heading);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    editor.focus({ preventScroll: true });
    showToast("New chapter started — type to rename it.");
    return true;
  }
  async function mergeChapter() {
    const sections = Array.from(editor.querySelectorAll(":scope > .mm-section"));
    const index = sections.findIndex((node) => node.classList.contains("mm-section-active"));
    const section = sections[index];
    const heading = section && section.firstElementChild;
    if (index <= 0 || !heading || !/^H[1-6]$/.test(heading.tagName)) { showToast("Open the chapter to merge into the one before it."); return false; }
    const title = heading.textContent.trim();
    T.runBulkChange("Merge chapters", () => {
      heading.remove();
      normalizeSections(true);
      refreshOutline();
      return 1;
    });
    setActiveSection(index - 1, false);
    if (isNumbered(title)) await renumberChapters();
    showToast("“" + title + "” merged into the chapter before it.");
    return true;
  }
  window.mmChapterTools = { split: splitChapter, merge: mergeChapter };
  async function openReadiness() {
    await render();
    openModal(modal.backdrop);
  }
  window.mmReadiness = { open: openReadiness };
})();

// ------------------------------------------------------------------ characters
// A cast list built from the manuscript itself: every name, how often and
// where it appears, and a note per character (age, look, voice, wants). Names
// can be hidden when the finder is wrong, or added by hand.
(function characters() {
  const T = window.mmTools;
  if (!T) return;
  const { el, createModal, openModal, closeModal } = T;
  // Kept with the project's notes, so it syncs to the account.
  const state = () => Object.assign({ notes: {}, hidden: [], added: [] }, window.mmProjectData.get("cast"));
  const save = (value) => window.mmProjectData.set("cast", value);

  const modal = createModal("cast", "Characters", "Everyone the manuscript names, where they appear, and your notes on each. Found automatically: hide anything that isn't a character, or add a name it missed.");
  modal.modal.classList.add("cast-modal");
  const addInput = el("input", { class: "settings-field cast-add-input", id: "castAddInput", type: "text", maxlength: "60", placeholder: "Add a name…", "aria-label": "Add a character name" });
  const addButton = el("button", { type: "button", class: "cast-button primary", id: "castAddButton", text: "Add" });
  const summary = el("p", { class: "tool-note cast-summary", id: "castSummary" });
  const list = el("div", { class: "cast-list", id: "castList" });
  const footer = el("div", { class: "cast-footer" });
  modal.body.append(el("div", { class: "cast-add" }, [addInput, addButton]), summary, list, footer);
  let lib = null;
  const load = async () => lib || (lib = await import("/cast.js"));

  function addName() {
    const name = addInput.value.trim();
    if (!name) return;
    const current = state();
    if (!current.added.includes(name)) current.added.push(name);
    current.hidden = current.hidden.filter((item) => item !== name);
    save(current);
    addInput.value = "";
    render();
  }
  addButton.addEventListener("click", addName);
  addInput.addEventListener("keydown", (event) => { if (event.key === "Enter") { event.preventDefault(); addName(); } });

  async function render() {
    const cast = await load();
    const index = buildTextIndex();
    const chapters = window.mmChapterSpans ? window.mmChapterSpans(index) : [];
    const current = state();
    const found = cast.findCast(index.text, chapters);
    const names = new Set(found.map((item) => item.name));
    for (const name of current.added) {
      if (names.has(name)) continue;
      const item = cast.countName(index.text, chapters, name);
      if (item) found.unshift(item);
    }
    // Characters with notes stay listed even if they drop out of the text.
    for (const name of Object.keys(current.notes)) {
      if (current.notes[name] && !found.some((item) => item.name === name)) found.push({ ...cast.countName(index.text, chapters, name), added: true });
    }
    const visible = found.filter((item) => !current.hidden.includes(item.name));
    const lines = cast.dialogueBy ? cast.dialogueBy(index.text, visible.map((item) => item.name)) : {};
    list.replaceChildren();
    summary.textContent = visible.length
      ? visible.length + (visible.length === 1 ? " character" : " characters") + (chapters.length ? " across " + chapters.length + (chapters.length === 1 ? " chapter." : " chapters.") : ".")
      : "No names found yet. Names show up once they appear a few times mid-sentence, or add one above.";
    for (const item of visible) {
      const note = el("textarea", { class: "cast-note", rows: "2", maxlength: "2000", placeholder: "Age, look, voice, what they want…", "aria-label": "Notes on " + item.name });
      note.value = current.notes[item.name] || "";
      note.addEventListener("input", () => {
        const latest = state();
        if (note.value.trim()) latest.notes[item.name] = note.value; else delete latest.notes[item.name];
        save(latest);
      });
      const strip = el("div", { class: "cast-strip", role: "img", "aria-label": item.name + " appears in " + item.chapters.length + " of " + chapters.length + " chapters" });
      chapters.forEach((chapter, i) => {
        const present = item.chapters.includes(i);
        strip.append(el("button", { type: "button", tabindex: "-1", class: "cast-cell" + (present ? " on" : ""), title: chapter.title + (present ? "" : " (not mentioned)"),
          onclick: () => { closeModal(modal.backdrop); setMobilePane("writing"); setActiveSection(chapter.section, true); } }));
      });
      const firstChapter = item.first ? chapters.find((chapter) => item.first.start >= chapter.start && item.first.start < chapter.end) : null;
      const spoken = lines[item.name] || [];
      const meta = item.count
        ? item.count.toLocaleString() + (item.count === 1 ? " mention" : " mentions") + (spoken.length ? " · " + spoken.length + (spoken.length === 1 ? " line" : " lines") : "") + (firstChapter ? " · first in “" + firstChapter.title + "”" : "")
        : "Not in the text yet";
      // Everything this character says, to check their voice stays theirs.
      const linesBox = el("ol", { class: "cast-lines", hidden: true });
      spoken.slice(0, 200).forEach((quote) => linesBox.append(el("li", {}, [el("button", { type: "button", class: "cast-line", text: "“" + (quote.text.length > 220 ? quote.text.slice(0, 217) + "…" : quote.text) + "”", title: "Show in the manuscript",
        onclick: () => { closeModal(modal.backdrop); setMobilePane("writing"); jumpToOffsets(quote.start, quote.end); } })])));
      const actions = [];
      if (item.first) actions.push(el("button", { type: "button", class: "cast-button", text: "First mention", onclick: () => { closeModal(modal.backdrop); setMobilePane("writing"); jumpToOffsets(item.first.start, item.first.end); } }));
      if (spoken.length) {
        const toggle = el("button", { type: "button", class: "cast-button cast-lines-toggle", "aria-expanded": "false", text: "Their lines (" + spoken.length + ")" });
        toggle.addEventListener("click", () => {
          linesBox.hidden = !linesBox.hidden;
          toggle.setAttribute("aria-expanded", String(!linesBox.hidden));
        });
        actions.push(toggle);
      }
      if (item.count) actions.push(el("button", { type: "button", class: "cast-button", text: "Find all", onclick: () => { closeModal(modal.backdrop); setMobilePane("writing"); T.openFindBar(item.name, { wholeWord: true, matchCase: true }); } }));
      actions.push(el("button", { type: "button", class: "cast-button cast-rename", text: "Rename…", title: "Rename everywhere in the manuscript", onclick: () => askRename(item.name, render) }));
      actions.push(el("button", { type: "button", class: "cast-button", text: item.added ? "Remove" : "Hide", title: item.added ? "Remove this name from the list" : "Not a character? Hide it",
        onclick: () => {
          const latest = state();
          if (item.added) { latest.added = latest.added.filter((name) => name !== item.name); delete latest.notes[item.name]; }
          else latest.hidden.push(item.name);
          save(latest);
          render();
        } }));
      list.append(el("article", { class: "cast-card", "data-name": item.name }, [
        el("div", { class: "cast-head" }, [el("strong", { class: "cast-name", text: item.name }), el("span", { class: "cast-meta", text: meta })]),
        chapters.length ? strip : null,
        note,
        el("div", { class: "cast-actions" }, actions),
        linesBox,
      ]));
    }
    footer.replaceChildren();
    if (current.hidden.length) {
      footer.append(el("button", { type: "button", class: "cast-button", id: "castShowHidden", text: "Show " + current.hidden.length + " hidden " + (current.hidden.length === 1 ? "name" : "names"),
        onclick: () => { const latest = state(); latest.hidden = []; save(latest); render(); } }));
    }
  }

  async function open() {
    await render();
    openModal(modal.backdrop);
  }
  // Rename a character or term everywhere, as one undoable change: every
  // whole-word mention in the same case pattern (Mara, mara, MARA), then the
  // notes, POV tags and lists that use the old name.
  function renameEverywhere(from, to) {
    const editor = document.getElementById("richEditor");
    const shapes = (value) => [value, value.toLowerCase(), value.charAt(0).toUpperCase() + value.slice(1), value.toUpperCase()];
    const pairs = new Map();
    const fromShapes = shapes(from), toShapes = shapes(to);
    fromShapes.forEach((shape, i) => { if (!pairs.has(shape)) pairs.set(shape, toShapes[i]); });
    const escaped = [...pairs.keys()].sort((a, b) => b.length - a.length).map((value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
    const re = new RegExp("(?<![A-Za-z0-9])(" + escaped.join("|") + ")(?![A-Za-z0-9])", "g");
    let count = 0;
    T.runBulkChange("Rename “" + from + "” to “" + to + "”", () => {
      const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
      let node;
      while ((node = walker.nextNode())) {
        const after = node.nodeValue.replace(re, (match) => { count += 1; return pairs.get(match); });
        if (after !== node.nodeValue) node.nodeValue = after;
      }
      return count;
    });
    // Carry the writer's notes and tags over to the new name.
    const cast = state();
    if (cast.notes[from] != null) { cast.notes[to] = [cast.notes[to], cast.notes[from]].filter(Boolean).join("\n"); delete cast.notes[from]; }
    cast.added = [...new Set(cast.added.map((name) => (name === from ? to : name)))];
    cast.hidden = cast.hidden.filter((name) => name !== from);
    save(cast);
    const chapterMeta = window.mmProjectData.get("chapters");
    let povChanged = false;
    for (const meta of Object.values(chapterMeta)) if (meta && meta.pov === from) { meta.pov = to; povChanged = true; }
    if (povChanged) window.mmProjectData.set("chapters", chapterMeta);
    const bible = window.mmProjectData.get("bible", []) || [];
    const entry = bible.find((item) => item && item.name === from);
    if (entry) { entry.name = to; window.mmProjectData.set("bible", bible); }
    return count;
  }
  function askRename(name, after) {
    const next = (window.prompt("Rename “" + name + "” everywhere in the manuscript to:", name) || "").replace(/\s+/g, " ").trim();
    if (!next || next === name) return;
    const count = renameEverywhere(name, next);
    showToast(count ? "Renamed " + count + (count === 1 ? " mention" : " mentions") + " to “" + next + "”." : "No mentions of “" + name + "” to rename; notes moved to “" + next + "”.");
    if (after) after();
  }
  window.mmRename = { everywhere: renameEverywhere, ask: askRename };
  window.mmCast = { open, render };
})();

// ------------------------------------------------------------------ story bible
// Places, objects, invented terms, groups and events: one card each, with
// notes, other names it goes by, and where the manuscript mentions it.
(function storyBible() {
  const T = window.mmTools;
  if (!T) return;
  const { el, createModal, openModal, closeModal } = T;
  const KINDS = [["place", "Place"], ["object", "Object"], ["term", "Term"], ["group", "Group"], ["event", "Event"], ["other", "Other"]];
  const entries = () => (window.mmProjectData.get("bible", []) || []).filter((item) => item && item.id && item.name);
  const save = (list) => window.mmProjectData.set("bible", list);
  let filter = "";

  const modal = createModal("bible", "Story bible", "The places, objects, terms and groups of your world, with notes and every mention. Add other names an entry goes by (“the Marsh”) and they're counted too.");
  modal.modal.classList.add("cast-modal");
  const nameInput = el("input", { class: "settings-field cast-add-input", id: "bibleName", type: "text", maxlength: "80", placeholder: "Add a place, object, term…", "aria-label": "New entry name" });
  const kindSelect = el("select", { class: "settings-field bible-kind-select", id: "bibleKind", "aria-label": "Kind" }, KINDS.map(([key, label]) => el("option", { value: key, text: label })));
  const addButton = el("button", { type: "button", class: "cast-button primary", id: "bibleAdd", text: "Add" });
  const tabs = el("div", { class: "bible-tabs", id: "bibleTabs", role: "group", "aria-label": "Show kind" });
  const summary = el("p", { class: "tool-note cast-summary", id: "bibleSummary" });
  const list = el("div", { class: "cast-list", id: "bibleList" });
  const download = el("button", { type: "button", class: "cast-button", id: "bibleDownload", text: "Download story bible (.md)", title: "Characters, world and chapter outline in one document" });
  download.addEventListener("click", () => downloadBible());
  modal.body.append(el("div", { class: "cast-add" }, [nameInput, kindSelect, addButton]), tabs, summary, list, el("div", { class: "cast-footer" }, [download]));

  // One document with everything an editor or a sequel needs: characters
  // and their notes, the world by kind, and the chapter outline.
  function bibleMarkdown() {
    const title = (document.getElementById("titleInput") || {}).value || "Untitled manuscript";
    const flat = (value) => String(value || "").trim().replace(/\r?\n/g, "\n  ");
    const out = ["# " + title + " — story bible", ""];
    const cast = window.mmProjectData.get("cast");
    const people = [...new Set([...(cast.added || []), ...Object.keys(cast.notes || {})])].filter((name) => !(cast.hidden || []).includes(name)).sort((a, b) => a.localeCompare(b));
    if (people.length) {
      out.push("## Characters", "");
      people.forEach((name) => out.push("- **" + name + "**" + (cast.notes && cast.notes[name] ? ": " + flat(cast.notes[name]) : "")));
      out.push("");
    }
    const all = entries();
    if (all.length) {
      out.push("## World", "");
      for (const [key, label] of KINDS) {
        const group = all.filter((item) => item.kind === key).sort((a, b) => a.name.localeCompare(b.name));
        if (!group.length) continue;
        out.push("### " + (key === "other" ? "Other" : label + (label.endsWith("s") ? "" : "s")), "");
        group.forEach((item) => out.push("- **" + item.name + "**" + (item.aliases ? " (also: " + item.aliases + ")" : "") + (item.notes ? ": " + flat(item.notes) : "")));
        out.push("");
      }
    }
    const structure = window.mmProjectData.get("structure");
    const beatNotes = Object.entries((structure && structure.notes) || {}).filter(([, value]) => String(value).trim());
    if (beatNotes.length) {
      out.push("## Structure", "");
      beatNotes.forEach(([key, value]) => out.push("- **" + key.replace(/-/g, " ").replace(/^./, (c) => c.toUpperCase()) + "**: " + flat(value)));
      out.push("");
    }
    if (window.mmOutlineText) {
      out.push("## Outline", "");
      window.mmOutlineText().split("\n").slice(2).forEach((line) => out.push(line.startsWith("   ") ? "   " + line.trim() : line ? "- " + line : ""));
      out.push("");
    }
    return out.join("\n").replace(/\n{3,}/g, "\n\n").trim() + "\n";
  }
  function downloadBible() {
    const title = (document.getElementById("titleInput") || {}).value || "manuscript";
    const blob = new Blob([bibleMarkdown()], { type: "text/markdown;charset=utf-8" });
    const link = el("a", { href: URL.createObjectURL(blob), download: (title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "manuscript") + "-story-bible.md" });
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(link.href), 2000);
    showToast("Story bible downloaded.");
  }

  function add() {
    const name = nameInput.value.replace(/\s+/g, " ").trim();
    if (!name) { nameInput.focus(); return; }
    const all = entries();
    if (all.some((item) => item.name.toLowerCase() === name.toLowerCase())) { showToast("“" + name + "” is already in the bible."); return; }
    all.push({ id: "b" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), name, kind: kindSelect.value, aliases: "", notes: "" });
    save(all);
    nameInput.value = "";
    filter = "";
    render();
    const card = list.querySelector('.bible-card[data-name="' + CSS.escape(name) + '"] .cast-note');
    if (card) card.focus();
  }
  addButton.addEventListener("click", add);
  nameInput.addEventListener("keydown", (event) => { if (event.key === "Enter") { event.preventDefault(); add(); } });

  const escape = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/['‘’]/g, "['‘’]");
  function mentions(item, text, chapters) {
    const names = [item.name, ...String(item.aliases || "").split(/[,;]/)].map((value) => value.trim()).filter((value) => value.length > 1);
    if (!names.length) return { count: 0, chapters: [], first: null };
    const re = new RegExp("(?<![A-Za-z0-9])(?:" + names.sort((a, b) => b.length - a.length).map(escape).join("|") + ")(?![A-Za-z0-9])", "gi");
    const hits = [];
    let match;
    while ((match = re.exec(text)) && hits.length < 5000) hits.push({ start: match.index, end: match.index + match[0].length });
    const inChapters = [...new Set(hits.map((hit) => chapters.findIndex((c) => hit.start >= c.start && hit.start < c.end)).filter((i) => i >= 0))];
    return { count: hits.length, chapters: inChapters, first: hits[0] || null, pattern: names };
  }
  function update(id, patch) {
    const all = entries();
    const item = all.find((entry) => entry.id === id);
    if (!item) return;
    Object.assign(item, patch);
    save(all);
  }

  function render() {
    const all = entries();
    const index = buildTextIndex();
    const chapters = window.mmChapterSpans ? window.mmChapterSpans(index) : [];
    const used = new Set(all.map((item) => item.kind));
    tabs.replaceChildren(...[["", "All"], ...KINDS.filter(([key]) => used.has(key))].map(([key, label]) => {
      const count = key ? all.filter((item) => item.kind === key).length : all.length;
      const button = el("button", { type: "button", class: "bible-tab", "data-kind": key, "aria-pressed": String(filter === key), text: label + " " + count });
      button.addEventListener("click", () => { filter = filter === key ? "" : key; render(); });
      return button;
    }));
    tabs.hidden = all.length < 2;
    const shown = all.filter((item) => !filter || item.kind === filter).sort((a, b) => a.name.localeCompare(b.name));
    summary.textContent = all.length ? all.length + (all.length === 1 ? " entry" : " entries") + (filter ? " · showing " + shown.length : "") + "." : "Nothing here yet. Add the first place, object or term above.";
    list.replaceChildren();
    for (const item of shown) {
      const found = mentions(item, index.text, chapters);
      const kind = el("select", { class: "bible-kind", "aria-label": "Kind of " + item.name }, KINDS.map(([key, label]) => el("option", { value: key, text: label, selected: key === item.kind })));
      kind.value = item.kind;
      kind.addEventListener("change", () => { update(item.id, { kind: kind.value }); render(); });
      const aliases = el("input", { class: "bible-aliases", type: "text", maxlength: "200", placeholder: "Also called… (comma-separated)", value: item.aliases || "", "aria-label": "Other names for " + item.name });
      aliases.addEventListener("change", () => { update(item.id, { aliases: aliases.value.trim() }); render(); });
      const note = el("textarea", { class: "cast-note", rows: "3", maxlength: "4000", placeholder: "What it looks like, its history, its rules…", "aria-label": "Notes on " + item.name });
      note.value = item.notes || "";
      note.addEventListener("input", () => update(item.id, { notes: note.value }));
      const strip = el("div", { class: "cast-strip", role: "img", "aria-label": item.name + " is mentioned in " + found.chapters.length + " of " + chapters.length + " chapters" });
      chapters.forEach((chapter, i) => {
        const present = found.chapters.includes(i);
        strip.append(el("button", { type: "button", tabindex: "-1", class: "cast-cell" + (present ? " on" : ""), title: chapter.title + (present ? "" : " (not mentioned)"),
          onclick: () => { closeModal(modal.backdrop); setMobilePane("writing"); setActiveSection(chapter.section, true); } }));
      });
      const firstChapter = found.first ? chapters.find((chapter) => found.first.start >= chapter.start && found.first.start < chapter.end) : null;
      const actions = [];
      if (found.first) actions.push(el("button", { type: "button", class: "cast-button", text: "First mention", onclick: () => { closeModal(modal.backdrop); setMobilePane("writing"); jumpToOffsets(found.first.start, found.first.end); } }));
      if (found.count) actions.push(el("button", { type: "button", class: "cast-button", text: "Find all", onclick: () => { closeModal(modal.backdrop); setMobilePane("writing"); T.openFindBar(item.name, { wholeWord: true, matchCase: false }); } }));
      actions.push(el("button", { type: "button", class: "cast-button bible-rename", text: "Rename…", title: "Rename everywhere in the manuscript", onclick: () => window.mmRename && window.mmRename.ask(item.name, render) }));
      actions.push(el("button", { type: "button", class: "cast-button", text: "Delete", onclick: () => {
        if ((item.notes || "").trim() && !window.confirm("Delete “" + item.name + "” and its notes?")) return;
        save(entries().filter((entry) => entry.id !== item.id));
        render();
      } }));
      list.append(el("article", { class: "cast-card bible-card", "data-name": item.name, "data-kind": item.kind }, [
        el("div", { class: "cast-head" }, [
          el("strong", { class: "bible-name", text: item.name }), kind,
          el("span", { class: "cast-meta bible-meta", text: found.count ? found.count.toLocaleString() + (found.count === 1 ? " mention" : " mentions") + (firstChapter ? " · first in “" + firstChapter.title + "”" : "") : "Not in the text yet" }),
        ]),
        aliases,
        chapters.length ? strip : null,
        note,
        el("div", { class: "cast-actions" }, actions),
      ]));
    }
  }
  function open() {
    render();
    openModal(modal.backdrop);
    setTimeout(() => { if (!modal.backdrop.contains(document.activeElement) || document.activeElement === modal.backdrop) nameInput.focus(); }, 40);
  }
  window.mmBible = { open, render, markdown: bibleMarkdown, download: downloadBible };
})();

// ------------------------------------------------------------------ structure
// Where the beats of a chosen beat sheet fall in the book as written: which
// chapter and passage sits at the midpoint, at 25 %, at the climax. Each beat
// can carry the writer's own note on what happens there.
(function storyStructure() {
  const T = window.mmTools;
  if (!T) return;
  const { el, createModal, openModal, closeModal } = T;
  let lib = null;
  const load = async () => lib || (lib = await import("/structure.js"));
  const state = () => Object.assign({ template: "", basis: "current", notes: {} }, window.mmProjectData.get("structure"));
  const save = (value) => window.mmProjectData.set("structure", value);

  const modal = createModal("structure", "Story structure", "Pick a beat sheet to see where each beat lands in your book as written. Positions are guides, not rules: most novels drift a few per cent.");
  modal.modal.classList.add("structure-modal");
  const templateSelect = el("select", { class: "settings-field", id: "structureTemplate", "aria-label": "Beat sheet" });
  const basisSelect = el("select", { class: "settings-field", id: "structureBasis", "aria-label": "Measure against" }, [
    el("option", { value: "current", text: "Against current length" }),
    el("option", { value: "target", text: "Against target length" }),
  ]);
  const timeline = el("div", { class: "structure-timeline", id: "structureTimeline", "aria-hidden": "true" });
  const note = el("p", { class: "tool-note", id: "structureNote" });
  const list = el("ol", { class: "structure-list", id: "structureList" });
  modal.body.append(el("div", { class: "structure-controls" }, [templateSelect, basisSelect]), note, timeline, list);
  templateSelect.addEventListener("change", () => { const current = state(); current.template = templateSelect.value; save(current); render(); });
  basisSelect.addEventListener("change", () => { const current = state(); current.basis = basisSelect.value; save(current); render(); });

  async function render() {
    const { TEMPLATES, placeBeats, wordOffset, countWords } = await load();
    const current = state();
    if (!templateSelect.options.length) {
      templateSelect.append(el("option", { value: "", text: "Choose a beat sheet…" }), ...Object.entries(TEMPLATES).map(([key, template]) => el("option", { value: key, text: template.label })));
    }
    templateSelect.value = current.template;
    basisSelect.value = current.basis;
    const index = buildTextIndex();
    const spans = window.mmChapterSpans ? window.mmChapterSpans(index) : [];
    const chapters = spans.length ? spans.map((span) => ({ title: span.title, start: span.start, end: span.end, section: span.section, words: countWords(index.text.slice(span.start, span.end)) }))
      : [{ title: "Manuscript", start: 0, end: index.text.length, section: 0, words: countWords(index.text) }];
    const total = chapters.reduce((sum, chapter) => sum + chapter.words, 0);
    let target = 0;
    try { target = Number(JSON.parse(localStorage.getItem("mm.target." + String(activeProjectId || "")) || "0")) || 0; } catch {}
    const useTarget = current.basis === "target" && target > 0;
    const basis = useTarget ? Math.max(target, 1) : total;
    list.replaceChildren();
    timeline.replaceChildren();
    if (!current.template) {
      note.textContent = "Three acts suits most stories; the hero's journey suits quests; seven points suits plot-driven books.";
      return;
    }
    note.textContent = (current.basis === "target" && !target ? "No target length set yet (Insights ▸ Manuscript target), so this uses the current length. " : "")
      + (useTarget ? "Measured against your target of " + target.toLocaleString() + " words; you've written " + total.toLocaleString() + " (" + Math.round((total / basis) * 100) + "%)." : "Measured against the current " + total.toLocaleString() + " words.");
    // Chapters as blocks along the length, beats as markers above them.
    const scale = Math.max(basis, total, 1);
    let left = 0;
    chapters.forEach((chapter, i) => {
      timeline.append(el("span", { class: "structure-chapter" + (i % 2 ? " alt" : ""), title: chapter.title, style: "left:" + (left / scale * 100).toFixed(2) + "%;width:" + (chapter.words / scale * 100).toFixed(2) + "%" }));
      left += chapter.words;
    });
    if (total < scale) timeline.append(el("span", { class: "structure-unwritten", style: "left:" + (total / scale * 100).toFixed(2) + "%;width:" + ((scale - total) / scale * 100).toFixed(2) + "%" }));
    const beats = placeBeats(current.template, chapters, basis);
    beats.forEach((beat, i) => timeline.append(el("span", { class: "structure-marker", title: beat.name, style: "left:" + (beat.word / scale * 100).toFixed(2) + "%" }, String(i + 1))));
    beats.forEach((beat, i) => {
      const chapter = chapters[beat.chapter];
      let snippet = "", spot = null;
      if (chapter) {
        const offset = wordOffset(index.text.slice(chapter.start, chapter.end), beat.within);
        if (offset >= 0) {
          const at = chapter.start + offset;
          // Show the sentence this point falls in, from its start.
          const before = index.text.slice(Math.max(chapter.start, at - 160), at);
          const boundary = Math.max(before.search(/[.!?…]["”’)]*\s+[^.!?…]*$/), before.lastIndexOf("\n"));
          let start = boundary >= 0 ? at - before.length + boundary + (before[boundary] === "\n" ? 1 : (before.slice(boundary).match(/^[.!?…]["”’)]*\s+/) || [""])[0].length) : at;
          // Never start on the chapter heading itself.
          const headingEnd = index.text.indexOf("\n", chapter.start);
          if (spans.length && headingEnd >= 0 && headingEnd < chapter.end && start <= headingEnd) start = headingEnd + 1;
          const end = Math.min(chapter.end, start + 130);
          snippet = index.text.slice(start, end).replace(/\s+/g, " ").trim();
          if (end < chapter.end && snippet.length >= 120) snippet = snippet.replace(/\s+\S*$/, "").replace(/[\s.,;:!?…]+$/, "") + "…";
          spot = { start: at, end: Math.min(chapter.end, at + Math.max(1, (index.text.slice(at).match(/^\S+/) || [""])[0].length)) };
        }
      }
      const beatNote = el("textarea", { class: "structure-beat-note", rows: "1", maxlength: "600", placeholder: "What happens here in your story…", "aria-label": "Your note for " + beat.name });
      beatNote.value = current.notes[beat.key] || "";
      beatNote.addEventListener("input", () => {
        const latest = state();
        if (beatNote.value.trim()) latest.notes[beat.key] = beatNote.value; else delete latest.notes[beat.key];
        save(latest);
      });
      list.append(el("li", { class: "structure-beat" + (chapter ? "" : " unwritten"), "data-beat": beat.key }, [
        el("span", { class: "structure-number", text: String(i + 1) }),
        el("div", { class: "structure-body" }, [
          el("div", { class: "structure-head" }, [
            el("strong", { text: beat.name }),
            el("span", { class: "structure-where", text: Math.round(beat.at * 100) + "% · " + (chapter ? chapter.title : "not written yet") }),
          ]),
          el("p", { class: "structure-hint", text: beat.hint }),
          snippet ? el("button", { type: "button", class: "structure-snippet", title: "Go to this point", text: "“" + snippet + "”", onclick: () => { closeModal(modal.backdrop); setMobilePane("writing"); jumpToOffsets(spot.start, spot.end); } }) : null,
          beatNote,
        ]),
      ]));
    });
  }
  async function open() {
    await render();
    openModal(modal.backdrop);
  }
  document.addEventListener("mm:project-data", () => { if (modal.backdrop.classList.contains("open")) render(); });
  window.mmStructure = { open, render };
})();

// ------------------------------------------------------------------ share link
// A private, read-only link for beta readers. It always shows the latest
// saved text, never notes or comments, and can be turned off at any time.
(function shareLink() {
  const T = window.mmTools;
  if (!T) return;
  const { el, createModal, openModal } = T;
  const modal = createModal("share", "Share with beta readers", "A private, read-only link. Readers see the latest saved version in a clean book layout, with no account needed. They can't edit or see your notes, but they can select a passage and send you a comment: it arrives in Notes, marked as from a reader.");
  modal.modal.classList.add("share-modal");
  const body = el("div", { class: "share-body", id: "shareBody" });
  modal.body.append(body);
  const api = () => "/api/projects/" + encodeURIComponent(activeProjectId) + "/share";

  function render(share) {
    body.replaceChildren();
    if (!share) {
      body.append(
        el("p", { class: "tool-note", text: "No link yet. Anyone you give the link to will be able to read this manuscript until you turn it off." }),
        el("button", { type: "button", class: "share-button primary", id: "shareCreate", text: "Create a reading link", onclick: () => change("POST") }),
      );
      return;
    }
    const field = el("input", { class: "settings-field share-url", id: "shareUrl", type: "text", readonly: "readonly", value: share.url, "aria-label": "Reading link" });
    field.addEventListener("focus", () => field.select());
    const copy = el("button", { type: "button", class: "share-button primary", id: "shareCopy", text: "Copy link", onclick: async () => {
      try { await navigator.clipboard.writeText(share.url); copy.textContent = "Copied"; setTimeout(() => { copy.textContent = "Copy link"; }, 1600); }
      catch { field.focus(); field.select(); }
    } });
    body.append(
      el("div", { class: "share-row" }, [field, copy]),
      el("p", { class: "tool-note", text: "Shared since " + new Date(share.created_at).toLocaleDateString(undefined, { dateStyle: "medium" }) + ". Changes appear for readers as soon as they're saved." }),
      el("div", { class: "share-row" }, [
        el("a", { class: "share-button", href: share.url, target: "_blank", rel: "noopener", text: "Open reader view" }),
        el("button", { type: "button", class: "share-button danger", id: "shareRevoke", text: "Turn off link", onclick: () => {
          if (window.confirm("Turn off this link? Anyone who has it will no longer be able to read the manuscript. A new link can be made later.")) change("DELETE");
        } }),
      ]),
    );
  }

  async function change(method) {
    if (method === "POST") {
      const saved = await saveProject();
      if (!saved) { showToast("Save the manuscript before sharing it."); return; }
    }
    try {
      const response = await fetch(api(), { method });
      if (!response.ok) throw new Error("failed");
      const data = await response.json();
      render(data.share);
      showToast(data.share ? "Reading link created." : "Link turned off.");
      if (data.share) { const field = document.getElementById("shareUrl"); if (field) field.focus(); }
    } catch {
      showToast("The link could not be changed. Check your connection and try again.");
    }
  }

  async function open() {
    if (!activeProjectId) return;
    body.replaceChildren(el("p", { class: "tool-note", text: "Loading…" }));
    openModal(modal.backdrop);
    try {
      const response = await fetch(api());
      if (!response.ok) throw new Error("failed");
      render((await response.json()).share);
    } catch {
      body.replaceChildren(el("p", { class: "tool-note", text: "Sharing isn't available right now. Check your connection and try again." }));
    }
  }
  window.mmShare = { open };
})();

// ------------------------------------------------------------------ pitch kit
// Everything an agent submission asks for besides the manuscript: logline,
// query letter, synopsis, comparable titles and a short bio. Each has a live
// word count against the usual target, and the kit syncs with the notes.
(function pitchKit() {
  const T = window.mmTools;
  if (!T) return;
  const { el, createModal, openModal } = T;
  const FIELDS = [
    { key: "logline", label: "Logline", min: 15, max: 35, rows: 2, help: "One or two sentences: who the story is about, what they want, and what stands in the way.", placeholder: "When a lighthouse keeper finds a lantern that shows the drowned, she must…" },
    { key: "query", label: "Query letter", min: 250, max: 350, rows: 9, help: "A hook, a few paragraphs on the story's opening stakes, the book's details (title, genre, length, comparable titles), and a line about you.", placeholder: "Dear [Agent],\n\n…" },
    { key: "synopsis", label: "Synopsis", min: 500, max: 1000, rows: 9, help: "The whole story in present tense, ending included. Agents usually ask for one to two pages.", placeholder: "MARA ELLIS (34) keeps the last lighthouse on…" },
    { key: "comps", label: "Comparable titles", min: 0, max: 80, rows: 3, help: "Two or three books from the last few years whose readers would love yours.", placeholder: "THE LIGHTHOUSE WITCHES meets THE SNOW CHILD" },
    { key: "bio", label: "About you", min: 0, max: 100, rows: 3, help: "A few lines: anything relevant to the book, publications, where you live.", placeholder: "I live on the Cornish coast, where…" },
  ];
  const WORD_RE = /[A-Za-z0-9](?:[A-Za-z0-9'’-]*[A-Za-z0-9])?/g;
  const count = (text) => (String(text || "").match(WORD_RE) || []).length;
  const modal = createModal("pitch", "Pitch kit", "The pieces an agent submission asks for, kept with this project. Word counts show where each sits against the usual length.");
  modal.modal.classList.add("pitch-modal");
  const facts = el("p", { class: "tool-note pitch-facts", id: "pitchFacts" });
  const copyAll = el("button", { type: "button", class: "share-button", id: "pitchCopyAll", text: "Copy whole kit" });
  modal.body.append(el("div", { class: "pitch-top" }, [facts, copyAll]));
  const areas = {};
  for (const field of FIELDS) {
    const area = el("textarea", { class: "pitch-text", id: "pitch-" + field.key, rows: String(field.rows), maxlength: field.key === "synopsis" ? "20000" : field.key === "query" ? "8000" : "3000", placeholder: field.placeholder, "aria-label": field.label });
    const meter = el("span", { class: "pitch-count", id: "pitchCount-" + field.key, "aria-live": "polite" });
    const copy = el("button", { type: "button", class: "issue-action", text: "Copy", onclick: async () => {
      try { await navigator.clipboard.writeText(area.value); showToast(field.label + " copied."); } catch { area.focus(); area.select(); }
    } });
    const update = () => {
      const n = count(area.value);
      let state = "";
      if (n && n > field.max) state = "over";
      else if (n && field.min && n < field.min) state = "under";
      else if (n) state = "ok";
      meter.className = "pitch-count" + (state ? " " + state : "");
      meter.textContent = n.toLocaleString() + " " + (n === 1 ? "word" : "words") + " · aim for " + (field.min ? field.min + "–" + field.max : "up to " + field.max);
    };
    area.addEventListener("input", () => {
      update();
      const pitch = window.mmProjectData.get("pitch");
      pitch[field.key] = area.value;
      window.mmProjectData.set("pitch", pitch);
    });
    areas[field.key] = { area, update };
    modal.body.append(el("section", { class: "pitch-field" }, [
      el("div", { class: "pitch-head" }, [el("label", { class: "pitch-label", for: "pitch-" + field.key, text: field.label }), meter, copy]),
      el("p", { class: "tool-note pitch-help", text: field.help }),
      area,
    ]));
  }
  copyAll.addEventListener("click", async () => {
    const text = [titleInput.value.trim() || "Untitled manuscript", facts.textContent, ""].concat(FIELDS.filter((field) => areas[field.key].area.value.trim()).map((field) => field.label.toUpperCase() + "\n\n" + areas[field.key].area.value.trim() + "\n")).join("\n");
    try { await navigator.clipboard.writeText(text); showToast("Pitch kit copied."); } catch { window.prompt("Copy the pitch kit:", text); }
  });
  function roundedWords(words) {
    if (words < 1000) return Math.max(100, Math.round(words / 100) * 100);
    if (words < 10000) return Math.round(words / 500) * 500;
    return Math.round(words / 1000) * 1000;
  }
  function render() {
    const pitch = window.mmProjectData.get("pitch");
    for (const field of FIELDS) {
      if (document.activeElement !== areas[field.key].area) areas[field.key].area.value = pitch[field.key] || "";
      areas[field.key].update();
    }
    const words = T.currentWords();
    facts.textContent = (titleInput.value.trim() || "Untitled manuscript") + " · complete at about " + roundedWords(words).toLocaleString() + " words (rounded the way agents expect).";
  }
  document.addEventListener("mm:project-data", () => { if (modal.backdrop.classList.contains("open")) render(); });
  function open() {
    render();
    openModal(modal.backdrop);
  }
  window.mmPitch = { open };
})();

// ------------------------------------------------------------------ name notes
// Rest the pointer on a character's name or a story-bible term in the
// manuscript to see your notes on it, without leaving the page.
(function nameNotes() {
  const T = window.mmTools;
  const editor = document.getElementById("richEditor");
  if (!T || !editor || !window.mmProjectData) return;
  const card = T.el("div", { class: "name-note", id: "nameNote", role: "tooltip", hidden: true });
  document.body.append(card);
  let timer = 0;
  let shownFor = "";

  // Every name or term the writer has notes on, keyed in lower case.
  function lookup() {
    const map = new Map();
    const cast = window.mmProjectData.get("cast");
    for (const [name, note] of Object.entries((cast && cast.notes) || {})) {
      if (String(note).trim()) map.set(name.toLowerCase(), { name, kind: "Character", note });
    }
    for (const item of window.mmProjectData.get("bible", []) || []) {
      if (!item || !item.name || !String(item.notes || "").trim()) continue;
      const entry = { name: item.name, kind: (item.kind || "other").replace(/^./, (c) => c.toUpperCase()), note: item.notes, aliases: item.aliases };
      for (const label of [item.name, ...String(item.aliases || "").split(/[,;]/)]) if (label.trim()) map.set(label.trim().toLowerCase(), entry);
    }
    return map;
  }
  function wordAt(x, y) {
    let node, offset;
    if (document.caretPositionFromPoint) { const pos = document.caretPositionFromPoint(x, y); if (!pos) return null; node = pos.offsetNode; offset = pos.offset; }
    else if (document.caretRangeFromPoint) { const range = document.caretRangeFromPoint(x, y); if (!range) return null; node = range.startContainer; offset = range.startOffset; }
    if (!node || node.nodeType !== Node.TEXT_NODE || !editor.contains(node)) return null;
    const text = node.nodeValue;
    let start = offset, end = offset;
    while (start > 0 && /[A-Za-z0-9'’-]/.test(text[start - 1])) start -= 1;
    while (end < text.length && /[A-Za-z0-9'’-]/.test(text[end])) end += 1;
    if (end <= start) return null;
    // Also try the two-word phrase around it, for names like "Salt Marsh".
    const before = text.slice(0, start).match(/([A-Za-z0-9'’-]+)\s+$/);
    const after = text.slice(end).match(/^\s+([A-Za-z0-9'’-]+)/);
    const word = text.slice(start, end).replace(/['’]s$/, "");
    const range = document.createRange();
    range.setStart(node, start);
    range.setEnd(node, end);
    return { word, pairs: [before ? before[1] + " " + word : "", after ? word + " " + after[1] : ""].filter(Boolean), rect: range.getBoundingClientRect() };
  }
  function hide() { card.hidden = true; shownFor = ""; }
  function show(entry, rect) {
    card.replaceChildren(
      T.el("div", { class: "name-note-head" }, [T.el("strong", { text: entry.name }), T.el("span", { text: entry.kind })]),
      T.el("p", { text: String(entry.note).length > 360 ? String(entry.note).slice(0, 357) + "…" : String(entry.note) }),
    );
    card.hidden = false;
    const width = Math.min(300, innerWidth - 16);
    card.style.width = width + "px";
    card.style.left = Math.round(Math.max(8, Math.min(innerWidth - width - 8, rect.left)) + scrollX) + "px";
    const below = rect.bottom + 8;
    card.style.top = Math.round((below + card.offsetHeight < innerHeight ? below : rect.top - card.offsetHeight - 8) + scrollY) + "px";
  }
  editor.addEventListener("mousemove", (event) => {
    clearTimeout(timer);
    const { clientX, clientY } = event;
    timer = setTimeout(() => {
      const found = wordAt(clientX, clientY);
      if (!found) { hide(); return; }
      const map = lookup();
      const entry = [...found.pairs, found.word].map((value) => map.get(value.toLowerCase())).find(Boolean);
      if (!entry) { hide(); return; }
      if (shownFor === entry.name && !card.hidden) return;
      shownFor = entry.name;
      show(entry, found.rect);
    }, 450);
  });
  editor.addEventListener("mouseleave", () => { clearTimeout(timer); hide(); });
  editor.addEventListener("keydown", hide);
  addEventListener("scroll", hide, { passive: true });
  window.mmNameNotes = { lookup };
})();

// ------------------------------------------------------------------ dictation
// Speak instead of typing, where the browser offers speech recognition
// (Chrome, Edge, Safari). Spoken punctuation works: "comma", "full stop",
// "question mark", "new paragraph", "open quote" and "close quote".
(function dictation() {
  const T = window.mmTools;
  const editor = document.getElementById("richEditor");
  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!T || !editor || !Recognition) return;
  const { el } = T;
  const button = el("button", { class: "utility-button", type: "button", id: "dictateToolButton", title: "Dictate: speak and your words are typed at the cursor", "aria-pressed": "false", text: "Dictate" });
  T.utilityGroups.write.appendChild(button);
  const pill = el("div", { class: "dictation-pill", id: "dictationPill", role: "status", "aria-live": "polite", hidden: true });
  document.body.append(pill);
  let recognition = null;
  let listening = false;

  const SPOKEN = [
    [/\s*\b(?:new|next) paragraph\b\s*/gi, "\n\n"],
    [/\s*\bnew line\b\s*/gi, "\n\n"],
    [/\s*\b(?:full stop|period)\b/gi, "."],
    [/\s*\bcomma\b/gi, ","],
    [/\s*\bquestion mark\b/gi, "?"],
    [/\s*\bexclamation (?:mark|point)\b/gi, "!"],
    [/\s*\bsemicolon\b/gi, ";"],
    [/\s*\bcolon\b/gi, ":"],
    [/\s*\bellipsis\b/gi, "…"],
    [/\bopen quote\s*/gi, "“"],
    [/\s*\b(?:close|end) quote\b/gi, "”"],
    [/\s*\bdash\b\s*/gi, "—"],
  ];
  // Turn what was heard into prose: spoken punctuation becomes marks, and
  // sentences start with a capital. `before` is the text just before the caret.
  function shape(heard, before = "") {
    let text = " " + String(heard || "").trim();
    for (const [re, mark] of SPOKEN) text = text.replace(re, mark);
    text = text.replace(/ +([,.;:?!…”])/g, "$1").replace(/“ +/g, "“").replace(/([.?!…])(?=[A-Za-z“])/g, "$1 ").replace(/,(?=[A-Za-z“])/g, ", ");
    const startsSentence = !before.trim() || /[.?!…]["”’]?\s*$/.test(before) || /\n\s*$/.test(before);
    text = text.replace(/^\s+/, (/[\s“(—-]$/.test(before) || !before) ? "" : " ");
    if (startsSentence) text = text.replace(/^(\s*“?)([a-z])/, (m, lead, ch) => lead + ch.toUpperCase());
    text = text.replace(/([.?!…]["”]?\s+|\n\n“?)([a-z])/g, (m, lead, ch) => lead + ch.toUpperCase()).replace(/\bi\b/g, "I");
    return text;
  }
  function caretInEditor() {
    const selection = window.getSelection();
    if (selection.rangeCount && editor.contains(selection.getRangeAt(0).startContainer)) return selection;
    // Otherwise continue at the end of the chapter being written.
    const section = editor.querySelector(".mm-section-active") || editor;
    const last = section.lastElementChild || section;
    const range = document.createRange();
    range.selectNodeContents(last);
    range.collapse(false);
    selection.removeAllRanges();
    selection.addRange(range);
    editor.focus();
    return selection;
  }
  function textBeforeCaret(selection) {
    const range = selection.getRangeAt(0).cloneRange();
    const block = (range.startContainer.nodeType === 1 ? range.startContainer : range.startContainer.parentElement).closest("p,h1,h2,h3,h4,h5,h6,li,blockquote") || editor;
    range.setStart(block, 0);
    return range.toString();
  }
  function insert(heard) {
    const selection = caretInEditor();
    const text = shape(heard, textBeforeCaret(selection));
    text.split("\n\n").forEach((part, i) => {
      if (i > 0) document.execCommand("insertParagraph");
      if (part) document.execCommand("insertText", false, i > 0 ? part.replace(/^\s+/, "") : part);
    });
  }
  function start() {
    recognition = new Recognition();
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.lang = navigator.language || "en-GB";
    recognition.onresult = (event) => {
      let interim = "";
      for (let i = event.resultIndex; i < event.results.length; i += 1) {
        const result = event.results[i];
        if (result.isFinal) insert(result[0].transcript);
        else interim += result[0].transcript;
      }
      pill.textContent = interim ? "Listening… " + interim : "Listening… say “full stop”, “comma”, “new paragraph”";
    };
    recognition.onerror = (event) => {
      if (event.error === "not-allowed" || event.error === "service-not-allowed") { showToast("Microphone access is blocked for this site. Allow it in the browser to dictate."); stop(); }
      else if (event.error === "audio-capture") { showToast("No microphone found."); stop(); }
    };
    // Browsers end a session after a pause; carry on until the writer stops.
    recognition.onend = () => { if (listening) { try { recognition.start(); } catch { stop(); } } };
    listening = true;
    caretInEditor();
    try { recognition.start(); } catch { listening = false; showToast("Dictation couldn't start. Try again."); return; }
    button.setAttribute("aria-pressed", "true");
    button.classList.add("active");
    button.textContent = "Stop dictating";
    pill.textContent = "Listening… say “full stop”, “comma”, “new paragraph”";
    pill.hidden = false;
  }
  function stop() {
    listening = false;
    if (recognition) { try { recognition.stop(); } catch {} }
    recognition = null;
    button.setAttribute("aria-pressed", "false");
    button.classList.remove("active");
    button.textContent = "Dictate";
    pill.hidden = true;
  }
  button.addEventListener("mousedown", (event) => event.preventDefault()); // keep the caret where it is
  button.addEventListener("click", () => (listening ? stop() : start()));
  document.addEventListener("mm:project-loaded", stop);
  window.mmDictation = { start, stop, shape, listening: () => listening };
})();
