(function () {
  var KEY = "kage-theme";
  function saved() { try { return localStorage.getItem(KEY); } catch (e) { return null; } }
  function store(v) { try { localStorage.setItem(KEY, v); } catch (e) {} }
  var t = saved() || (window.matchMedia && matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
  document.documentElement.setAttribute("data-theme", t);
  document.addEventListener("DOMContentLoaded", function () {
    var chips = document.querySelector(".chips");
    if (!chips) return;
    var b = document.createElement("button");
    b.className = "theme-btn";
    function label() { b.textContent = document.documentElement.getAttribute("data-theme") === "dark" ? "☀ LIGHT" : "◐ DARK"; }
    label();
    b.onclick = function () {
      var n = document.documentElement.getAttribute("data-theme") === "dark" ? "light" : "dark";
      document.documentElement.setAttribute("data-theme", n);
      store(n);
      label();
    };
    chips.appendChild(b);
  });
})();
