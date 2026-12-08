// Injected into the tab being recorded. Reports clicks (with where they landed) and moments when the
// screen has settled, so the background worker can keep a fresh "before the click" screenshot.
(() => {
  if (window.__syntroveRecorder) return;
  window.__syntroveRecorder = true;

  const send = (msg) => { try { chrome.runtime.sendMessage(msg); } catch (e) { /* extension reloaded */ } };

  // A short, human label for what was clicked: button text, link text, aria-label, placeholder…
  function labelFor(el) {
    const t = el.closest('button, a, [role="button"], [role="tab"], [role="menuitem"], [role="option"], label, input, select, textarea, summary, li, td') || el;
    if (t.tagName === "INPUT" && /^(password|hidden)$/i.test(t.type)) return "";
    const pick = [t.getAttribute("aria-label"), t.getAttribute("title"), t.innerText, t.value && t.type !== "text" ? t.value : "", t.getAttribute("placeholder"), t.getAttribute("alt")]
      .map((s) => String(s || "").replace(/\s+/g, " ").trim()).find(Boolean) || "";
    return pick.length > 60 ? pick.slice(0, 57) + "…" : pick;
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

  // The screen settles after scrolling, typing, hovering a menu, or a page change: refresh the snapshot.
  let t;
  const settle = (ms) => { clearTimeout(t); t = setTimeout(() => send({ type: "settled" }), ms); };
  addEventListener("scroll", () => settle(450), { passive: true, capture: true });
  addEventListener("input", () => settle(600), true);
  addEventListener("pointermove", () => settle(500), { passive: true });
  addEventListener("keyup", (e) => { if (e.key === "Escape" || e.key === "Enter" || e.key === "Tab") settle(500); }, true);
  settle(400);
})();
