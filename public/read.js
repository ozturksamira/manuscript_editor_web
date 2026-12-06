// Magnolia Margin reader: the private page behind a personal invitation.
// The invitation works on one device only (the server checks an HttpOnly
// cookie), and this page does what a browser allows to keep the text on
// the screen: no selecting, copying, printing or saving, the text hides
// when the window loses focus, and every page carries the reader's name.
// The manuscript HTML comes from the server already rebuilt from plain
// text, so it is safe to insert.
(function () {
  "use strict";
  const match = location.pathname.match(/^\/read\/([A-Za-z0-9_-]{16,64})\/?$/);
  // The author's own preview: /read/preview/<project id>. Nothing is sent.
  const previewMatch = location.pathname.match(/^\/read\/preview\/(\d+)\/?$/);
  const preview = previewMatch ? previewMatch[1] : "";
  const token = match ? match[1] : preview ? "preview-" + preview : "";
  const reader = document.getElementById("reader");
  const store = {
    get(key, fallback) { try { const value = localStorage.getItem(key); return value == null ? fallback : JSON.parse(value); } catch { return fallback; } },
    set(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); } catch {} },
  };
  const placeKey = "mm.read." + token;
  const notedKey = "mm.readNoted." + token;
  const sizeKey = "mm.readSize";
  const api = (suffix) => (preview ? "/api/projects/" + preview + "/reader-preview" : "/api/read/" + encodeURIComponent(token) + (suffix || ""));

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

  // ------------------------------------------------------------ protection
  const editable = (node) => Boolean(node && node.closest && node.closest("textarea, input"));
  for (const type of ["copy", "cut", "contextmenu", "dragstart", "selectstart"]) {
    document.addEventListener(type, (event) => {
      if (editable(event.target)) return;
      event.preventDefault();
      if (type === "copy" || type === "cut") toast("Copying is turned off for this manuscript.");
    });
  }
  document.addEventListener("keydown", (event) => {
    const key = (event.key || "").toLowerCase();
    if (key === "printscreen") { shield(); return; }
    // Screenshot shortcuts (Cmd+Shift+3/4/5 on a Mac, Win+Shift+S on
    // Windows): the page often sees only Cmd/Win and Shift before the
    // system takes over, so hide the text as soon as both are down.
    if (event.metaKey && event.shiftKey) shield();
    // Developer tools shortcuts: a deterrent only.
    if (key === "f12" || ((event.ctrlKey || event.metaKey) && (event.shiftKey || event.altKey) && ["i", "j", "c"].includes(key))) { event.preventDefault(); return; }
    if (!(event.ctrlKey || event.metaKey)) return;
    if (["s", "p", "u"].includes(key) || (["c", "x", "a"].includes(key) && !editable(event.target))) {
      event.preventDefault();
      if (key === "p") toast("Printing is turned off for this manuscript.");
      else if (key === "s") toast("Saving is turned off for this manuscript.");
    }
  }, true);
  document.addEventListener("keyup", (event) => { if ((event.key || "").toLowerCase() === "printscreen") shield(); });
  // Hide the text whenever the page isn't the window in front: screenshot
  // and screen-capture tools usually take focus first.
  let shieldTimer = 0;
  function shield() {
    document.body.classList.add("shielded");
    clearTimeout(shieldTimer);
    shieldTimer = setTimeout(() => { if (document.hasFocus()) document.body.classList.remove("shielded"); }, 1500);
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText("").catch(() => {});
  }
  addEventListener("blur", () => document.body.classList.add("away"));
  addEventListener("focus", () => { document.body.classList.remove("away"); setTimeout(() => { if (document.hasFocus()) document.body.classList.remove("shielded"); }, 1500); });
  document.addEventListener("visibilitychange", () => document.body.classList.toggle("away", document.visibilityState !== "visible"));
  addEventListener("beforeprint", () => document.body.classList.add("away"));
  // A tiled watermark with the reader's name and a trace code, so a
  // photo or screenshot that gets out says whose copy it came from.
  function watermark(readerInfo) {
    const label = (readerInfo.name + " · " + readerInfo.code + " · " + new Date().toISOString().slice(0, 10)).replace(/[<>&"']/g, "");
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="360" height="200"><text x="20" y="120" transform="rotate(-24 180 100)" font-family="system-ui,sans-serif" font-size="15" fill="#7b5c4b" fill-opacity="0.13">' + label + "</text></svg>";
    const layer = document.createElement("div");
    layer.className = "watermark";
    layer.id = "watermark";
    layer.setAttribute("aria-hidden", "true");
    const image = 'url("data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg) + '")';
    layer.style.backgroundImage = image;
    document.body.append(layer);
    // The mark is painted twice (over the page and behind the text) and put
    // back if someone deletes or restyles it.
    const style = layer.getAttribute("style");
    document.documentElement.style.setProperty("--mark", image);
    new MutationObserver(() => {
      if (!layer.isConnected) document.body.append(layer);
      if (layer.getAttribute("style") !== style) layer.setAttribute("style", style);
      if (layer.className !== "watermark") layer.className = "watermark";
      if (!document.documentElement.style.getPropertyValue("--mark")) document.documentElement.style.setProperty("--mark", image);
    }).observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ["style", "class"] });
  }

  // Before any text is sent, the reader agrees to keep the draft to themselves.
  function agreement(data) {
    document.title = data.title + " — Magnolia Margin";
    reader.replaceChildren();
    const box = document.createElement("section");
    box.className = "message agreement";
    box.setAttribute("aria-labelledby", "agreementTitle");
    const eyebrow = document.createElement("p"); eyebrow.className = "agreement-eyebrow"; eyebrow.textContent = "An unpublished manuscript";
    const h = document.createElement("h1"); h.id = "agreementTitle"; h.textContent = data.title;
    const intro = document.createElement("p");
    intro.textContent = "The author has shared this draft in confidence with " + (data.reader && data.reader.name ? data.reader.name : "you") + ", to read and give feedback on. Before you start, please agree:";
    const terms = document.createElement("ul");
    for (const line of [
      "I'll keep this draft to myself: I won't copy, photograph, record or share any of it.",
      "I'll read it only on this device; the invitation won't open anywhere else.",
      "My name and a trace code are woven into every page I see, visibly and invisibly.",
    ]) { const li = document.createElement("li"); li.textContent = line; terms.append(li); }
    const agree = document.createElement("button");
    agree.type = "button"; agree.className = "primary"; agree.id = "agreeButton";
    agree.textContent = "I agree — start reading";
    const status = document.createElement("p"); status.className = "agreement-status"; status.setAttribute("role", "status");
    agree.addEventListener("click", async () => {
      agree.disabled = true;
      try {
        const response = await fetch(api("/agree"), { method: "POST", credentials: "same-origin" });
        if (!response.ok) throw new Error();
        load();
      } catch {
        agree.disabled = false;
        status.textContent = "That didn't go through. Check your connection and try again.";
      }
    });
    box.append(eyebrow, h, intro, terms, agree, status);
    reader.append(box);
    agree.focus();
  }

  async function load() {
    if (!token) { message("Invitation not found", "This doesn't look like a complete invitation link. Check that you have all of it."); return; }
    let data;
    try {
      const response = await fetch(api(), { credentials: "same-origin", cache: "no-store" });
      const body = await response.json().catch(() => ({}));
      if (response.status === 404) { message("This invitation has been withdrawn", body.error || "The author has stopped sharing this manuscript with this link."); return; }
      if (response.status === 403) { message("Open on another device", body.error || "This invitation is already open on another device."); return; }
      if (response.status === 423) { message("Reading is paused", body.error || "The author has paused reading for now. Try again later."); return; }
      if (response.status === 410) { message("This invitation has expired", body.error || "Ask the author for a new one."); return; }
      if (!response.ok) throw new Error("load failed");
      data = body;
    } catch {
      message("Couldn't open the manuscript", "Check your connection and reload the page.");
      return;
    }
    if (data.agreement_needed) { agreement(data); return; }
    document.title = data.title + " — Magnolia Margin";
    document.body.classList.add("protected");
    if (data.reader) watermark(data.reader);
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
    end.textContent = data.partial ? "— The end of the chapters shared with you —" : "— The end of the shared draft —";
    const hint = document.createElement("p");
    hint.className = "hint";
    hint.textContent = "Tap ✎ beside any paragraph to react or leave the author a note.";
    const privacy = document.createElement("p");
    privacy.className = "hint privacy";
    privacy.id = "privacyNote";
    const who = data.reader ? data.reader.name : "you";
    if (preview) privacy.textContent = "Preview: this is exactly what a reader sees, with their name in place of “Preview”. Nothing you do here reaches your Notes.";
    else privacy.textContent = "Shared privately with " + who + ". This invitation works on this device only. Copying, printing and saving are turned off, and every page carries your name." +
      (data.expires_at ? " It ends on " + new Date(data.expires_at).toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" }) + "." : "");
    // At the end: a place for overall thoughts, not tied to one paragraph.
    const overall = document.createElement("div");
    overall.className = "overall";
    const overallButton = document.createElement("button");
    overallButton.type = "button";
    overallButton.className = "primary";
    overallButton.id = "overallButton";
    overallButton.textContent = "Share your overall thoughts";
    overallButton.addEventListener("click", () => openBox(overall, { quote: "", prefix: "", suffix: "" }, null));
    const overallNote = document.createElement("p");
    overallNote.textContent = "What stayed with you? Where did you lose interest? Would you read on?";
    overall.append(overallNote, overallButton);
    reader.replaceChildren(cover, hint, privacy, book, end, overall);
    addParagraphNotes(book);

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
    // Tell the author how far this reader has got: the furthest chapter
    // reached and whether they reached the end.
    const reportKey = "mm.readReported." + token;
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
      if (preview) return;
      fetch(api("/progress"), {
        method: "POST", credentials: "same-origin", keepalive: true, headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chapter: reported.chapter, chapters: chapters.length, finished: reported.finished }),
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

  // ------------------------------------------------------------- feedback
  // A note button beside every paragraph: no selecting needed (selection
  // is turned off). The note quotes the start of the paragraph, so the
  // author's editor can find it.
  function addParagraphNotes(book) {
    const noted = new Set(store.get(notedKey, []));
    const paragraphs = Array.from(book.querySelectorAll(":scope > p, :scope > blockquote"));
    paragraphs.forEach((para, index) => {
      const quote = para.textContent.replace(/[\u200b\u200c\u2060]/g, "").replace(/\s+/g, " ").trim();
      if (!quote) return;
      para.classList.add("para");
      para.dataset.index = String(index);
      const button = document.createElement("button");
      button.type = "button";
      button.className = "para-note";
      button.setAttribute("aria-label", "React or comment on this paragraph");
      button.title = "React or comment";
      button.textContent = "✎";
      if (noted.has(index)) button.classList.add("noted");
      button.addEventListener("click", () => {
        const open = para.nextElementSibling && para.nextElementSibling.classList.contains("para-box");
        closeBoxes();
        if (!open) openBox(para, { quote: quote.slice(0, 500), prefix: "", suffix: "" }, { index, button });
      });
      para.append(button);
    });
  }
  function closeBoxes() { document.querySelectorAll(".para-box").forEach((box) => box.remove()); }
  const REACTIONS = [["loved", "♥", "Loved"], ["funny", "☺", "Funny"], ["gripping", "⚡", "Gripping"], ["slow", "…", "Slow"], ["confused", "?", "Confusing"]];
  function openBox(anchor, found, target) {
    closeBoxes();
    const isOverall = !found.quote;
    const box = document.createElement("form");
    box.className = "para-box";
    box.id = "commentBox";
    box.setAttribute("aria-label", isOverall ? "Your overall thoughts" : "A note on this paragraph");
    const title = document.createElement("h2"); title.textContent = isOverall ? "Your overall thoughts" : "A note on this paragraph";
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
    reactions.hidden = isOverall;
    const text = document.createElement("textarea");
    text.id = "commentText"; text.maxLength = 2000; text.setAttribute("autocomplete", "off");
    text.placeholder = isOverall ? "The characters, the pace, the ending, anything that confused you…" : "Anything to add? Optional with a reaction — a typo, a question, what you felt…";
    const actions = document.createElement("div"); actions.className = "sheet-actions";
    const note = document.createElement("span"); note.textContent = "Only the author sees this.";
    const cancel = document.createElement("button"); cancel.type = "button"; cancel.textContent = "Cancel";
    const send = document.createElement("button"); send.type = "submit"; send.className = "primary"; send.id = "commentSend"; send.textContent = "Send";
    actions.append(note, cancel, send);
    box.append(title, reactions, text, actions);
    cancel.addEventListener("click", () => box.remove());
    box.addEventListener("keydown", (event) => { if (event.key === "Escape") box.remove(); });
    box.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (!text.value.trim() && !reaction) { note.textContent = "Pick a reaction or write a note."; text.focus(); return; }
      if (preview) { box.remove(); toast("This is your preview: notes aren't sent."); return; }
      send.disabled = true;
      try {
        const response = await fetch(api("/comments"), {
          method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ quote: found.quote, prefix: found.prefix, suffix: found.suffix, text: text.value.trim(), reaction }),
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data.error || "Your note couldn't be sent. Try again in a moment.");
        box.remove();
        if (target) {
          target.button.classList.add("noted");
          const noted = new Set(store.get(notedKey, []));
          noted.add(target.index);
          store.set(notedKey, Array.from(noted));
        }
        toast("Sent to the author. Thank you!");
      } catch (error) {
        send.disabled = false;
        note.textContent = error.message;
      }
    });
    if (isOverall) anchor.append(box);
    else anchor.after(box);
    text.focus({ preventScroll: true });
    box.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }

  load();
})();
