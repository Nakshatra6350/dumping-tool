// Runs before the page is drawn.
//
// 1. Takes over the theme and language chosen on another Vyron address. The
//    front page and every workspace are separate addresses, and a browser
//    keeps preferences per address, so a link from one to another carries
//    them in the part after "#" (which is never sent to a server):
//
//        https://acme.vyrondb.dev/#theme=light&lang=hi
//
//    They are saved for this address and removed from the address bar.
//    See goTo() in src/app/place.tsx for the sending side.
//
// 2. Applies the theme, to avoid a flash of the wrong one.
(function () {
  var theme = "";
  var carried = new URLSearchParams(location.hash.slice(1));
  var carriedTheme = carried.get("theme");
  var carriedLanguage = carried.get("lang");
  if (carriedTheme === "light" || carriedTheme === "dark") theme = carriedTheme;

  try {
    if (theme) localStorage.setItem("vyron-theme", theme);
    if (carriedLanguage && /^[a-z]{2}$/.test(carriedLanguage)) {
      localStorage.setItem("vyron-locale", carriedLanguage);
    }
    theme = theme || localStorage.getItem("vyron-theme") || "";
  } catch {
    // Storage is blocked (some private modes): a carried theme still applies to this page.
  }

  if (carriedTheme !== null || carriedLanguage !== null) {
    history.replaceState(null, "", location.pathname + location.search);
  }
  if (!theme) theme = matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
  document.documentElement.setAttribute("data-theme", theme);
})();
