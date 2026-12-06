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
body.theme-night .account-button{color:#efe3d6;border-color:rgba(239,227,214,.25)}`;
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
  if (!/^\/projects/.test(location.pathname)) link("/projects/", "All projects");
  link("/projects/?tab=readers", "Beta readers");
  if (logout) item(logout);
  const stack = account.querySelector(".account-stack");
  if (stack && !stack.children.length) stack.remove();
  wrap.append(button, menu);
  account.append(wrap);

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
