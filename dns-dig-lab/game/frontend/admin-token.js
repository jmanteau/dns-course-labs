"use strict";
// The teacher's admin token: typed once in the page's form (or given as #token=… in the URL, never sent to the
// server), then kept in this browser, so every admin tab and every link opened from one shares it.
// Nothing here prompts: a page without a token shows its form and does not call the admin API.
const AdminToken = (() => {
  const KEY = "dq-admin";
  const listeners = [];

  function get() {
    try { return localStorage.getItem(KEY) || ""; } catch (e) { return ""; }  // storage blocked
  }

  function set(t) {
    t = (t || "").trim();
    try { if (t) localStorage.setItem(KEY, t); else localStorage.removeItem(KEY); } catch (e) { /* storage blocked */ }
    listeners.forEach((cb) => cb(t));
  }

  // a token entered or cleared in another tab
  window.addEventListener("storage", (ev) => {
    if (ev.key === KEY) listeners.forEach((cb) => cb(ev.newValue || ""));
  });

  const fromHash = new URLSearchParams(location.hash.slice(1)).get("token");
  if (fromHash) {
    set(fromHash);
    history.replaceState(null, "", location.pathname + location.search);
  }

  return { get, set, clear: () => set(""), onChange: (cb) => listeners.push(cb) };
})();
