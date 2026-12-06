// Magnolia Margin: keep the browser's saved details (emails, passwords,
// addresses) out of the app's own boxes: search, find, filters, notes.
// Only fields that ask for it (autocomplete="username", "current-password",
// "name"…) are left to the browser.
(() => {
  const SKIP_TYPES = new Set(["password", "email", "file", "checkbox", "radio", "range", "hidden", "submit", "button", "color", "date"]);
  const quiet = (field) => {
    if (field.dataset.autofill === "allow") return;
    if (field.tagName === "INPUT" && SKIP_TYPES.has((field.type || "").toLowerCase())) return;
    const wanted = (field.getAttribute("autocomplete") || "").toLowerCase();
    if (wanted && wanted !== "off" && wanted !== "on") return;
    field.setAttribute("autocomplete", "off");
    // Password managers that ignore autocomplete="off" read these.
    field.setAttribute("data-lpignore", "true");
    field.setAttribute("data-1p-ignore", "");
    field.setAttribute("data-bwignore", "");
    field.setAttribute("data-form-type", "other");
  };
  const sweep = (root) => {
    if (root.matches && root.matches("input, textarea")) quiet(root);
    if (root.querySelectorAll) root.querySelectorAll("input, textarea").forEach(quiet);
  };
  const start = () => {
    sweep(document);
    new MutationObserver((records) => {
      for (const record of records) for (const node of record.addedNodes) if (node.nodeType === 1) sweep(node);
    }).observe(document.documentElement, { childList: true, subtree: true });
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
})();
