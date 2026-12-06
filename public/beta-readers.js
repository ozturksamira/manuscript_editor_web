// Magnolia Margin beta readers: personal invitations for one project.
// Each reader gets their own link, which works on one device only. The
// server keeps only a hash of it, so a link is shown once, when it's made.
// Used by the editor's "Share with beta readers" dialog and the projects
// page's Beta readers tab: window.mmBetaReaders.mount(container, projectId).
(() => {
  if (window.mmBetaReaders) return;
  const style = document.createElement("style");
  style.textContent = `
.br{display:grid;gap:12px;font:14px/1.5 system-ui,sans-serif;color:var(--ink,#2b211b)}
.br-promise{margin:0;padding:12px 14px;border:1px solid var(--line,#e3d9cf);border-radius:14px;background:rgba(239,232,226,.5);color:var(--umber,#7b5c4b);font-size:13px}
.br-promise strong{color:var(--burgundy,#4a2c24)}
.br-promise summary{cursor:pointer}
.br-promise ul{margin:6px 0 0;padding-left:18px}
.br-form{display:flex;gap:8px;flex-wrap:wrap}
.br-form input,.br-form select{border:1px solid var(--line,#e3d9cf);border-radius:999px;background:var(--pearl,#f7f5f2);color:var(--burgundy,#4a2c24);padding:9px 14px;font:14px system-ui,sans-serif;min-width:0}
.br-form input{flex:1 1 100%}
.br-form select{flex:1 1 140px}
.br-button{border:1px solid var(--line,#e3d9cf);background:var(--pearl,#f7f5f2);color:var(--burgundy,#4a2c24);border-radius:999px;padding:8px 14px;font:700 12px system-ui,sans-serif;cursor:pointer;white-space:nowrap}
.br-button.primary{background:var(--umber,#7b5c4b);border-color:var(--umber,#7b5c4b);color:var(--pearl,#f7f5f2)}
.br-button.danger{color:#9b2c2c}
.br-fresh{display:grid;gap:8px;padding:12px 14px;border:1.5px solid var(--umber,#7b5c4b);border-radius:14px;background:var(--pearl,#f7f5f2)}
.br-fresh[hidden],.br [hidden]{display:none}
.br-fresh p{margin:0;font-size:13px;color:var(--umber,#7b5c4b)}
.br-fresh strong{color:var(--burgundy,#4a2c24)}
.br-fresh-row{display:flex;gap:8px}
.br-fresh-row input{flex:1;min-width:0;border:1px solid var(--line,#e3d9cf);border-radius:10px;padding:8px 10px;font:13px ui-monospace,monospace;background:#fff;color:#2b211b}
.br-list{display:grid;gap:8px;margin:0;padding:0;list-style:none}
.br-row{display:flex;gap:10px;align-items:center;flex-wrap:wrap;padding:10px 12px;border:1px solid var(--line,#e3d9cf);border-radius:14px}
.br-who{flex:1 1 180px;min-width:0}
.br-name{font:600 15px "Playfair Display",Georgia,serif;color:var(--burgundy,#4a2c24)}
.br-status{display:block;font-size:12px;color:var(--umber,#7b5c4b)}
.br-status.warn{color:#9b5c2c}
.br-actions{display:flex;gap:6px}
.br-trace{border:1px solid var(--line,#e3d9cf);border-radius:14px;padding:10px 14px}
.br-trace summary{cursor:pointer;font:700 12px system-ui,sans-serif;color:var(--umber,#7b5c4b)}
.br-trace p{margin:8px 0;font-size:13px;color:var(--umber,#7b5c4b)}
.br-trace textarea{width:100%;box-sizing:border-box;min-height:80px;border:1px solid var(--line,#e3d9cf);border-radius:10px;padding:8px 10px;font:13px system-ui,sans-serif;background:#fff;color:#2b211b}
.br-trace-row{display:flex;gap:8px;align-items:center;margin-top:8px;flex-wrap:wrap}
.br-trace-result{font-size:13px;color:var(--burgundy,#4a2c24)}
.br-list-head{display:flex;justify-content:space-between;align-items:center;gap:10px}
.br-list-head .br-button{margin-left:auto}
.br-preview{justify-self:start;color:var(--umber,#7b5c4b);font:700 12px system-ui,sans-serif}
.br-empty{margin:0;color:var(--umber,#7b5c4b);font-size:13px}
body.theme-night .br-fresh,body.theme-night .br-form input,body.theme-night .br-form select,body.theme-night .br-button{background:#2a231f;color:#efe3d6;border-color:#4a3d35}
body.theme-night .br-button.primary{background:#7b5c4b;color:#fff}
body.theme-night .br-name{color:#efe3d6}`;
  document.head.append(style);

  const el = (tag, attrs = {}, children = []) => {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(attrs)) {
      if (key === "text") node.textContent = value;
      else if (key === "class") node.className = value;
      else if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
      else node.setAttribute(key, value);
    }
    for (const child of [].concat(children)) if (child != null) node.append(child);
    return node;
  };
  const ago = (iso) => {
    if (!iso) return "";
    const minutes = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
    if (minutes < 2) return "just now";
    if (minutes < 60) return minutes + " min ago";
    if (minutes < 60 * 24) return Math.round(minutes / 60) + " h ago";
    return new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short" });
  };
  const dateOnly = (iso) => new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });

  function status(reader) {
    if (reader.expired) return ["Invitation expired " + dateOnly(reader.expires_at), true];
    if (reader.paused) return ["Paused: the link shows a “come back later” note, nothing else", true];
    const parts = [];
    if (!reader.claimed) parts.push("Not opened yet");
    else if (!reader.agreed_at) parts.push("Opened on one device · hasn't agreed to keep it confidential yet, so no text has been sent");
    else parts.push("Reading on one device" + (reader.last_seen_at ? " · last seen " + ago(reader.last_seen_at) : ""));
    if (reader.chapter_limit) parts.push(reader.chapter_limit === 1 ? "first chapter only" : "first " + reader.chapter_limit + " chapters");
    const p = reader.progress;
    if (p && p.finished) parts.push("finished");
    else if (p && p.chapters) parts.push("chapter " + Math.max(1, p.furthest) + " of " + p.chapters);
    if (reader.expires_at) parts.push("until " + dateOnly(reader.expires_at));
    if (reader.blocked_attempts) {
      parts.push(reader.blocked_attempts + (reader.blocked_attempts === 1 ? " attempt" : " attempts") + " to open it on another device, last " + ago(reader.last_blocked_at) + ". Was the link passed on? “New link” locks out the old one");
      return [parts.join(" · "), true];
    }
    return [parts.join(" · "), false];
  }

  // Read the invisible marks (see traceMark on the server) and visible codes.
  function trace(text, readers) {
    if (!text.trim()) return "Paste some text or a code first.";
    const ids = new Map();
    for (const match of text.matchAll(/\u2060([\u200b\u200c]{16})\u2060/g)) {
      const id = parseInt(match[1].replace(/\u200b/g, "0").replace(/\u200c/g, "1"), 2);
      ids.set(id, (ids.get(id) || 0) + 1);
    }
    let how = "invisible marks";
    if (!ids.size) {
      for (const match of text.matchAll(/\b(\d{4})-[0-9a-f]{6}\b/gi)) ids.set(Number(match[1]), 1);
      how = "the watermark code";
    }
    if (!ids.size) return "No trace marks found. The text may have been retyped or cleaned; if you have a screenshot, look for the code in the watermark (like 0004-1a2b3c) and paste that.";
    const names = Array.from(ids.keys()).map((id) => {
      const reader = readers.find((item) => item.id === id);
      return reader ? reader.name : "invitation #" + id + " (no longer on this project's list)";
    });
    return "From " + how + ": this came from " + names.join(" and ") + "'s copy.";
  }

  function mount(container, projectId) {
    const api = (suffix = "") => "/api/projects/" + encodeURIComponent(projectId) + "/readers" + suffix;
    const root = el("div", { class: "br", id: "betaReaders" });
    const promise = el("details", { class: "br-promise", open: "" }, [
      el("summary", {}, [el("strong", { text: "Private by design. " }), document.createTextNode("Each reader gets their own invitation:")]),
      el("ul", {}, [
        el("li", { text: "it opens on one device only, so a forwarded link is useless to anyone else;" }),
        el("li", { text: "no text is sent until the reader agrees to keep your draft confidential;" }),
        el("li", { text: "copying, printing, saving and right-click are turned off, and the text hides when the window loses focus;" }),
        el("li", { text: "every page carries the reader's name and a trace code, so a leaked screenshot shows whose copy it was;" }),
        el("li", { text: "you can end it any time, or let it expire. Links are stored only as fingerprints, so even we can't read them back." }),
      ]),
    ]);
    const name = el("input", { id: "readerName", type: "text", maxlength: "60", placeholder: "Reader's name, e.g. Priya", "aria-label": "Reader's name", autocomplete: "off" });
    const days = el("select", { id: "readerDays", "aria-label": "Invitation length" }, [["7", "For 7 days"], ["30", "For 30 days"], ["90", "For 90 days"], ["0", "No end date"]].map(([value, label]) => el("option", { value, text: label })));
    days.value = "30";
    const chapters = el("select", { id: "readerChapters", "aria-label": "How much to share" }, [["0", "Whole book"], ["1", "First chapter"], ["3", "First 3 chapters"], ["5", "First 5 chapters"], ["10", "First 10 chapters"]].map(([value, label]) => el("option", { value, text: label })));
    const invite = el("button", { type: "submit", class: "br-button primary", id: "readerInvite", text: "Invite reader" });
    const form = el("form", { class: "br-form" }, [name, chapters, days, invite]);
    const fresh = el("div", { class: "br-fresh", id: "inviteFresh", hidden: "" });
    const note = el("p", { class: "br-empty", id: "readersNote", "aria-live": "polite" });
    const list = el("ul", { class: "br-list", id: "readerList" });
    const bulk = el("button", { type: "button", class: "br-button", id: "readersPauseAll", hidden: "", title: "Stop or restart reading for every reader at once, for example while you revise" });
    const listHead = el("div", { class: "br-list-head" }, [note, bulk]);
    // Trace a leak: paste text or a screenshot's trace code to see whose copy it was.
    let roster = [];
    const traceText = el("textarea", { id: "traceText", placeholder: "Paste the leaked text, or the code from a screenshot (like 0004-1a2b3c)", "aria-label": "Leaked text or trace code" });
    const traceResult = el("span", { class: "br-trace-result", id: "traceResult", "aria-live": "polite" });
    const traceCheck = el("button", { type: "button", class: "br-button", id: "traceCheck", text: "Find the reader", onclick: () => { traceResult.textContent = trace(traceText.value, roster); } });
    const traceBox = el("details", { class: "br-trace" }, [
      el("summary", { text: "Found your text somewhere? Trace a leak" }),
      el("p", { text: "Every copy a reader opens carries invisible marks in the text and a visible code in the watermark. Paste what you found and we'll tell you whose copy it came from." }),
      traceText,
      el("div", { class: "br-trace-row" }, [traceCheck, traceResult]),
    ]);
    const previewLink = el("a", { class: "br-preview", id: "readerPreview", href: "/read/preview/" + encodeURIComponent(projectId), target: "_blank", rel: "noopener", text: "Preview what readers see ↗" });
    root.append(promise, form, fresh, listHead, list, traceBox, previewLink);
    container.replaceChildren(root);

    function showLink(reader, url) {
      const field = el("input", { id: "inviteUrl", type: "text", readonly: "", value: url, "aria-label": "Invitation link for " + reader.name });
      field.addEventListener("focus", () => field.select());
      const copy = el("button", { type: "button", class: "br-button primary", id: "inviteCopy", text: "Copy link", onclick: async () => {
        try { await navigator.clipboard.writeText(url); copy.textContent = "Copied"; } catch { field.focus(); field.select(); }
      } });
      // A ready-to-send message that explains the one-device rule up front,
      // so the reader opens it where they mean to read.
      const until = reader.expires_at ? " It works until " + dateOnly(reader.expires_at) + "." : "";
      const scope = reader.chapter_limit ? (reader.chapter_limit === 1 ? "the first chapter" : "the first " + reader.chapter_limit + " chapters") : "the manuscript";
      const letter = "Hi " + reader.name + ",\n\nHere's your private link to read " + scope + " and tell me what you think:\n" + url + "\n\nPlease open it on the device you'll read on (phone, tablet or computer): it works on one device only, so it won't open anywhere else afterwards." + until + "\n\nYou can react or leave a note beside any paragraph with the ✎ button. Thank you for reading!";
      const copyLetter = el("button", { type: "button", class: "br-button", id: "inviteCopyMessage", text: "Copy invitation message", onclick: async () => {
        try { await navigator.clipboard.writeText(letter); copyLetter.textContent = "Message copied"; } catch { copyLetter.textContent = "Couldn't copy"; }
      } });
      fresh.replaceChildren(
        el("p", {}, [el("strong", { text: "Invitation for " + reader.name + ". " }), document.createTextNode("Copy it now and send it to them yourself: for safety it's shown only once. The first device that opens it keeps it.")]),
        el("div", { class: "br-fresh-row" }, [field, copy]),
        el("div", { class: "br-fresh-row" }, [copyLetter]),
      );
      fresh.dataset.message = letter;
      fresh.hidden = false;
      promise.open = false;
      requestAnimationFrame(() => fresh.scrollIntoView({ block: "nearest", behavior: "smooth" }));
    }

    let firstRender = true;
    function render(readers) {
      roster = readers;
      // Once there are readers, the promise folds away (one click to reread).
      if (firstRender) { promise.open = !readers.length; firstRender = false; }
      list.replaceChildren();
      note.textContent = readers.length ? "" : "No readers yet. Invite someone above.";
      const allPaused = readers.length > 0 && readers.every((reader) => reader.paused);
      bulk.hidden = readers.length < 2;
      bulk.textContent = allPaused ? "Resume everyone" : "Pause everyone";
      bulk.onclick = () => setPaused("", !allPaused);
      for (const reader of readers) {
        const [text, warn] = status(reader);
        const relink = el("button", { type: "button", class: "br-button reader-relink", text: "New link", title: "Make a new link for this reader; the old one stops working", onclick: async () => {
          if (!confirm("Make a new link for " + reader.name + "? Their current link stops working at once, and the next device to open the new one keeps it.")) return;
          const response = await fetch(api("/" + reader.id + "/link"), { method: "POST" });
          if (!response.ok) { note.textContent = "The link couldn't be changed. Try again."; return; }
          const data = await response.json();
          showLink(data.reader, data.url);
          load();
        } });
        const pause = el("button", { type: "button", class: "br-button reader-pause", text: reader.paused ? "Resume" : "Pause", title: reader.paused ? "Let " + reader.name + " read again" : "Stop " + reader.name + " reading for now, without removing them", onclick: () => setPaused("/" + reader.id, !reader.paused) });
        const remove = el("button", { type: "button", class: "br-button danger reader-remove", text: "Remove", onclick: async () => {
          if (!confirm("Remove " + reader.name + "? Their link stops working at once. Their comments stay in your Notes.")) return;
          const response = await fetch(api("/" + reader.id), { method: "DELETE" });
          if (!response.ok) { note.textContent = "The reader couldn't be removed. Try again."; return; }
          fresh.hidden = true;
          load();
        } });
        list.append(el("li", { class: "br-row reader-row", "data-id": String(reader.id) }, [
          el("div", { class: "br-who" }, [el("span", { class: "br-name", text: reader.name }), el("span", { class: "br-status reader-status" + (warn ? " warn" : ""), text: text, title: reader.agreed_at ? "Agreed to keep your draft confidential on " + new Date(reader.agreed_at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : "Hasn't agreed to keep your draft confidential yet" })]),
          el("div", { class: "br-actions" }, [pause, relink, remove]),
        ]));
      }
    }

    async function setPaused(suffix, paused) {
      const response = await fetch(api(suffix), { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ paused }) });
      if (!response.ok) { note.textContent = "That didn't go through. Try again."; return; }
      await load();
    }
    async function load() {
      try {
        const response = await fetch(api());
        if (!response.ok) throw new Error("failed");
        render((await response.json()).readers);
      } catch {
        note.textContent = "Readers couldn't be loaded. Check your connection and try again.";
      }
    }

    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (!name.value.trim()) { name.focus(); note.textContent = "Give the reader a name, so you know whose feedback is whose."; return; }
      invite.disabled = true;
      try {
        if (typeof window.saveProject === "function") await window.saveProject();
        const response = await fetch(api(), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: name.value.trim(), days: Number(days.value), chapters: Number(chapters.value) }) });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data.error || "The invitation couldn't be made. Try again.");
        showLink(data.reader, data.url);
        name.value = "";
        await load();
      } catch (error) {
        note.textContent = error.message;
      } finally {
        invite.disabled = false;
      }
    });
    load();
    return { reload: load };
  }
  window.mmBetaReaders = { mount, trace };
})();
