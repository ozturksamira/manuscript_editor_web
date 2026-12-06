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
.br-promise ul{margin:6px 0 0;padding-left:18px}
.br-form{display:flex;gap:8px;flex-wrap:wrap}
.br-form input,.br-form select{border:1px solid var(--line,#e3d9cf);border-radius:999px;background:var(--pearl,#f7f5f2);color:var(--burgundy,#4a2c24);padding:9px 14px;font:14px system-ui,sans-serif;min-width:0}
.br-form input{flex:1 1 200px}
.br-button{border:1px solid var(--line,#e3d9cf);background:var(--pearl,#f7f5f2);color:var(--burgundy,#4a2c24);border-radius:999px;padding:8px 14px;font:700 12px system-ui,sans-serif;cursor:pointer;white-space:nowrap}
.br-button.primary{background:var(--umber,#7b5c4b);border-color:var(--umber,#7b5c4b);color:var(--pearl,#f7f5f2)}
.br-button.danger{color:#9b2c2c}
.br-fresh{display:grid;gap:8px;padding:12px 14px;border:1.5px solid var(--umber,#7b5c4b);border-radius:14px;background:var(--pearl,#f7f5f2)}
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
    const parts = [];
    if (!reader.claimed) parts.push("Not opened yet");
    else parts.push("Reading on one device" + (reader.last_seen_at ? " · last seen " + ago(reader.last_seen_at) : ""));
    const p = reader.progress;
    if (p && p.finished) parts.push("finished");
    else if (p && p.chapters) parts.push("chapter " + Math.max(1, p.furthest) + " of " + p.chapters);
    if (reader.expires_at) parts.push("until " + dateOnly(reader.expires_at));
    return [parts.join(" · "), false];
  }

  function mount(container, projectId) {
    const api = (suffix = "") => "/api/projects/" + encodeURIComponent(projectId) + "/readers" + suffix;
    const root = el("div", { class: "br", id: "betaReaders" });
    const promise = el("div", { class: "br-promise" }, [
      el("strong", { text: "Private by design. " }),
      document.createTextNode("Each reader gets their own invitation:"),
      el("ul", {}, [
        el("li", { text: "it opens on one device only, so a forwarded link is useless to anyone else;" }),
        el("li", { text: "copying, printing, saving and right-click are turned off, and the text hides when the window loses focus;" }),
        el("li", { text: "every page carries the reader's name and a trace code, so a leaked screenshot shows whose copy it was;" }),
        el("li", { text: "you can end it any time, or let it expire. Links are stored only as fingerprints, so even we can't read them back." }),
      ]),
    ]);
    const name = el("input", { id: "readerName", type: "text", maxlength: "60", placeholder: "Reader's name, e.g. Priya", "aria-label": "Reader's name", autocomplete: "off" });
    const days = el("select", { id: "readerDays", "aria-label": "Invitation length" }, [["7", "For 7 days"], ["30", "For 30 days"], ["90", "For 90 days"], ["0", "No end date"]].map(([value, label]) => el("option", { value, text: label })));
    days.value = "30";
    const invite = el("button", { type: "submit", class: "br-button primary", id: "readerInvite", text: "Invite reader" });
    const form = el("form", { class: "br-form" }, [name, days, invite]);
    const fresh = el("div", { class: "br-fresh", id: "inviteFresh", hidden: "" });
    const note = el("p", { class: "br-empty", id: "readersNote", "aria-live": "polite" });
    const list = el("ul", { class: "br-list", id: "readerList" });
    root.append(promise, form, fresh, note, list);
    container.replaceChildren(root);

    function showLink(reader, url) {
      const field = el("input", { id: "inviteUrl", type: "text", readonly: "", value: url, "aria-label": "Invitation link for " + reader.name });
      field.addEventListener("focus", () => field.select());
      const copy = el("button", { type: "button", class: "br-button primary", id: "inviteCopy", text: "Copy link", onclick: async () => {
        try { await navigator.clipboard.writeText(url); copy.textContent = "Copied"; } catch { field.focus(); field.select(); }
      } });
      fresh.replaceChildren(
        el("p", {}, [el("strong", { text: "Invitation for " + reader.name + ". " }), document.createTextNode("Copy it now and send it to them yourself: for safety it's shown only once. The first device that opens it keeps it.")]),
        el("div", { class: "br-fresh-row" }, [field, copy]),
      );
      fresh.hidden = false;
    }

    function render(readers) {
      list.replaceChildren();
      note.textContent = readers.length ? "" : "No readers yet. Invite someone above.";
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
        const remove = el("button", { type: "button", class: "br-button danger reader-remove", text: "Remove", onclick: async () => {
          if (!confirm("Remove " + reader.name + "? Their link stops working at once. Their comments stay in your Notes.")) return;
          const response = await fetch(api("/" + reader.id), { method: "DELETE" });
          if (!response.ok) { note.textContent = "The reader couldn't be removed. Try again."; return; }
          fresh.hidden = true;
          load();
        } });
        list.append(el("li", { class: "br-row reader-row", "data-id": String(reader.id) }, [
          el("div", { class: "br-who" }, [el("span", { class: "br-name", text: reader.name }), el("span", { class: "br-status reader-status" + (warn ? " warn" : ""), text: text })]),
          el("div", { class: "br-actions" }, [relink, remove]),
        ]));
      }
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
        const response = await fetch(api(), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: name.value.trim(), days: Number(days.value) }) });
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
  window.mmBetaReaders = { mount };
})();
