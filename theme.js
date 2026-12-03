// الوضع الليلي: الافتراضي يتبع إعداد الموبايل، واختيارك بيتحفظ.
(function () {
  var KEY = "shokr_theme"; // "dark" | "light" | (فاضي = تلقائي)
  var root = document.documentElement;
  var saved = null;
  try { saved = localStorage.getItem(KEY); } catch (e) {}
  if (saved === "dark" || saved === "light") root.setAttribute("data-theme", saved);
  function isDark() {
    var t = root.getAttribute("data-theme");
    return t ? t === "dark" : true;
  }
  function paint() {
    var b = document.getElementById("themeBtn");
    if (b) b.textContent = isDark() ? "☀ نهاري" : "☾ ليلي";
    var m = document.querySelector('meta[name="theme-color"]');
    if (m) m.setAttribute("content", isDark() ? "#12101f" : "#7c3aed");
  }
  document.addEventListener("DOMContentLoaded", function () {
    paint();
    var b = document.getElementById("themeBtn");
    if (b) b.addEventListener("click", function () {
      var next = isDark() ? "light" : "dark";
      root.setAttribute("data-theme", next);
      try { localStorage.setItem(KEY, next); } catch (e) {}
      paint();
    });
    if (window.matchMedia) matchMedia("(prefers-color-scheme: dark)").addEventListener("change", paint);
  });
})();
