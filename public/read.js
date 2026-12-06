// Magnolia Margin reader: the read-only page behind a share link. The
// manuscript HTML comes from the server already rebuilt from plain text, so
// it is safe to insert. Text size and place are remembered per link.
(function () {
  "use strict";
  const match = location.pathname.match(/^\/read\/([A-Za-z0-9_-]{16,64})\/?$/);
  const token = match ? match[1] : "";
  const reader = document.getElementById("reader");
  const store = {
    get(key, fallback) { try { const value = localStorage.getItem(key); return value == null ? fallback : JSON.parse(value); } catch { return fallback; } },
    set(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); } catch {} },
  };
  const placeKey = "mm.read." + token;
  const sizeKey = "mm.readSize";

  function message(title, text) {
    reader.replaceChildren();
    const box = document.createElement("div");
    box.className = "message";
    const h = document.createElement("h1"); h.textContent = title;
    const p = document.createElement("p"); p.textContent = text;
    box.append(h, p);
    reader.append(box);
  }

  function setSize(px) {
    const size = Math.max(15, Math.min(28, px));
    document.documentElement.style.setProperty("--size", size + "px");
    store.set(sizeKey, size);
    return size;
  }

  async function load() {
    if (!token) { message("Link not found", "This doesn't look like a complete share link. Check that you copied all of it."); return; }
    let data;
    try {
      const response = await fetch("/api/read/" + encodeURIComponent(token), { credentials: "omit", cache: "no-store" });
      if (response.status === 404) { message("This link is turned off", "The author has stopped sharing this manuscript, or the link is incomplete."); return; }
      if (!response.ok) throw new Error("load failed");
      data = await response.json();
    } catch {
      message("Couldn't open the manuscript", "Check your connection and reload the page.");
      return;
    }
    document.title = data.title + " — Magnolia Margin";
    const minutes = Math.max(1, Math.round((data.words || 0) / 250));
    const cover = document.createElement("header");
    cover.className = "cover";
    const h = document.createElement("h1"); h.textContent = data.title;
    const meta = document.createElement("p");
    meta.textContent = (data.words || 0).toLocaleString() + " words · about " + (minutes >= 60 ? Math.floor(minutes / 60) + " h " + (minutes % 60) + " min" : minutes + " min") + " to read";
    cover.append(h, meta);
    const book = document.createElement("article");
    book.className = "book";
    book.innerHTML = data.html; // server-built from plain text runs
    const end = document.createElement("p");
    end.className = "end";
    end.textContent = "— The end of the shared draft —";
    const hint = document.createElement("p");
    hint.className = "hint";
    hint.textContent = "Select any passage to react or leave the author a note.";
    const privacy = document.createElement("p");
    privacy.className = "hint privacy";
    privacy.textContent = "The author sees how far readers get, anonymously — never who you are unless you sign a note.";
    // At the end: a place for overall thoughts, not tied to one passage.
    const overall = document.createElement("div");
    overall.className = "overall";
    const overallButton = document.createElement("button");
    overallButton.type = "button";
    overallButton.className = "primary";
    overallButton.id = "overallButton";
    overallButton.textContent = "Share your overall thoughts";
    overallButton.addEventListener("click", () => openSheet({ quote: "", prefix: "", suffix: "" }));
    const overallNote = document.createElement("p");
    overallNote.textContent = "What stayed with you? Where did you lose interest? Would you read on?";
    overall.append(overallNote, overallButton);
    reader.replaceChildren(cover, hint, privacy, book, end, overall);

    document.getElementById("barTitle").textContent = data.title;
    document.getElementById("bar").hidden = false;
    const headings = Array.from(book.querySelectorAll("h1,h2"));
    const top = headings.some((node) => node.tagName === "H1") ? "H1" : "H2";
    const chapters = headings.filter((node) => node.tagName === top);
    const select = document.getElementById("chapterSelect");
    if (chapters.length) {
      const first = document.createElement("option"); first.value = ""; first.textContent = "Chapters";
      select.append(first);
      chapters.forEach((node, i) => {
        node.id = "chapter-" + (i + 1);
        const option = document.createElement("option");
        option.value = node.id;
        option.textContent = node.textContent.trim().slice(0, 60) || "Chapter " + (i + 1);
        select.append(option);
      });
      select.addEventListener("change", () => {
        if (select.value) document.getElementById(select.value).scrollIntoView({ behavior: "smooth" });
        select.value = "";
      });
    } else select.hidden = true;

    let size = setSize(Number(store.get(sizeKey, 20)) || 20);
    document.getElementById("smaller").addEventListener("click", () => { size = setSize(size - 1); });
    document.getElementById("larger").addEventListener("click", () => { size = setSize(size + 1); });

    // The chapter menu names the chapter being read.
    const firstOption = select.options[0];
    const showCurrentChapter = () => {
      if (!firstOption || !chapters.length) return;
      let current = -1;
      chapters.forEach((node, i) => { if (node.getBoundingClientRect().top < innerHeight * 0.35) current = i; });
      firstOption.textContent = current >= 0 ? (chapters[current].textContent.trim().slice(0, 40) || "Chapter " + (current + 1)) : "Chapters";
    };
    addEventListener("scroll", showCurrentChapter, { passive: true });
    showCurrentChapter();

    // Reading progress, and the place to come back to.
    const progress = document.getElementById("progress");
    const timeLeft = document.getElementById("timeLeft");
    let saveTimer = 0;
    const onScroll = () => {
      const max = document.documentElement.scrollHeight - innerHeight;
      const share = max > 0 ? Math.min(1, scrollY / max) : 1;
      progress.style.width = (share * 100).toFixed(1) + "%";
      // Time left at about 250 words a minute, once the reader has started.
      const left = Math.round(minutes * (1 - share));
      timeLeft.textContent = share < 0.01 ? "" : share >= 0.995 || left < 1 ? "Almost done" : (left >= 60 ? Math.floor(left / 60) + " h " + (left % 60) + " min" : left + " min") + " left";
      clearTimeout(saveTimer);
      saveTimer = setTimeout(() => store.set(placeKey, share), 300);
    };
    addEventListener("scroll", onScroll, { passive: true });
    // Tell the author, anonymously, how far this reader has got: the
    // furthest chapter reached and whether they reached the end.
    const reportKey = "mm.readReported." + token;
    let readerId = store.get("mm.readerId", "");
    if (!/^[A-Za-z0-9-]{8,64}$/.test(readerId)) {
      readerId = (crypto.randomUUID ? crypto.randomUUID() : Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join(""));
      store.set("mm.readerId", readerId);
    }
    let reported = store.get(reportKey, { chapter: -1, finished: false });
    let reportTimer = 0;
    const report = () => {
      let chapter = 0;
      chapters.forEach((node, i) => { if (node.getBoundingClientRect().top < innerHeight * 0.6) chapter = i + 1; });
      const finished = end.getBoundingClientRect().top < innerHeight;
      if (finished) chapter = chapters.length;
      if (chapter <= reported.chapter && (!finished || reported.finished)) return;
      reported = { chapter: Math.max(chapter, reported.chapter), finished: finished || reported.finished };
      store.set(reportKey, reported);
      fetch("/api/read/" + encodeURIComponent(token) + "/progress", {
        method: "POST", credentials: "omit", keepalive: true, headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reader: readerId, chapter: reported.chapter, chapters: chapters.length, finished: reported.finished }),
      }).catch(() => {});
    };
    addEventListener("scroll", () => { clearTimeout(reportTimer); reportTimer = setTimeout(report, 1200); }, { passive: true });
    setTimeout(report, 1500);
    const saved = Number(store.get(placeKey, 0)) || 0;
    if (saved > 0.01) {
      requestAnimationFrame(() => {
        scrollTo(0, saved * (document.documentElement.scrollHeight - innerHeight));
        onScroll();
      });
    } else onScroll();
  }
  // Feedback: select a passage, leave a comment for the author. Comments
  // go privately to the author; readers don't see each other's.
  function toast(text) {
    // One message at a time: a new one replaces any still showing.
    document.querySelectorAll(".toast").forEach((old) => old.remove());
    const node = document.createElement("div");
    node.className = "toast";
    node.setAttribute("role", "status");
    node.textContent = text;
    document.body.append(node);
    setTimeout(() => node.remove(), 2600);
  }
  let fab = null;
  let pending = null;
  let selectionTimer = 0;
  function hideFab() { if (fab) { fab.remove(); fab = null; } }
  function selectionInBook() {
    const book = document.querySelector(".book");
    const selection = window.getSelection();
    if (!book || !selection.rangeCount || selection.isCollapsed) return null;
    const range = selection.getRangeAt(0);
    if (!book.contains(range.commonAncestorContainer)) return null;
    const quote = selection.toString().replace(/\s*\n\s*/g, "\n").trim().slice(0, 500);
    if (quote.length < 2) return null;
    const before = document.createRange();
    before.setStart(book, 0);
    before.setEnd(range.startContainer, range.startOffset);
    const after = document.createRange();
    after.setStart(range.endContainer, range.endOffset);
    after.setEndAfter(book.lastChild || book);
    return { range, quote, prefix: before.toString().slice(-32), suffix: after.toString().slice(0, 32) };
  }
  document.addEventListener("selectionchange", () => {
    clearTimeout(selectionTimer);
    selectionTimer = setTimeout(() => {
      const found = selectionInBook();
      if (!found || document.querySelector(".sheet")) { hideFab(); return; }
      if (!fab) {
        fab = document.createElement("button");
        fab.type = "button";
        fab.className = "comment-fab";
        fab.id = "commentFab";
        fab.textContent = "React or comment";
        fab.addEventListener("mousedown", (event) => event.preventDefault());
        fab.addEventListener("click", () => { const now = selectionInBook(); if (now) openSheet(now); hideFab(); });
        document.body.append(fab);
      }
      const rect = found.range.getBoundingClientRect();
      fab.style.top = Math.round(rect.bottom + scrollY + 8) + "px";
      fab.style.left = Math.round(Math.max(8, Math.min(innerWidth - 170, rect.left + rect.width / 2 - 75)) + scrollX) + "px";
    }, 220);
  });
  const REACTIONS = [["loved", "♥", "Loved"], ["funny", "☺", "Funny"], ["gripping", "⚡", "Gripping"], ["slow", "…", "Slow"], ["confused", "?", "Confusing"]];
  function openSheet(found) {
    pending = found;
    const sheet = document.createElement("form");
    sheet.className = "sheet";
    sheet.id = "commentSheet";
    sheet.setAttribute("role", "dialog");
    sheet.setAttribute("aria-label", "Comment for the author");
    const isOverall = !found.quote;
    const title = document.createElement("h2"); title.textContent = isOverall ? "Your overall thoughts" : "A note for the author";
    const quote = document.createElement("blockquote"); quote.textContent = found.quote;
    quote.hidden = isOverall;
    const name = document.createElement("input");
    name.id = "commentName"; name.maxLength = 60; name.placeholder = "Your name (optional)"; name.autocomplete = "name";
    name.value = store.get("mm.readerName", "");
    // Quick reactions: one tap, no typing needed.
    let reaction = "";
    const reactions = document.createElement("div");
    reactions.className = "reaction-row"; reactions.id = "reactionRow";
    reactions.setAttribute("role", "group"); reactions.setAttribute("aria-label", "Quick reaction");
    for (const [key, icon, label] of REACTIONS) {
      const chip = document.createElement("button");
      chip.type = "button"; chip.className = "reaction-chip"; chip.dataset.reaction = key;
      chip.setAttribute("aria-pressed", "false");
      chip.textContent = icon + " " + label;
      chip.addEventListener("click", () => {
        reaction = reaction === key ? "" : key;
        reactions.querySelectorAll(".reaction-chip").forEach((item) => item.setAttribute("aria-pressed", String(item.dataset.reaction === reaction)));
      });
      reactions.append(chip);
    }
    const text = document.createElement("textarea");
    text.id = "commentText"; text.maxLength = 2000; text.placeholder = "Anything to add? Optional with a reaction — a typo, a question, what you felt…";
    const actions = document.createElement("div"); actions.className = "sheet-actions";
    const note = document.createElement("span"); note.textContent = "Only the author sees this.";
    const cancel = document.createElement("button"); cancel.type = "button"; cancel.textContent = "Cancel";
    const send = document.createElement("button"); send.type = "submit"; send.className = "primary"; send.id = "commentSend"; send.textContent = "Send";
    actions.append(note, cancel, send);
    reactions.hidden = isOverall;
    if (isOverall) text.placeholder = "The characters, the pace, the ending, anything that confused you…";
    sheet.append(title, quote, reactions, name, text, actions);
    const close = () => { sheet.remove(); pending = null; };
    cancel.addEventListener("click", close);
    sheet.addEventListener("keydown", (event) => { if (event.key === "Escape") close(); });
    sheet.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (!text.value.trim() && !reaction) { note.textContent = "Pick a reaction or write a note."; text.focus(); return; }
      send.disabled = true;
      store.set("mm.readerName", name.value.trim());
      try {
        const response = await fetch("/api/read/" + encodeURIComponent(token) + "/comments", {
          method: "POST", credentials: "omit", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: name.value.trim(), quote: pending.quote, prefix: pending.prefix, suffix: pending.suffix, text: text.value.trim(), reaction }),
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data.error || "Your comment couldn't be sent. Try again in a moment.");
        close();
        window.getSelection().removeAllRanges();
        toast("Sent to the author. Thank you!");
      } catch (error) {
        send.disabled = false;
        note.textContent = error.message;
      }
    });
    document.body.append(sheet);
    text.focus();
  }

  load();
})();
