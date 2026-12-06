// Magnolia Margin account menu: one round button in the top bar (the
// account's initial) that opens the email, Settings, projects, beta readers
// and Log out. It takes over the page's existing #accountEmail, Settings and
// Log out controls, so their handlers stay as they are.
(() => {
  const account = document.querySelector(".topbar .account");
  if (!account || document.getElementById("accountButton")) return;
  const style = document.createElement("style");
  style.textContent = `
.account-menu-wrap{position:relative}
.account-button{display:inline-flex;align-items:center;gap:5px;height:34px;padding:0 9px 0 3px;border:1px solid var(--line,#e3d9cf);border-radius:999px;background:transparent;color:var(--burgundy,#4e3a2f);cursor:pointer;font:700 11px system-ui,sans-serif}
.account-button:hover,.account-button[aria-expanded="true"]{background:var(--platinum,#efe8e2)}
.account-initial{display:grid;place-items:center;width:26px;height:26px;border-radius:50%;background:var(--umber,#7b5c4b);color:var(--pearl,#f7f5f2);font:700 12px system-ui,sans-serif;text-transform:uppercase}
.account-menu{position:absolute;right:0;top:calc(100% + 8px);z-index:80;min-width:230px;max-width:min(300px,calc(100vw - 20px));padding:6px;border:1px solid var(--tuscany,#d9c3b0);border-radius:14px;background:var(--pearl,#f7f5f2);box-shadow:0 18px 50px rgba(23,20,17,.2);text-align:left}
.account-menu[hidden]{display:none}
.account-menu .account-menu-email{display:block!important;max-width:none;padding:8px 10px 9px;margin-bottom:4px;border-bottom:1px solid var(--line,#e3d9cf);color:var(--umber,#7b5c4b);font:12px system-ui,sans-serif;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.account-menu .account-item{display:block;width:100%;margin:0;padding:9px 10px;border:0;border-radius:9px;background:transparent;color:var(--burgundy,#4e3a2f);font:600 13px system-ui,sans-serif;text-align:left;text-decoration:none;cursor:pointer;white-space:nowrap}
.account-menu .account-item:hover,.account-menu .account-item:focus-visible{background:var(--platinum,#efe8e2);outline:none}
.account-menu .account-item.logout{margin-top:4px;border-top:1px solid var(--line,#e3d9cf);border-radius:0 0 9px 9px}
body.theme-night .account-menu{background:#221c18;border-color:#4a3c34}
body.theme-night .account-menu .account-item{color:#efe3d6}
body.theme-night .account-menu .account-item:hover{background:#2f2722}
body.theme-night .account-button{color:#efe3d6;border-color:rgba(239,227,214,.25)}
.acct-backdrop{position:fixed;inset:0;z-index:120;display:flex;align-items:center;justify-content:center;padding:20px;background:rgba(23,20,17,.35)}
.acct-backdrop[hidden]{display:none}
.acct-modal{width:min(430px,100%);background:var(--pearl,#f7f5f2);border:1px solid var(--tuscany,#d9c3b0);border-radius:22px;padding:24px;box-shadow:0 25px 80px rgba(23,20,17,.25);text-align:left;font:14px/1.6 system-ui,sans-serif}
.acct-modal h2{margin:0;color:var(--burgundy,#4e3a2f);font:600 1.6rem "Playfair Display",Georgia,serif}
.acct-modal p{font-size:13px;color:var(--umber,#7b5c4b)}
.acct-modal input{display:block;width:100%;box-sizing:border-box;border:1px solid var(--line,#e3d9cf);background:#fff;border-radius:11px;padding:11px;margin-top:7px}
.acct-delete{margin-top:18px;padding-top:16px;border-top:1px solid var(--line,#e3d9cf)}
.acct-error{min-height:18px;color:#8f3329;font:11px system-ui,sans-serif}
.acct-actions{display:flex;justify-content:flex-end;gap:7px;margin-top:14px}
.acct-actions button{border:1px solid var(--line,#e3d9cf);background:transparent;border-radius:999px;color:var(--burgundy,#4e3a2f);padding:9px 13px;cursor:pointer}
.acct-actions .danger{background:#6d3428;border-color:#6d3428;color:#f7f5f2;font-weight:700}
.acct-sessions{margin-top:16px;padding-top:14px;border-top:1px solid var(--line,#e3d9cf)}
.acct-sessions p{margin:6px 0 10px;font-size:13px;line-height:1.6;color:var(--umber,#7b5c4b)}
.acct-sessions button{border:1px solid var(--line,#e3d9cf);background:transparent;border-radius:999px;color:var(--burgundy,#4e3a2f);padding:9px 14px;font:700 12px system-ui,sans-serif;cursor:pointer}
.acct-sessions .acct-sessions-status{min-height:1.2em;margin:8px 0 0}
body.theme-night .acct-modal{background:#221c18;border-color:#4a3c34}
body.theme-night .acct-modal h2{color:#efe3d6}`;
  document.head.append(style);

  const email = document.getElementById("accountEmail");
  const settings = account.querySelector(".settings-button");
  const logout = account.querySelector(".logout");
  const wrap = document.createElement("div");
  wrap.className = "account-menu-wrap";
  const button = document.createElement("button");
  button.type = "button";
  button.className = "account-button";
  button.id = "accountButton";
  button.setAttribute("aria-haspopup", "true");
  button.setAttribute("aria-expanded", "false");
  button.setAttribute("aria-controls", "accountMenu");
  button.setAttribute("aria-label", "Account menu");
  const initial = document.createElement("b");
  initial.className = "account-initial";
  initial.textContent = "·";
  button.append(initial, document.createTextNode("▾"));
  const menu = document.createElement("div");
  menu.className = "account-menu";
  menu.id = "accountMenu";
  menu.setAttribute("role", "menu");
  menu.hidden = true;

  if (email) { email.classList.add("account-menu-email"); menu.append(email); }
  const item = (node) => { node.classList.add("account-item"); node.setAttribute("role", "menuitem"); menu.append(node); return node; };
  const link = (href, text) => { const a = document.createElement("a"); a.href = href; a.textContent = text; return item(a); };
  if (settings) item(settings);
  else {
    // Pages without their own Settings (the projects page) get the same
    // account dialog, built here.
    const button = document.createElement("button");
    button.type = "button";
    button.className = "settings-button";
    button.textContent = "Settings";
    button.addEventListener("click", () => openAccountSettings());
    item(button);
  }
  if (!/^\/projects/.test(location.pathname)) link("/projects/", "All projects");
  const readersLink = link("/projects/?tab=readers", "Beta readers");
  // From the editor, open the tab on the project being edited.
  readersLink.addEventListener("click", () => {
    try {
      // eslint-disable-next-line no-undef
      if (typeof activeProjectId !== "undefined" && activeProjectId) readersLink.href = "/projects/?tab=readers&project=" + encodeURIComponent(activeProjectId);
    } catch {}
  });
  if (logout) item(logout);
  const stack = account.querySelector(".account-stack");
  if (stack && !stack.children.length) stack.remove();
  wrap.append(button, menu);
  account.append(wrap);

  let settingsDialog = null;
  function openAccountSettings() {
    if (!settingsDialog) {
      settingsDialog = document.createElement("div");
      settingsDialog.className = "acct-backdrop";
      settingsDialog.id = "settingsBackdrop";
      settingsDialog.innerHTML = '<section class="acct-modal" role="dialog" aria-modal="true" aria-labelledby="acctTitle"><h2 id="acctTitle">Account settings</h2><p class="acct-email"></p><p>Your manuscripts are private to this account. Beta readers see only what you invite them to, on one device each.</p><div class="acct-delete"><strong>Delete account permanently</strong><p>Enter your current password and type DELETE to confirm. Every project, note and reader invitation goes too. This cannot be undone.</p><form class="acct-delete-form" autocomplete="on"><input type="email" class="acct-username" name="username" autocomplete="username" hidden readonly aria-hidden="true" tabindex="-1"><input id="deletePassword" name="password" type="password" autocomplete="current-password" placeholder="Current password"><input id="deleteConfirmation" type="text" autocomplete="off" placeholder="Type DELETE"></form><div class="acct-error" id="settingsError" role="alert"></div><div class="acct-actions"><button type="button" class="acct-cancel">Cancel</button><button type="button" class="danger acct-go">Delete account</button></div></div></section>';
      document.body.append(settingsDialog);
      const closeDialog = () => { settingsDialog.hidden = true; settingsDialog.querySelectorAll("input").forEach((field) => { field.value = ""; }); button.focus(); };
      settingsDialog.addEventListener("click", (event) => { if (event.target === settingsDialog) closeDialog(); });
      settingsDialog.addEventListener("keydown", (event) => { if (event.key === "Escape") closeDialog(); });
      settingsDialog.querySelector(".acct-cancel").addEventListener("click", closeDialog);
      settingsDialog.querySelector(".acct-go").addEventListener("click", async () => {
        const error = settingsDialog.querySelector("#settingsError");
        const password = settingsDialog.querySelector("#deletePassword").value;
        const confirmation = settingsDialog.querySelector("#deleteConfirmation").value.trim();
        error.textContent = "";
        if (!password || confirmation !== "DELETE") { error.textContent = "Enter your password and type DELETE exactly."; return; }
        if (!window.confirm("Permanently delete this account and every project?")) return;
        const response = await fetch("/api/account/delete", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ password, confirmation }) });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) { error.textContent = data.error || "Account deletion failed."; return; }
        sessionStorage.removeItem("mm_session_token");
        location.href = "/";
      });
    }
    addSessionsBlock(settingsDialog);
    settingsDialog.querySelector(".acct-username").value = email ? email.textContent.trim() : "";
    settingsDialog.querySelector(".acct-delete-form").onsubmit = (event) => { event.preventDefault(); settingsDialog.querySelector(".acct-go").click(); };
    settingsDialog.querySelector(".acct-email").textContent = email && email.textContent.trim() ? "Signed in as " + email.textContent.trim() + "." : "";
    settingsDialog.hidden = false;
    settingsDialog.querySelector("#deletePassword").focus();
  }

  // "Sign out everywhere else", added to whichever Settings dialog the page has.
  function addSessionsBlock(dialog) {
    const modal = dialog && dialog.querySelector("section");
    if (!modal || modal.querySelector(".acct-sessions")) return;
    const block = document.createElement("div");
    block.className = "acct-sessions";
    block.innerHTML = '<strong>Signed in somewhere you shouldn\'t be?</strong><p>Sign out of every other browser and device at once. You stay signed in here.</p><button type="button" id="signOutOthers">Sign out everywhere else</button><p class="acct-sessions-status" id="signOutOthersStatus" role="status"></p>';
    const deleteBox = modal.querySelector(".delete-box, .acct-delete");
    modal.insertBefore(block, deleteBox || null);
    const go = block.querySelector("#signOutOthers");
    const status = block.querySelector("#signOutOthersStatus");
    go.addEventListener("click", async () => {
      go.disabled = true;
      status.textContent = "";
      try {
        const response = await fetch("/api/account/sign-out-others", { method: "POST", credentials: "include" });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data.error || "That didn't go through. Try again.");
        if (data.token && sessionStorage.getItem("mm_session_token")) sessionStorage.setItem("mm_session_token", data.token);
        status.textContent = "Done. Every other browser and device has been signed out.";
      } catch (error) {
        status.textContent = error.message;
      } finally {
        go.disabled = false;
      }
    });
  }
  addSessionsBlock(document.getElementById("settingsBackdrop"));

  const showInitial = () => { const text = (email && email.textContent.trim()) || ""; initial.textContent = text ? text[0] : "·"; button.title = text || "Account"; };
  showInitial();
  if (email) new MutationObserver(showInitial).observe(email, { childList: true, characterData: true, subtree: true });

  const items = () => Array.from(menu.querySelectorAll(".account-item"));
  const close = (focusButton) => {
    if (menu.hidden) return;
    menu.hidden = true;
    button.setAttribute("aria-expanded", "false");
    if (focusButton) button.focus();
  };
  const open = () => {
    menu.hidden = false;
    button.setAttribute("aria-expanded", "true");
    const first = items()[0];
    if (first) first.focus();
  };
  button.addEventListener("click", () => (menu.hidden ? open() : close(false)));
  menu.addEventListener("click", (event) => { if (event.target.closest(".account-item")) close(false); });
  document.addEventListener("click", (event) => { if (!wrap.contains(event.target)) close(false); });
  menu.addEventListener("keydown", (event) => {
    const list = items();
    const at = list.indexOf(document.activeElement);
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(true); }
    else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const next = (at + (event.key === "ArrowDown" ? 1 : -1) + list.length) % list.length;
      list[next].focus();
    } else if (event.key === "Tab") close(false);
  });
})();
