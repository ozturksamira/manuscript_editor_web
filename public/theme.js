// Shared day/night theme for the pages outside the editor.
// The editor stores the choice under "mm.theme"; every page reads the same key.
(function () {
  function stored() {
    try { return localStorage.getItem("mm.theme"); } catch { return null; }
  }
  function apply(night) {
    document.body.classList.toggle("theme-night", night);
    document.querySelectorAll("[data-theme-toggle]").forEach(function (button) {
      button.setAttribute("aria-pressed", String(night));
      button.setAttribute("aria-label", night ? "Switch to day theme" : "Switch to night theme");
      button.title = night ? "Day theme" : "Night theme";
      button.textContent = night ? "☀" : "☾";
    });
  }
  apply(stored() === "night");
  document.addEventListener("DOMContentLoaded", function () { apply(stored() === "night"); });
  document.addEventListener("click", function (event) {
    const button = event.target.closest("[data-theme-toggle]");
    if (!button) return;
    const night = !document.body.classList.contains("theme-night");
    try { localStorage.setItem("mm.theme", night ? "night" : "day"); } catch {}
    apply(night);
  });
  window.addEventListener("storage", function (event) {
    if (event.key === "mm.theme") apply(event.newValue === "night");
  });
})();
