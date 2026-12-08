// Runs only on demo.syntrove.com. When the app opens with ?capture=1 and says it's ready,
// hand it the recorded screens, then clear them once it confirms it has them.
(() => {
  if (new URLSearchParams(location.search).get("capture") !== "1") return;
  window.addEventListener("message", async (e) => {
    if (e.source !== window || !e.data || typeof e.data.type !== "string") return;
    if (e.data.type === "syntrove-capture-ready") {
      const { frames = [] } = await chrome.storage.local.get("frames");
      window.postMessage({ type: "syntrove-capture", frames }, location.origin);
    }
    if (e.data.type === "syntrove-capture-received") {
      await chrome.storage.local.set({ frames: [] });
      chrome.runtime.sendMessage({ type: "status" }).catch(() => {});
    }
  });
})();
