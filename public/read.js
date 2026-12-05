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
    reader.replaceChildren(cover, book, end);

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

    // Reading progress, and the place to come back to.
    const progress = document.getElementById("progress");
    let saveTimer = 0;
    const onScroll = () => {
      const max = document.documentElement.scrollHeight - innerHeight;
      const share = max > 0 ? Math.min(1, scrollY / max) : 1;
      progress.style.width = (share * 100).toFixed(1) + "%";
      clearTimeout(saveTimer);
      saveTimer = setTimeout(() => store.set(placeKey, share), 300);
    };
    addEventListener("scroll", onScroll, { passive: true });
    const saved = Number(store.get(placeKey, 0)) || 0;
    if (saved > 0.01) {
      requestAnimationFrame(() => {
        scrollTo(0, saved * (document.documentElement.scrollHeight - innerHeight));
        onScroll();
      });
    } else onScroll();
  }
  load();
})();
