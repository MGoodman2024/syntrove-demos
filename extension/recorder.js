// Injected into the tab being recorded. Reports clicks (with where they landed) and moments when the
// screen has settled, so the background worker can keep a fresh "before the click" screenshot.
(() => {
  if (window.__syntroveRecorder) return;
  window.__syntroveRecorder = true;

  const send = (msg) => { try { chrome.runtime.sendMessage(msg); } catch (e) { /* extension reloaded */ } };

  // A short label for what was clicked. Prefers the exact thing under the pointer (a tab, a name in a list)
  // over a big container, and never uses long blocks of text.
  const clean = (v) => String(v || "").replace(/\s+/g, " ").trim();
  const short = (v) => { const t = clean(v); return t && t.length <= 40 ? t : ""; };
  function labelFor(el) {
    const hit = el.closest('button, a, [role="button"], [role="tab"], [role="menuitem"], [role="option"], [role="link"], label, input, select, textarea, summary') || null;
    if (hit && hit.tagName === "INPUT" && /^(password|hidden)$/i.test(hit.type)) return "";
    const tries = [
      hit && hit.getAttribute("aria-label"), hit && hit.getAttribute("title"),
      short(el.innerText || el.textContent),                 // the exact element under the pointer
      hit && short(hit.innerText),                           // the button/link/tab it belongs to
      hit && hit.getAttribute("placeholder"),
      hit && hit.value && hit.type !== "text" ? hit.value : "",
      el.getAttribute && (el.getAttribute("aria-label") || el.getAttribute("title") || el.getAttribute("alt")),
    ];
    for (const t of tries) { const v = short(t); if (v) return v; }
    return "";
  }

  // pointerdown fires before the page reacts, so the background uses its last settled screenshot
  // (the screen as it was) and pins the hotspot where you pressed.
  addEventListener("pointerdown", (e) => {
    if (!e.isTrusted || e.button !== 0) return;
    send({
      type: "click",
      x: (e.clientX / innerWidth) * 100,
      y: (e.clientY / innerHeight) * 100,
      label: labelFor(e.target),
      title: document.title,
      url: location.origin + location.pathname,
    });
  }, true);

  // Keep the background's "before" screenshot fresh: at most every ~0.6 s while things move,
  // and say right away when the view scrolls, so an out-of-date snapshot is never used.
  let pending = false, lastSent = 0;
  const settle = (min = 250) => {
    if (pending) return;
    pending = true;
    setTimeout(() => { pending = false; lastSent = Date.now(); send({ type: "settled" }); }, Math.max(min, 600 - (Date.now() - lastSent)));
  };
  let scrollTold = 0;
  addEventListener("scroll", () => {
    if (Date.now() - scrollTold > 150) { scrollTold = Date.now(); send({ type: "scrolled" }); }
    settle(200);
  }, { passive: true, capture: true });
  addEventListener("wheel", () => { if (Date.now() - scrollTold > 150) { scrollTold = Date.now(); send({ type: "scrolled" }); } }, { passive: true, capture: true });
  addEventListener("input", () => settle(), true);
  addEventListener("pointermove", () => settle(), { passive: true });
  addEventListener("keyup", (e) => { if (["Escape", "Enter", "Tab", "ArrowDown", "ArrowUp", "PageDown", "PageUp", "End", "Home"].includes(e.key)) settle(); }, true);
  settle(300);
})();
