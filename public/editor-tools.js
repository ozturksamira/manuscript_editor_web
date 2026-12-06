// Magnolia Margin editor tools: Find & Replace, tense and point-of-view
// rewriting, manuscript insights, snapshot history, focus mode, night theme,
// daily word goals and keyboard shortcuts.
//
// Loaded after the editor's inline script, so it can use the editor's
// globals (editor, buildTextIndex, rangeForOffsets, setActiveSection, …).
(function () {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const isMac = /Mac|iPhone|iPad/.test(navigator.platform || "");
  const mod = isMac ? "⌘" : "Ctrl";
  const tools = () => window.writingTools || null;

  function el(tag, attrs, children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(attrs || {})) {
      if (key === "class") node.className = value;
      else if (key === "text") node.textContent = value;
      else if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
      else if (value === true) node.setAttribute(key, "");
      else if (value !== false && value != null) node.setAttribute(key, value);
    }
    for (const child of [].concat(children || [])) {
      if (child != null) node.append(child);
    }
    return node;
  }

  function sections() {
    return Array.from(editor.querySelectorAll(":scope > .mm-section"));
  }
  function activeSectionIndex() {
    return sections().findIndex((section) => section.classList.contains("mm-section-active"));
  }
  function ensureSectionFor(node) {
    const element = node && (node.nodeType === 1 ? node : node.parentElement);
    const section = element && element.closest(".mm-section");
    if (section && !section.classList.contains("mm-section-active")) setActiveSection(sections().indexOf(section), false);
  }
  function notifyEdited() {
    editor.dispatchEvent(new Event("input", { bubbles: true }));
  }
  function setManuscriptHtml(html) {
    editor.innerHTML = html;
    normalizeSections(true);
    refreshOutline();
    notifyEdited();
  }

  // ------------------------------------------------------------ undo toast
  const undoToast = el("div", { class: "undo-toast", id: "undoToast", role: "status" });
  document.body.appendChild(undoToast);
  let undoTimer = null;
  function showUndoToast(message, undo) {
    undoToast.replaceChildren(el("span", { text: message }));
    if (undo) {
      undoToast.append(el("button", {
        type: "button",
        class: "undo-button",
        text: "Undo",
        onclick: () => { hideUndoToast(); undo(); },
      }));
    }
    undoToast.classList.add("show");
    clearTimeout(undoTimer);
    undoTimer = setTimeout(hideUndoToast, 9000);
  }
  function hideUndoToast() { undoToast.classList.remove("show"); }

  // Bulk changes keep a before-image so they can be undone in one step and
  // are also recorded in the project's snapshot history.
  function runBulkChange(label, change) {
    const before = serializeEditorContent();
    const count = change();
    if (!count) return 0;
    addSnapshot("Before " + label.toLowerCase(), before);
    notifyEdited();
    showUndoToast(label + " — " + count + " change" + (count === 1 ? "" : "s") + ".", () => {
      const wasFresh = typeof analysisStale !== "undefined" && !analysisStale;
      setManuscriptHtml(before);
      // Keep the issue list in step with the restored text when it was
      // up to date before the undo (e.g. after Replace all refreshed it).
      if (wasFresh && typeof window.refreshAnalysisQuietly === "function") window.refreshAnalysisQuietly();
      showToast(label + " undone.");
    });
    return count;
  }

  // ------------------------------------------------------- modal helpers
  function createModal(id, title, subtitle) {
    const body = el("div", { class: "tool-modal-body" });
    const close = el("button", { type: "button", class: "tool-modal-close", "aria-label": "Close", text: "×" });
    const modal = el("section", { class: "tool-modal", role: "dialog", "aria-modal": "true", "aria-labelledby": id + "Title" }, [
      el("div", { class: "tool-modal-head" }, [
        el("div", {}, [el("h2", { id: id + "Title", text: title }), subtitle ? el("p", { text: subtitle }) : null]),
        close,
      ]),
      body,
    ]);
    const backdrop = el("div", { class: "modal-backdrop tool-backdrop", id: id + "Backdrop" }, [modal]);
    backdrop.addEventListener("click", (event) => { if (event.target === backdrop) closeModal(backdrop); });
    close.addEventListener("click", () => closeModal(backdrop));
    document.body.appendChild(backdrop);
    return { backdrop, body, modal };
  }
  function openModal(backdrop) {
    backdrop.classList.add("open");
    const focusable = backdrop.querySelector("input,select,button:not(.tool-modal-close)");
    // Don't take focus back if the writer has already moved into the dialog.
    if (focusable) setTimeout(() => { if (!backdrop.contains(document.activeElement)) focusable.focus(); }, 30);
  }
  function closeModal(backdrop) { backdrop.classList.remove("open"); }
  function openModals() { return Array.from(document.querySelectorAll(".modal-backdrop.open")); }

  // ------------------------------------------------------- toolbar wiring
  const toolbar = document.querySelector(".editor-toolbar");
  const statusEl = $("analysisStatus");
  const undoButton = el("button", { class: "tool", type: "button", title: "Undo (" + mod + "+Z)", "aria-label": "Undo", text: "↶", onclick: () => { editor.focus(); document.execCommand("undo"); } });
  const redoButton = el("button", { class: "tool", type: "button", title: "Redo (" + mod + "+Shift+Z)", "aria-label": "Redo", text: "↷", onclick: () => { editor.focus(); document.execCommand("redo"); } });
  toolbar.insertBefore(undoButton, toolbar.querySelector(".tool"));
  toolbar.insertBefore(redoButton, toolbar.querySelectorAll(".tool")[1]);
  toolbar.insertBefore(el("span", { class: "tool-divider", "aria-hidden": "true" }), statusEl);

  const utility = el("div", { class: "utility-actions", role: "toolbar", "aria-label": "Writing tools" });
  const utilityButtons = {
    find: el("button", { class: "utility-button", type: "button", id: "findToolButton", title: "Find & replace (" + mod + "+F)", text: "Find" }),
    rewrite: el("button", { class: "utility-button", type: "button", id: "rewriteToolButton", title: "Change tense or point of view", text: "Rewrite" }),
    insights: el("button", { class: "utility-button", type: "button", id: "insightsToolButton", title: "Manuscript insights", text: "Insights" }),
    history: el("button", { class: "utility-button", type: "button", id: "historyToolButton", title: "Snapshots and version history", text: "History" }),
    focus: el("button", { class: "utility-button", type: "button", id: "focusToolButton", title: "Focus mode (" + mod + "+.)", text: "Focus" }),
    theme: el("button", { class: "utility-button icon-only", type: "button", id: "themeToolButton", title: "Toggle night theme", "aria-label": "Toggle night theme", text: "☾" }),
    help: el("button", { class: "utility-button icon-only", type: "button", id: "shortcutsToolButton", title: "Keyboard shortcuts (?)", "aria-label": "Keyboard shortcuts", text: "?" }),
  };
  // Writing tools in labelled groups: Edit (find, rewrite, history), Review
  // (insights and view, with notes beside them) and Write (sprint, focus).
  // The palette, theme and shortcuts icons live in the top bar by the account.
  const toolGroup = (key, label, buttons, extra = "") => el("div", { class: "tool-group " + extra, role: "group", "aria-label": label, "data-group": key }, [el("span", { class: "tool-group-label", "aria-hidden": "true", text: label }), ...buttons]);
  const utilityGroups = {
    edit: toolGroup("edit", "Edit", [utilityButtons.find, utilityButtons.rewrite, utilityButtons.history]),
    review: toolGroup("review", "Review", [utilityButtons.insights]),
    write: toolGroup("write", "Write", [utilityButtons.focus]),
  };
  Object.values(utilityGroups).forEach((group) => utility.appendChild(group));
  document.querySelector(".editor-top-actions").appendChild(utility);
  const topbarTools = el("div", { class: "topbar-tools", role: "toolbar", "aria-label": "Appearance and help" }, [utilityButtons.theme, utilityButtons.help]);
  const account = document.querySelector(".topbar .account");
  if (account) account.insertBefore(topbarTools, account.firstChild);

  // ---------------------------------------------------------- find bar
  const findInput = el("input", { id: "findInput", class: "find-input", type: "search", placeholder: "Find in manuscript", "aria-label": "Find", autocomplete: "off" });
  const replaceInput = el("input", { id: "replaceInput", class: "find-input", type: "text", placeholder: "Replace with", "aria-label": "Replace with", autocomplete: "off" });
  const findCount = el("span", { class: "find-count", id: "findCount", "aria-live": "polite", text: "" });
  const caseBox = el("input", { type: "checkbox", id: "findMatchCase" });
  const wordBox = el("input", { type: "checkbox", id: "findWholeWord" });
  const findBar = el("div", { class: "find-bar", id: "findBar", hidden: true, role: "search" }, [
    el("div", { class: "find-row" }, [
      findInput,
      findCount,
      el("button", { type: "button", class: "find-button", id: "findPrev", title: "Previous (Shift+Enter)", "aria-label": "Previous match", text: "↑", onclick: () => stepMatch(-1) }),
      el("button", { type: "button", class: "find-button", id: "findNext", title: "Next (Enter)", "aria-label": "Next match", text: "↓", onclick: () => stepMatch(1) }),
      el("label", { class: "find-option", title: "Match case" }, [caseBox, "Aa"]),
      el("label", { class: "find-option", title: "Whole words only" }, [wordBox, "Whole word"]),
      el("button", { type: "button", class: "find-button find-close", id: "findClose", title: "Close (Esc)", "aria-label": "Close find", text: "×", onclick: () => closeFindBar() }),
    ]),
    el("div", { class: "find-row" }, [
      replaceInput,
      el("button", { type: "button", class: "find-button wide", id: "replaceOne", text: "Replace", onclick: () => replaceCurrent() }),
      el("button", { type: "button", class: "find-button wide", id: "replaceAll", text: "Replace all", onclick: () => replaceAll() }),
    ]),
  ]);
  document.querySelector(".manuscript-panel").insertBefore(findBar, document.querySelector(".paper-wrap"));

  let findMatches = [];
  let findCursor = -1;
  function escapeRegExp(value) { return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); }
  function findPattern() {
    const query = findInput.value;
    if (!query) return null;
    // Straight and curly quotes find each other: writers type ' while the
    // manuscript has ’.
    let source = escapeRegExp(query).replace(/['‘’]/g, "['‘’]").replace(/["“”]/g, '["“”]');
    if (wordBox.checked) source = "(?<![A-Za-z0-9'’])" + source + "(?![A-Za-z0-9'’])";
    return new RegExp(source, caseBox.checked ? "g" : "gi");
  }
  function computeMatches() {
    const pattern = findPattern();
    const index = buildTextIndex();
    findMatches = [];
    if (pattern) {
      for (const match of index.text.matchAll(pattern)) {
        if (!match[0]) continue;
        findMatches.push({ start: match.index, end: match.index + match[0].length });
        if (findMatches.length >= 5000) break;
      }
    }
    return index;
  }
  function paintAllMatches(index) {
    if (!(window.CSS && CSS.highlights && typeof Highlight === "function")) return;
    CSS.highlights.delete("mm-find");
    if (findBar.hidden || !findMatches.length) return;
    const ranges = [];
    for (const match of findMatches.slice(0, 2000)) {
      const range = rangeForOffsets(index, match.start, match.end);
      if (range) ranges.push(range);
    }
    CSS.highlights.set("mm-find", new Highlight(...ranges));
  }
  function updateFindCount() {
    if (!findInput.value) findCount.textContent = "";
    else if (!findMatches.length) findCount.textContent = "No matches";
    else findCount.textContent = (findCursor >= 0 ? findCursor + 1 : 0) + " of " + findMatches.length;
  }
  function refreshFind(keepPosition) {
    const previous = findMatches[findCursor];
    const index = computeMatches();
    if (!findMatches.length) findCursor = -1;
    else if (keepPosition && previous) {
      const next = findMatches.findIndex((match) => match.start >= previous.start);
      findCursor = next >= 0 ? next : 0;
    } else findCursor = -1;
    paintAllMatches(index);
    updateFindCount();
  }
  function focusMatch(position) {
    const match = findMatches[position];
    if (!match) return;
    findCursor = position;
    setMobilePane("writing");
    const range = rangeForOffsets(buildTextIndex(), match.start, match.end);
    if (!range) return;
    ensureSectionFor(range.startContainer);
    requestAnimationFrame(() => {
      const fresh = rangeForOffsets(buildTextIndex(), match.start, match.end);
      if (!fresh) return;
      setIssueHighlight(fresh);
      requestAnimationFrame(() => scrollRangeIntoEditor(fresh));
    });
    updateFindCount();
  }
  function stepMatch(delta) {
    if (!findMatches.length) refreshFind(false);
    if (!findMatches.length) { updateFindCount(); return; }
    let next;
    if (findCursor < 0) {
      // Start from the visible section so Find feels local to where you are.
      const active = sections()[activeSectionIndex()];
      const firstNode = active && buildTextIndex(active).nodes[0];
      const index = buildTextIndex();
      const sectionStart = firstNode ? (index.nodes.find((item) => item.node === firstNode.node) || { start: 0 }).start : 0;
      next = findMatches.findIndex((match) => match.start >= sectionStart);
      if (next < 0) next = 0;
      if (delta < 0) next = (next - 1 + findMatches.length) % findMatches.length;
    } else {
      next = (findCursor + delta + findMatches.length) % findMatches.length;
    }
    focusMatch(next);
  }
  function openFindBar(query, options) {
    options = options || {};
    findBar.hidden = false;
    document.body.classList.add("find-open");
    if (typeof query === "string" && query) findInput.value = query;
    if (typeof options.wholeWord === "boolean") wordBox.checked = options.wholeWord;
    if (typeof options.matchCase === "boolean") caseBox.checked = options.matchCase;
    if (typeof options.replaceWith === "string") replaceInput.value = options.replaceWith;
    if (typeof closeWordSearch === "function") document.getElementById("wordSearchPopover").classList.remove("open");
    refreshFind(false);
    const target = options.replace ? replaceInput : findInput;
    target.focus();
    target.select();
    if (findInput.value && findMatches.length) stepMatch(1);
  }
  let replacedSinceOpen = false;
  function refreshIssuesAfterReplace() {
    replacedSinceOpen = false;
    if (typeof window.refreshAnalysisQuietly === "function") window.refreshAnalysisQuietly();
  }
  function closeFindBar() {
    if (replacedSinceOpen) refreshIssuesAfterReplace();
    findBar.hidden = true;
    document.body.classList.remove("find-open");
    findMatches = [];
    findCursor = -1;
    if (window.CSS && CSS.highlights) CSS.highlights.delete("mm-find");
    clearIssueHighlight();
  }
  function replaceCurrent() {
    if (!findInput.value) return;
    if (findCursor < 0 || !findMatches[findCursor]) { stepMatch(1); return; }
    const match = findMatches[findCursor];
    const range = rangeForOffsets(buildTextIndex(), match.start, match.end);
    if (!range) return;
    ensureSectionFor(range.startContainer);
    clearIssueHighlight();
    editor.focus({ preventScroll: true });
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    if (!document.execCommand("insertText", false, replaceInput.value)) {
      range.deleteContents();
      range.insertNode(document.createTextNode(replaceInput.value));
      notifyEdited();
    }
    replacedSinceOpen = true;
    const resumeAt = match.start + replaceInput.value.length;
    computeMatches();
    findCursor = findMatches.findIndex((item) => item.start >= resumeAt);
    paintAllMatches(buildTextIndex());
    replaceInput.focus();
    if (findCursor >= 0) focusMatch(findCursor);
    else { findCursor = -1; updateFindCount(); }
  }
  function replaceAll() {
    if (!findInput.value) return;
    refreshFind(false);
    if (!findMatches.length) { showToast("No matches to replace."); return; }
    const replacement = replaceInput.value;
    const matches = findMatches.slice();
    const changed = runBulkChange("Replace all", () => {
      clearIssueHighlight();
      let count = 0;
      for (const match of matches.slice().reverse()) {
        const index = buildTextIndex();
        const range = rangeForOffsets(index, match.start, match.end);
        if (!range) continue;
        if (range.startContainer === range.endContainer && range.startContainer.nodeType === 3) {
          range.startContainer.replaceData(range.startOffset, range.endOffset - range.startOffset, replacement);
        } else {
          range.deleteContents();
          range.insertNode(document.createTextNode(replacement));
        }
        count += 1;
      }
      editor.normalize();
      return count;
    });
    refreshFind(false);
    if (changed) { showToast("Replaced " + changed + " match" + (changed === 1 ? "" : "es") + "."); refreshIssuesAfterReplace(); }
  }
  findInput.addEventListener("input", () => { refreshFind(false); if (findMatches.length) stepMatch(1); });
  caseBox.addEventListener("change", () => refreshFind(false));
  wordBox.addEventListener("change", () => refreshFind(false));
  findInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter") { event.preventDefault(); stepMatch(event.shiftKey ? -1 : 1); }
  });
  replaceInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter") { event.preventDefault(); if (event.ctrlKey || event.metaKey) replaceAll(); else replaceCurrent(); }
  });
  let findRefreshTimer = null;
  editor.addEventListener("input", () => {
    if (findBar.hidden) return;
    clearTimeout(findRefreshTimer);
    findRefreshTimer = setTimeout(() => refreshFind(true), 250);
  });
  utilityButtons.find.addEventListener("click", () => (findBar.hidden ? openFindBar(currentSelectionText()) : closeFindBar()));
  function currentSelectionText() {
    const selection = window.getSelection();
    if (!selection || !selection.rangeCount || selection.isCollapsed) return "";
    if (!editor.contains(selection.anchorNode)) return "";
    const text = selection.toString();
    return text.length <= 80 && !/\n/.test(text) ? text : "";
  }
  window.openFindBar = openFindBar;
  window.closeFindBar = closeFindBar;

  // ----------------------------------------------- tense / POV rewriting
  const rewrite = createModal("rewrite", "Rewrite tense or point of view", "Preview every change before it touches your manuscript. Dialogue inside quotation marks is left as written.");
  const modeSelect = el("select", { id: "rewriteMode", class: "tool-select" }, [
    el("option", { value: "past-to-present", text: "Past → present tense" }),
    el("option", { value: "present-to-past", text: "Present → past tense" }),
    el("option", { value: "first-to-third", text: "First person → third person" }),
    el("option", { value: "third-to-first", text: "Third person → first person" }),
  ]);
  const pronounSelect = el("select", { id: "rewritePronoun", class: "tool-select" }, [
    el("option", { value: "she", text: "she / her" }),
    el("option", { value: "he", text: "he / him" }),
    el("option", { value: "they", text: "they / them" }),
  ]);
  const scopeSelect = el("select", { id: "rewriteScope", class: "tool-select" }, [
    el("option", { value: "chapter", text: "Current chapter" }),
    el("option", { value: "manuscript", text: "Whole manuscript" }),
    el("option", { value: "selection", text: "Selected text" }),
  ]);
  const pronounField = el("label", { class: "tool-field", id: "rewritePronounField" }, [el("span", { text: "Character pronoun" }), pronounSelect]);
  const rewriteSummary = el("div", { class: "rewrite-summary", id: "rewriteSummary", "aria-live": "polite" });
  const rewriteList = el("div", { class: "rewrite-list", id: "rewriteList" });
  const previewButton = el("button", { type: "button", class: "primary", id: "rewritePreview", text: "Preview changes" });
  const applyButton = el("button", { type: "button", class: "primary", id: "rewriteApply", text: "Apply selected", disabled: true });
  const toggleAll = el("button", { type: "button", class: "ghost small", id: "rewriteToggleAll", text: "Select none", hidden: true });
  rewrite.body.append(
    el("div", { class: "tool-grid" }, [
      el("label", { class: "tool-field" }, [el("span", { text: "Change" }), modeSelect]),
      pronounField,
      el("label", { class: "tool-field" }, [el("span", { text: "Apply to" }), scopeSelect]),
    ]),
    el("p", { class: "tool-note", text: "These conversions are careful heuristics, not grammar magic. Review each paragraph: untick anything that reads wrong, then apply. Everything can be undone." }),
    el("div", { class: "tool-actions" }, [toggleAll, previewButton, applyButton]),
    rewriteSummary,
    rewriteList,
  );
  let rewritePlan = [];
  let savedSelection = null;
  function syncPronounField() {
    const pov = modeSelect.value.includes("person") || modeSelect.value.includes("first") || modeSelect.value.includes("third");
    pronounField.hidden = !pov;
    const thirdToFirst = modeSelect.value === "third-to-first";
    pronounSelect.querySelector('option[value="they"]').disabled = thirdToFirst;
    if (thirdToFirst && pronounSelect.value === "they") pronounSelect.value = "she";
    resetRewritePreview();
  }
  function resetRewritePreview() {
    rewritePlan = [];
    rewriteList.replaceChildren();
    rewriteSummary.textContent = "";
    applyButton.disabled = true;
    toggleAll.hidden = true;
  }
  modeSelect.addEventListener("change", syncPronounField);
  pronounSelect.addEventListener("change", resetRewritePreview);
  scopeSelect.addEventListener("change", resetRewritePreview);

  function leafBlocks(root) {
    const all = Array.from(root.querySelectorAll("p,h1,h2,h3,h4,h5,h6,blockquote,li"));
    return all.filter((block) => !block.querySelector("p,h1,h2,h3,h4,h5,h6,blockquote,li"));
  }
  function buildRewritePlan() {
    const writing = tools();
    if (!writing) { showToast("Writing tools are still loading. Try again in a moment."); return []; }
    const mode = modeSelect.value;
    const convert = mode.includes("tense") || mode === "past-to-present" || mode === "present-to-past"
      ? (text) => writing.convertTense(text, mode)
      : (text) => writing.convertPov(text, mode, pronounSelect.value);
    let root = editor;
    let limits = null;
    if (scopeSelect.value === "chapter") {
      const list = sections();
      root = list[activeSectionIndex()] || editor;
    } else if (scopeSelect.value === "selection") {
      if (!savedSelection) { showToast("Select some text in the manuscript first."); return []; }
      limits = savedSelection;
    }
    const global = buildTextIndex();
    const globalStart = new Map(global.nodes.map((item) => [item.node, item.start]));
    const plan = [];
    for (const block of leafBlocks(root)) {
      const local = buildTextIndex(block);
      if (!local.text.trim()) continue;
      let edits = convert(local.text);
      if (!edits.length) continue;
      // Map each edit to a single text node; skip edits spanning formatting.
      const mapped = [];
      for (const edit of edits) {
        const item = local.nodes.find((node) => edit.start >= node.start && edit.end <= node.end);
        if (!item) continue;
        const absolute = globalStart.get(item.node) + (edit.start - item.start);
        if (limits && (absolute < limits.start || absolute + (edit.end - edit.start) > limits.end)) continue;
        mapped.push({ ...edit, node: item.node, offset: edit.start - item.start });
      }
      if (!mapped.length) continue;
      edits = mapped;
      plan.push({ block, text: local.text, edits, include: true });
    }
    return plan;
  }
  function highlightEdits(text, edits, side) {
    const fragment = document.createDocumentFragment();
    let cursor = 0;
    for (const edit of edits) {
      fragment.append(text.slice(cursor, edit.start));
      fragment.append(el("mark", { class: side === "after" ? "diff-add" : "diff-del", text: side === "after" ? edit.to : edit.from }));
      cursor = edit.end;
    }
    fragment.append(text.slice(cursor));
    return fragment;
  }
  function renderRewritePlan() {
    rewriteList.replaceChildren();
    const changes = rewritePlan.reduce((sum, item) => sum + item.edits.length, 0);
    if (!rewritePlan.length) {
      rewriteSummary.textContent = "No changes found in this part of the manuscript.";
      applyButton.disabled = true;
      toggleAll.hidden = true;
      return;
    }
    rewriteSummary.textContent = changes + " change" + (changes === 1 ? "" : "s") + " in " + rewritePlan.length + " paragraph" + (rewritePlan.length === 1 ? "" : "s") + ".";
    rewritePlan.forEach((item, index) => {
      const checkbox = el("input", { type: "checkbox", checked: item.include, "aria-label": "Include paragraph " + (index + 1) });
      checkbox.checked = item.include;
      checkbox.addEventListener("change", () => { item.include = checkbox.checked; updateApplyState(); });
      const excerpt = (side) => el("div", { class: "rewrite-text " + side }, [highlightEdits(item.text, item.edits, side)]);
      rewriteList.appendChild(el("label", { class: "rewrite-item" }, [
        checkbox,
        el("div", { class: "rewrite-body" }, [excerpt("before"), excerpt("after")]),
      ]));
    });
    toggleAll.hidden = false;
    updateApplyState();
  }
  function updateApplyState() {
    const selected = rewritePlan.filter((item) => item.include);
    applyButton.disabled = !selected.length;
    applyButton.textContent = selected.length ? "Apply " + selected.reduce((sum, item) => sum + item.edits.length, 0) + " changes" : "Apply selected";
    toggleAll.textContent = selected.length === rewritePlan.length ? "Select none" : "Select all";
  }
  toggleAll.addEventListener("click", () => {
    const all = rewritePlan.every((item) => item.include);
    rewritePlan.forEach((item) => { item.include = !all; });
    renderRewritePlan();
  });
  previewButton.addEventListener("click", () => {
    rewritePlan = buildRewritePlan();
    renderRewritePlan();
  });
  applyButton.addEventListener("click", () => {
    const selected = rewritePlan.filter((item) => item.include);
    if (!selected.length) return;
    const label = modeSelect.options[modeSelect.selectedIndex].text.replace(/ →.*/, "") + " rewrite";
    const count = runBulkChange(modeSelect.options[modeSelect.selectedIndex].text, () => {
      clearIssueHighlight();
      let applied = 0;
      for (const item of selected) {
        for (const edit of item.edits.slice().sort((a, b) => b.start - a.start)) {
          if (!edit.node.isConnected || edit.node.nodeValue.slice(edit.offset, edit.offset + edit.from.length) !== edit.from) continue;
          edit.node.replaceData(edit.offset, edit.from.length, edit.to);
          applied += 1;
        }
      }
      return applied;
    });
    closeModal(rewrite.backdrop);
    resetRewritePreview();
    if (!count) showToast("Nothing was changed — the text moved since the preview. " + label + " cancelled.");
  });
  function openRewrite() {
    const offsets = typeof getSelectionOffsets === "function" ? getSelectionOffsets() : null;
    savedSelection = offsets && offsets.end > offsets.start ? offsets : null;
    scopeSelect.querySelector('option[value="selection"]').disabled = !savedSelection;
    if (savedSelection) scopeSelect.value = "selection";
    else if (scopeSelect.value === "selection") scopeSelect.value = sections().length ? "chapter" : "manuscript";
    scopeSelect.querySelector('option[value="chapter"]').disabled = !sections().length;
    if (!sections().length && scopeSelect.value === "chapter") scopeSelect.value = "manuscript";
    syncPronounField();
    openModal(rewrite.backdrop);
  }
  utilityButtons.rewrite.addEventListener("click", openRewrite);
  window.openRewriteTool = openRewrite;

  // ------------------------------------------------------------ insights
  const insights = createModal("insights", "Manuscript insights", "A quick health check of the whole manuscript. Numbers are guides, not rules.");
  const insightsGrid = el("div", { class: "insight-grid", id: "insightsGrid" });
  const insightsChapters = el("div", { class: "insight-chapters", id: "insightsChapters" });
  const insightsRhythm = el("div", { class: "insight-rhythm", id: "insightsRhythm" });
  const insightsExtra = el("div", { class: "insight-extra", id: "insightsExtra" });
  insights.body.append(insightsGrid, el("h3", { class: "tool-subhead", text: "Sentence rhythm" }), insightsRhythm, el("h3", { class: "tool-subhead", text: "Chapters" }), insightsChapters, insightsExtra);
  function stat(label, value, note) {
    return el("div", { class: "insight-stat" }, [el("div", { class: "insight-value", text: value }), el("div", { class: "insight-label", text: label }), note ? el("div", { class: "insight-note", text: note }) : null]);
  }
  function renderInsights() {
    const writing = tools();
    const text = buildTextIndex().text;
    insightsGrid.replaceChildren();
    insightsChapters.replaceChildren();
    insightsRhythm.replaceChildren();
    if (!writing) { insightsGrid.textContent = "Insights are still loading."; return; }
    const data = writing.manuscriptStats(text);
    if (!data.words) { insightsGrid.textContent = "Write or import some text to see insights."; return; }
    insightsGrid.append(
      stat("Words", data.words.toLocaleString()),
      stat("Reading time", data.reading_minutes + " min", "Read aloud: " + data.speaking_minutes + " min"),
      stat("Reading ease", String(data.flesch_reading_ease), writing.readingEaseLabel(data.flesch_reading_ease)),
      stat("Avg. sentence", data.avg_sentence_length + " words", data.sentences.toLocaleString() + " sentences"),
      stat("Dialogue", data.dialogue_share + "%", "of words are inside quotes"),
      stat("Word variety", data.lexical_variety + "%", "unique words"),
    );
    if (data.longest_sentence.words) {
      const jump = el("button", { type: "button", class: "insight-longest", text: "Longest sentence: " + data.longest_sentence.words + " words — show me" });
      jump.addEventListener("click", () => {
        closeModal(insights.backdrop);
        openFindBar(data.longest_sentence.text.slice(0, 60), { wholeWord: false, matchCase: true });
      });
      insightsGrid.append(jump);
    }
    // Sentence length distribution.
    const lengths = (text.match(/[^.!?\n]+(?:[.!?]+|$)/g) || []).map((s) => (s.match(/[A-Za-z](?:[A-Za-z'’-]*[A-Za-z])?/g) || []).length).filter(Boolean);
    const buckets = [[1, 5], [6, 10], [11, 15], [16, 20], [21, 30], [31, 40], [41, Infinity]];
    const counts = buckets.map(([lo, hi]) => lengths.filter((n) => n >= lo && n <= hi).length);
    const max = Math.max(1, ...counts);
    buckets.forEach(([lo, hi], i) => {
      insightsRhythm.append(el("div", { class: "rhythm-row" }, [
        el("span", { class: "rhythm-label", text: hi === Infinity ? lo + "+ words" : lo + "–" + hi + " words" }),
        el("span", { class: "rhythm-track" }, [el("span", { class: "rhythm-bar", style: "width:" + Math.round((counts[i] / max) * 100) + "%" })]),
        el("span", { class: "rhythm-count", text: String(counts[i]) }),
      ]));
    });
    const list = sections();
    if (!list.length) {
      insightsChapters.append(el("p", { class: "tool-note", text: "Add H1 headings to split your manuscript into chapters." }));
      return;
    }
    const chapterCounts = list.map((section, index) => {
      const chapterText = buildTextIndex(section).text;
      const stats = writing.manuscriptStats(chapterText);
      return {
        index,
        title: section.firstElementChild && /^H[1-6]$/.test(section.firstElementChild.tagName) ? sectionTitle(section, index) : "Opening",
        words: (chapterText.match(/[A-Za-z](?:[A-Za-z'’-]*[A-Za-z])?/g) || []).length,
        dialogue: stats.words ? stats.dialogue_share : 0,
        sentence: stats.words ? stats.avg_sentence_length : 0,
        ease: stats.words ? stats.flesch_reading_ease : 0,
      };
    });
    // Pacing: compare chapters by length, by how much is dialogue, or by
    // average sentence length (short sentences read faster).
    const metrics = {
      words: { label: "Length", format: (item) => item.words.toLocaleString(), note: "Words per chapter." },
      dialogue: { label: "Dialogue", format: (item) => item.dialogue + "%", note: "Share of each chapter's words inside quotes. Long runs with none can feel slow; all-talk chapters can feel thin." },
      sentence: { label: "Sentence length", format: (item) => item.sentence + " w", note: "Average words per sentence. Shorter sentences quicken the pace; a chapter far above the rest may drag." },
      ease: { label: "Reading ease", format: (item) => String(item.ease), note: "Flesch reading ease, 0–100: higher reads more easily. Most published fiction sits around 70–90; a chapter well below the rest may feel dense." },
    };
    const chosen = metrics[insightsMetric] ? insightsMetric : "words";
    const switcher = el("div", { class: "pacing-switch", role: "group", "aria-label": "Compare chapters by" }, Object.entries(metrics).map(([key, metric]) =>
      el("button", { type: "button", class: "pacing-option" + (key === chosen ? " active" : ""), "aria-pressed": String(key === chosen), "data-metric": key, text: metric.label, onclick: () => { insightsMetric = key; renderInsights(); insightsChapters.querySelector('.pacing-option[data-metric="' + key + '"]').focus(); } })));
    insightsChapters.append(switcher, el("p", { class: "tool-note pacing-note", text: metrics[chosen].note }));
    const most = Math.max(1, ...chapterCounts.map((item) => item[chosen]));
    const average = chapterCounts.reduce((sum, item) => sum + item[chosen], 0) / chapterCounts.length;
    chapterCounts.forEach((item) => {
      const outlier = chapterCounts.length >= 3 && average > 0 && (item[chosen] > average * 1.6 || item[chosen] < average * 0.4);
      insightsChapters.append(el("button", { type: "button", class: "chapter-row" + (outlier ? " outlier" : ""), title: outlier ? "Well above or below the other chapters" : "", onclick: () => { closeModal(insights.backdrop); setMobilePane("writing"); setActiveSection(item.index, true); } }, [
        el("span", { class: "chapter-title", text: item.title }),
        el("span", { class: "rhythm-track" }, [el("span", { class: "rhythm-bar", style: "width:" + Math.round((item[chosen] / most) * 100) + "%" })]),
        el("span", { class: "rhythm-count", text: metrics[chosen].format(item) }),
      ]));
    });
  }
  let insightsMetric = "words";
  function showInsights() {
    renderInsights();
    insightsExtra.replaceChildren();
    for (const hook of window.mmInsightsHooks || []) {
      try { hook(insightsExtra); } catch (error) { console.error(error); }
    }
    openModal(insights.backdrop);
  }
  utilityButtons.insights.addEventListener("click", showInsights);

  // ------------------------------------------------------------- history
  // Snapshots are kept in this browser straight away and copied to the
  // account, so they follow the writer to other devices. If the server is
  // unreachable the local copy still works and is uploaded next time.
  const MAX_SNAPSHOTS = 15;
  const historyModal = createModal("history", "Snapshots", "Saved to your account and kept in this browser. Restore any version — your current text is snapshotted first, so nothing is lost.");
  const snapshotLabel = el("input", { class: "settings-field", id: "snapshotLabel", type: "text", maxlength: "80", placeholder: "Label (optional), e.g. “Before chapter 3 edit”" });
  const snapshotList = el("div", { class: "snapshot-list", id: "snapshotList" });
  const snapshotStatus = el("p", { class: "tool-note", id: "snapshotStatus", "aria-live": "polite" });
  historyModal.body.append(
    el("div", { class: "tool-actions left" }, [snapshotLabel, el("button", { type: "button", class: "primary", id: "snapshotSave", text: "Save snapshot", onclick: async () => { const label = snapshotLabel.value.trim() || "Manual snapshot"; snapshotLabel.value = ""; await addSnapshot(label, undefined, { force: true }); renderSnapshots(); showToast("Snapshot saved."); } })]),
    snapshotStatus,
    snapshotList,
  );
  function snapshotKey() { return "mm.snapshots." + String(activeProjectId || ""); }
  function loadSnapshots() {
    try { return JSON.parse(localStorage.getItem(snapshotKey()) || "[]"); } catch { return []; }
  }
  function storeSnapshots(list) {
    let items = list.slice(0, MAX_SNAPSHOTS);
    while (items.length) {
      try { localStorage.setItem(snapshotKey(), JSON.stringify(items)); return true; } catch { items = items.slice(0, -1); }
    }
    try { localStorage.removeItem(snapshotKey()); } catch {}
    return false;
  }
  function snapshotUrl(projectId, id) { return "/api/projects/" + encodeURIComponent(projectId) + "/snapshots" + (id ? "/" + encodeURIComponent(id) : ""); }
  async function uploadSnapshot(projectId, item) {
    try {
      const response = await fetch(snapshotUrl(projectId), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ label: item.label, content: item.html }) });
      if (!response.ok) return null;
      const data = await response.json();
      return data.snapshot && data.snapshot.id;
    } catch { return null; }
  }
  async function syncPending(projectId) {
    const list = loadSnapshots();
    let changed = false;
    for (const item of list.filter((entry) => !entry.serverId).slice(0, 5)) {
      const id = await uploadSnapshot(projectId, item);
      if (!id) break;
      item.serverId = id;
      changed = true;
    }
    if (changed && String(projectId) === String(activeProjectId)) storeSnapshots(list);
  }
  async function addSnapshot(label, html, options) {
    if (!activeProjectId) return;
    const projectId = activeProjectId;
    const content = html !== undefined ? html : serializeEditorContent();
    const words = (paragraphsOf(content).join(" ").match(/[A-Za-z](?:[A-Za-z'’-]*[A-Za-z])?/g) || []).length;
    const list = loadSnapshots();
    if (list[0] && list[0].html === content && !(options && options.force)) return; // nothing new to keep
    const item = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), at: new Date().toISOString(), label, words, html: content };
    list.unshift(item);
    storeSnapshots(list);
    const serverId = await uploadSnapshot(projectId, item);
    if (serverId && String(projectId) === String(activeProjectId)) {
      const fresh = loadSnapshots();
      const match = fresh.find((entry) => entry.id === item.id);
      if (match) { match.serverId = serverId; storeSnapshots(fresh); }
    }
  }
  function htmlToPlain(html) {
    const template = document.createElement("template");
    template.innerHTML = html;
    return template.content.textContent || "";
  }
  async function fetchServerSnapshots() {
    try {
      const response = await fetch(snapshotUrl(activeProjectId));
      if (!response.ok) return null;
      return (await response.json()).snapshots || [];
    } catch { return null; }
  }
  // One list: account snapshots first-class, plus anything only this browser has.
  function mergedSnapshots(server) {
    const local = loadSnapshots();
    const rows = [];
    const seen = new Set();
    for (const item of server || []) {
      const twin = local.find((entry) => entry.serverId === item.id);
      seen.add(item.id);
      rows.push({ key: "s" + item.id, serverId: item.id, label: item.label, at: item.created_at, words: item.word_count, html: twin ? twin.html : null, localId: twin ? twin.id : null });
    }
    for (const item of local) {
      // With the account list in hand, synced items are shown from it (or were deleted elsewhere).
      if (item.serverId && server) continue;
      rows.push({ key: "l" + item.id, serverId: item.serverId || null, label: item.label, at: item.at, words: item.words, html: item.html, localId: item.id });
    }
    return rows.sort((a, b) => String(b.at).localeCompare(String(a.at)));
  }
  let snapshotRows = [];
  window.mmSnapshotRows = () => snapshotRows;
  async function renderSnapshots() {
    const projectId = activeProjectId;
    renderSnapshotRows(mergedSnapshots(null), "Loading snapshots…");
    await syncPending(projectId);
    const server = await fetchServerSnapshots();
    if (String(projectId) !== String(activeProjectId)) return;
    renderSnapshotRows(mergedSnapshots(server), server ? "Synced with your account." : "Showing snapshots saved in this browser. They will sync when the server is reachable.");
  }
  function renderSnapshotRows(rows, status) {
    snapshotRows = rows;
    snapshotList.replaceChildren();
    snapshotStatus.textContent = status;
    if (!rows.length) {
      snapshotList.append(el("p", { class: "tool-note", text: "No snapshots yet. One is taken automatically before bulk changes and once a day when you open a project." }));
      return;
    }
    rows.forEach((row) => {
      const when = new Date(row.at);
      snapshotList.append(el("div", { class: "snapshot-row" }, [
        el("div", { class: "snapshot-meta" }, [
          el("strong", {}, [row.label, el("span", { class: "snapshot-badge" + (row.serverId ? " synced" : ""), text: row.serverId ? "Account" : "This browser" })]),
          el("span", { text: when.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) + " · " + Number(row.words || 0).toLocaleString() + " words" }),
        ]),
        el("div", { class: "snapshot-actions" }, [
          el("button", { type: "button", class: "issue-action", text: "Compare", onclick: () => compareSnapshot(row) }),
          el("button", { type: "button", class: "issue-action primary-action", text: "Restore", onclick: () => restoreSnapshot(row) }),
          el("button", { type: "button", class: "issue-action", text: "Delete", onclick: () => deleteSnapshot(row) }),
        ]),
      ]));
    });
  }
  async function snapshotHtml(row) {
    if (row.html != null) return row.html;
    try {
      const response = await fetch(snapshotUrl(activeProjectId, row.serverId));
      if (!response.ok) return null;
      return (await response.json()).snapshot.content;
    } catch { return null; }
  }
  async function deleteSnapshot(row) {
    if (row.serverId) {
      try { await fetch(snapshotUrl(activeProjectId, row.serverId), { method: "DELETE" }); } catch {}
    }
    storeSnapshots(loadSnapshots().filter((item) => item.id !== row.localId && (!row.serverId || item.serverId !== row.serverId)));
    renderSnapshots();
  }
  async function restoreSnapshot(row) {
    const html = await snapshotHtml(row);
    if (html == null) { showToast("That snapshot could not be loaded. Check your connection and try again."); return; }
    if (!window.confirm("Restore “" + row.label + "”? Your current text will be saved as a snapshot first.")) return;
    const before = serializeEditorContent();
    addSnapshot("Before restoring “" + row.label + "”", before);
    setManuscriptHtml(html);
    closeModal(historyModal.backdrop);
    closeModal(compareModal.backdrop);
    showUndoToast("Snapshot restored.", () => setManuscriptHtml(before));
  }

  // Compare a snapshot with the current text, paragraph by paragraph.
  const compareModal = createModal("compare", "Compare with snapshot", "Removed text is struck through; added text is highlighted.");
  const compareSummary = el("p", { class: "tool-note", id: "compareSummary" });
  const compareBody = el("div", { class: "compare-body", id: "compareBody" });
  const compareRestore = el("button", { type: "button", class: "primary", id: "compareRestore", text: "Restore this snapshot" });
  compareModal.body.append(compareSummary, compareBody, el("div", { class: "tool-actions" }, [compareRestore]));
  function paragraphsOf(html) {
    const template = document.createElement("template");
    template.innerHTML = html;
    return Array.from(template.content.querySelectorAll("p,h1,h2,h3,h4,h5,h6,blockquote,li")).map((node) => node.textContent.replace(/\s+/g, " ").trim()).filter(Boolean);
  }
  function lcsPairs(a, b) {
    const n = a.length, m = b.length;
    if (n * m > 4_000_000) return null;
    const table = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
    for (let i = n - 1; i >= 0; i -= 1) for (let j = m - 1; j >= 0; j -= 1) table[i][j] = a[i] === b[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
    const ops = [];
    let i = 0, j = 0;
    while (i < n && j < m) {
      if (a[i] === b[j]) { ops.push(["same", a[i]]); i += 1; j += 1; }
      else if (table[i + 1][j] >= table[i][j + 1]) { ops.push(["del", a[i]]); i += 1; }
      else { ops.push(["add", b[j]]); j += 1; }
    }
    while (i < n) ops.push(["del", a[i++]]);
    while (j < m) ops.push(["add", b[j++]]);
    return ops;
  }
  function wordDiff(before, after) {
    const a = before.split(/(\s+)/), b = after.split(/(\s+)/);
    const ops = lcsPairs(a, b) || [["del", before], ["add", after]];
    return ops.map(([op, text]) => op === "same" ? document.createTextNode(text) : el(op === "add" ? "ins" : "del", { text }));
  }
  async function compareSnapshot(row) {
    const html = await snapshotHtml(row);
    if (html == null) { showToast("That snapshot could not be loaded."); return; }
    const old = paragraphsOf(html), current = paragraphsOf(serializeEditorContent());
    const ops = lcsPairs(old, current) || old.map((p) => ["del", p]).concat(current.map((p) => ["add", p]));
    compareBody.replaceChildren();
    let added = 0, removed = 0, changed = 0;
    for (let k = 0; k < ops.length; k += 1) {
      const [op, text] = ops[k];
      if (op === "same") continue;
      const next = ops[k + 1];
      if (op === "del" && next && next[0] === "add") {
        changed += 1;
        compareBody.append(el("p", { class: "compare-para changed" }, wordDiff(text, next[1])));
        k += 1;
      } else if (op === "del") {
        removed += 1;
        compareBody.append(el("p", { class: "compare-para removed" }, [el("del", { text })]));
      } else {
        added += 1;
        compareBody.append(el("p", { class: "compare-para added" }, [el("ins", { text })]));
      }
    }
    const wordsThen = (old.join(" ").match(/[A-Za-z](?:[A-Za-z'’-]*[A-Za-z])?/g) || []).length, wordsNow = currentWords();
    const delta = wordsNow - wordsThen;
    compareSummary.textContent = (added + removed + changed === 0)
      ? "No differences: your manuscript matches “" + row.label + "”."
      : changed + " paragraph" + (changed === 1 ? "" : "s") + " changed, " + added + " added, " + removed + " removed since “" + row.label + "”. " + (delta >= 0 ? "+" : "−") + Math.abs(delta).toLocaleString() + " words.";
    compareRestore.onclick = () => restoreSnapshot(row);
    compareRestore.style.display = added + removed + changed === 0 ? "none" : "";
    openModal(compareModal.backdrop);
  }
  utilityButtons.history.addEventListener("click", () => { renderSnapshots(); openModal(historyModal.backdrop); });
  window.mmSnapshots = { add: addSnapshot, list: loadSnapshots };

  // ---------------------------------------------------- focus mode & theme
  const exitFocus = el("button", { type: "button", class: "exit-focus", id: "exitFocus", text: "Exit focus · Esc", onclick: () => setFocusMode(false) });
  document.body.appendChild(exitFocus);
  function setFocusMode(on) {
    document.body.classList.toggle("focus-mode", on);
    utilityButtons.focus.classList.toggle("active", on);
    utilityButtons.focus.setAttribute("aria-pressed", String(on));
    if (on) { setMobilePane("writing"); editor.focus({ preventScroll: true }); }
  }
  utilityButtons.focus.addEventListener("click", () => setFocusMode(!document.body.classList.contains("focus-mode")));
  function setTheme(night) {
    document.body.classList.toggle("theme-night", night);
    utilityButtons.theme.textContent = night ? "☀" : "☾";
    utilityButtons.theme.setAttribute("aria-pressed", String(night));
    try { localStorage.setItem("mm.theme", night ? "night" : "day"); } catch {}
  }
  utilityButtons.theme.addEventListener("click", () => setTheme(!document.body.classList.contains("theme-night")));
  try { if (localStorage.getItem("mm.theme") === "night") setTheme(true); } catch {}

  // ------------------------------------------------------------ word goal
  const goalChip = el("button", { type: "button", class: "goal-chip", id: "goalChip", title: "Set a daily word goal for this project" }, [
    el("span", { class: "goal-track" }, [el("span", { class: "goal-fill", id: "goalFill" })]),
    el("span", { class: "goal-text", id: "goalText", text: "Set goal" }),
  ]);
  $("wordCount").after(goalChip);
  function goalKey() { return "mm.goal." + String(activeProjectId || ""); }
  function today() { return new Date().toISOString().slice(0, 10); }
  function currentWords() { return (buildTextIndex().text.match(/[A-Za-z](?:[A-Za-z'’-]*[A-Za-z])?/g) || []).length; }
  function loadGoal() {
    let goal = null;
    try { goal = JSON.parse(localStorage.getItem(goalKey()) || "null"); } catch {}
    if (goal && goal.date !== today()) {
      goal = { target: goal.target, date: today(), baseline: currentWords(), celebrated: false };
      saveGoal(goal);
    }
    return goal;
  }
  function saveGoal(goal) { try { localStorage.setItem(goalKey(), JSON.stringify(goal)); } catch {} }
  function renderGoal() {
    const goal = loadGoal();
    if (!goal || !goal.target) {
      $("goalText").textContent = "Set goal";
      $("goalFill").style.width = "0%";
      goalChip.classList.remove("done", "has-goal");
      return;
    }
    const written = Math.max(0, currentWords() - goal.baseline);
    const ratio = Math.min(1, written / goal.target);
    $("goalText").textContent = written.toLocaleString() + " / " + goal.target.toLocaleString() + " today";
    $("goalFill").style.width = Math.round(ratio * 100) + "%";
    goalChip.classList.add("has-goal");
    goalChip.classList.toggle("done", ratio >= 1);
    if (ratio >= 1 && !goal.celebrated) {
      goal.celebrated = true;
      saveGoal(goal);
      showToast("Daily goal reached — " + goal.target.toLocaleString() + " new words. Lovely work.");
    }
  }
  goalChip.addEventListener("click", () => {
    const existing = loadGoal();
    const answer = window.prompt("Daily word goal for this project (0 to turn off)", existing && existing.target ? String(existing.target) : "500");
    if (answer === null) return;
    const target = Math.max(0, Math.min(100000, parseInt(answer, 10) || 0));
    if (!target) { try { localStorage.removeItem(goalKey()); } catch {} renderGoal(); return; }
    saveGoal({ target, date: today(), baseline: existing && existing.date === today() ? existing.baseline : currentWords(), celebrated: false });
    renderGoal();
  });
  let goalTimer = null;
  editor.addEventListener("input", () => { clearTimeout(goalTimer); goalTimer = setTimeout(renderGoal, 400); });

  document.addEventListener("mm:project-loaded", () => {
    closeFindBar();
    renderGoal();
    // One automatic snapshot per project per day, on open.
    const list = loadSnapshots();
    const last = list[0] ? new Date(list[0].at) : null;
    if (serializeEditorContent().trim() && (!last || Date.now() - last.getTime() > 86400000)) addSnapshot("Daily snapshot");
  });

  // ------------------------------------------------- local draft recovery
  // Every edit is mirrored to a local draft until the server confirms the
  // save. If a save never lands (offline, tab closed), the draft is offered
  // back the next time the project opens.
  const recoveryText = el("span", { id: "recoveryText" });
  const recoveryBanner = el("div", { class: "recovery-banner", id: "recoveryBanner", hidden: true, role: "status" }, [
    recoveryText,
    el("div", { class: "recovery-actions" }, [
      el("button", { type: "button", class: "issue-action primary-action", id: "recoveryRestore", text: "Restore draft", onclick: () => restoreDraft() }),
      el("button", { type: "button", class: "issue-action", id: "recoveryDiscard", text: "Discard", onclick: () => discardDraft() }),
    ]),
  ]);
  document.querySelector(".manuscript-panel").insertBefore(recoveryBanner, findBar);
  let pendingDraft = null;
  let draftTimer = null;
  function draftKey(id) { return "mm.draft." + String(id || activeProjectId || ""); }
  function plainText(html) { return htmlToPlain(html).replace(/\s+/g, " ").trim(); }
  function writeDraft() {
    if (!activeProjectId) return;
    try {
      localStorage.setItem(draftKey(), JSON.stringify({ html: serializeEditorContent(), title: titleInput.value, at: Date.now() }));
    } catch {}
  }
  function scheduleDraft() {
    clearTimeout(draftTimer);
    draftTimer = setTimeout(writeDraft, 600);
  }
  editor.addEventListener("input", scheduleDraft);
  titleInput.addEventListener("input", scheduleDraft);
  document.addEventListener("mm:saved", (event) => {
    clearTimeout(draftTimer);
    if (!manuscriptDirty) { try { localStorage.removeItem(draftKey(event.detail && event.detail.id)); } catch {} }
  });
  window.addEventListener("beforeunload", () => { if (manuscriptDirty) writeDraft(); });
  document.addEventListener("mm:save-failed", () => { clearTimeout(draftTimer); writeDraft(); });
  function checkForDraft(detail) {
    recoveryBanner.hidden = true;
    pendingDraft = null;
    let draft = null;
    try { draft = JSON.parse(localStorage.getItem(draftKey(detail.id)) || "null"); } catch {}
    if (!draft || typeof draft.html !== "string") return;
    if (plainText(draft.html) === plainText(detail.content) && (draft.title || "") === (detail.title || "")) {
      try { localStorage.removeItem(draftKey(detail.id)); } catch {}
      return;
    }
    pendingDraft = draft;
    const when = new Date(draft.at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
    recoveryText.textContent = "Unsaved changes from " + when + " were kept in this browser. Restore them?";
    recoveryBanner.hidden = false;
  }
  function restoreDraft() {
    if (!pendingDraft) return;
    addSnapshot("Before restoring local draft");
    if (pendingDraft.title) titleInput.value = pendingDraft.title;
    setManuscriptHtml(pendingDraft.html);
    pendingDraft = null;
    recoveryBanner.hidden = true;
    showToast("Draft restored and saving to your account.");
  }
  function discardDraft() {
    try { localStorage.removeItem(draftKey()); } catch {}
    pendingDraft = null;
    recoveryBanner.hidden = true;
  }
  document.addEventListener("mm:project-loaded", (event) => checkForDraft(event.detail || {}));

  // ------------------------------------------------------------ shortcuts
  const shortcuts = createModal("shortcuts", "Keyboard shortcuts", "");
  const shortcutRows = [
    [mod + " + S", "Save now"],
    [mod + " + F", "Find in manuscript"],
    [mod + " + H", "Find & replace"],
    [mod + " + Enter", "Analyse manuscript"],
    [mod + " + Shift + Enter", "Analyse current chapter"],
    ["Alt + ↓ / Alt + ↑", "Next / previous chapter"],
    [mod + " + .", "Toggle focus mode"],
    [mod + " + Z / " + mod + " + Shift + Z", "Undo / redo"],
    ["Enter / Shift + Enter", "Next / previous match (in Find)"],
    ["← / →", "Move between tabs (Issues, Notes)"],
    ["Esc", "Close dialogs, Find and focus mode"],
    ["?", "Show this list"],
  ];
  shortcuts.body.append(el("dl", { class: "shortcut-list" }, shortcutRows.flatMap(([keys, label]) => [el("dt", {}, keys.split(" / ").map((part, i) => [i ? " / " : null, el("kbd", { text: part })]).flat()), el("dd", { text: label })])));
  utilityButtons.help.addEventListener("click", () => openModal(shortcuts.backdrop));

  function typingTarget(target) {
    return target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));
  }
  document.addEventListener("keydown", (event) => {
    const primary = isMac ? event.metaKey : event.ctrlKey;
    const key = event.key;
    if (key === "Escape") {
      const modals = openModals();
      if (modals.length) { modals.forEach(closeModal); event.preventDefault(); return; }
      if (!findBar.hidden) { closeFindBar(); event.preventDefault(); editor.focus({ preventScroll: true }); return; }
      if ($("wordSearchPopover").classList.contains("open")) { closeWordSearch(); return; }
      if (document.body.classList.contains("focus-mode")) { setFocusMode(false); event.preventDefault(); }
      return;
    }
    if (primary && !event.altKey) {
      const lower = key.toLowerCase();
      if (lower === "s") { event.preventDefault(); saveProject().then((ok) => { if (ok) showToast("Saved."); }); return; }
      if (lower === "f" && !event.shiftKey) { event.preventDefault(); openFindBar(currentSelectionText() || findInput.value); return; }
      if (lower === "h" && !event.shiftKey) { event.preventDefault(); openFindBar(currentSelectionText() || findInput.value, { replace: true }); return; }
      if (key === "Enter") { event.preventDefault(); if (event.shiftKey) analyseChapter(); else analyseProject(); return; }
      if (key === ".") { event.preventDefault(); setFocusMode(!document.body.classList.contains("focus-mode")); return; }
    }
    if (event.altKey && !primary && (key === "ArrowDown" || key === "ArrowUp") && sections().length) {
      event.preventDefault();
      navigateSection(key === "ArrowDown" ? 1 : -1);
      return;
    }
    if (key === "?" && !typingTarget(event.target) && !openModals().length) {
      event.preventDefault();
      openModal(shortcuts.backdrop);
    }
  });
  window.mmTools = {
    el, createModal, openModal, closeModal, openModals, sections, activeSectionIndex, notifyEdited,
    utility, utilityButtons, utilityGroups, topbarTools, openFindBar, closeFindBar, setFocusMode, setTheme, showInsights,
    openHistory: () => utilityButtons.history.click(),
    openShortcuts: () => openModal(shortcuts.backdrop),
    addShortcut: (keys, label) => {
      const list = shortcuts.body.querySelector(".shortcut-list");
      list.append(el("dt", {}, keys.split(" / ").map((part, i) => [i ? " / " : null, el("kbd", { text: part })]).flat()), el("dd", { text: label }));
    },
    currentWords,
    mod,
    runBulkChange,
    showUndoToast,
    setManuscriptHtml,
  };
})();
