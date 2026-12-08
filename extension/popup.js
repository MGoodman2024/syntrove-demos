const m = document.getElementById("m");
const send = (msg) => chrome.runtime.sendMessage(msg);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const SIZES = [["", "Keep current window size"], ["1280x720", "1280 × 720"], ["1440x900", "1440 × 900 (recommended)"], ["1600x900", "1600 × 900"], ["1920x1080", "1920 × 1080"]];

async function activeTab() { const [t] = await chrome.tabs.query({ active: true, currentWindow: true }); return t; }

async function render(err = "") {
  const s = await send({ type: "status" });
  if (s.recording) {
    m.innerHTML = `<div class="status"><span class="dot"></span>Recording · ${s.count} screen${s.count === 1 ? "" : "s"}</div>
      <p class="hint">Click through ${esc(s.title || "the page")} as normal. Each click saves the screen as it was, with a hotspot where you clicked.</p>
      <button id="cap">Capture this screen <kbd>Alt+Shift+S</kbd></button>
      <button class="pri" id="stop">Stop and build demo</button>
      <p class="err">${esc(err)}</p>`;
    document.getElementById("cap").onclick = async () => { const r = await send({ type: "captureNow" }); render(r.ok ? "" : "Switch to the recorded tab to capture it."); };
    document.getElementById("stop").onclick = async () => { await send({ type: "stop" }); window.close(); };
    return;
  }
  m.innerHTML = `${s.count ? `<p class="hint"><b>${s.count} screen${s.count === 1 ? "" : "s"}</b> waiting to be added to a demo.</p>
      <div class="row"><button class="pri" id="open">Open in Syntrove Demos</button></div>
      <button id="discard">Discard them</button><hr style="border:0;border-top:1px solid #e4e3ec;width:100%;margin:2px 0">` : ""}
    <div><label for="size">Set dimensions</label><select id="size">${SIZES.map(([v, l]) => `<option value="${v}">${l}</option>`).join("")}</select></div>
    <button class="rec" id="start">● Record new demo</button>
    <p class="hint">When you stop, choose to start a new demo or add the screens to an existing one. Then add text, buttons and paths in the editor.</p>
    <p class="err">${esc(err)}</p>`;
  document.getElementById("start").onclick = async () => {
    const tab = await activeTab();
    const size = document.getElementById("size").value;
    if (size) { const [w, h] = size.split("x").map(Number); const r = await send({ type: "setSize", tabId: tab.id, w, h }); if (r.error) return render(r.error); }
    const r = await send({ type: "start", tabId: tab.id });
    if (r.error) return render(r.error);
    window.close();
  };
  const open = document.getElementById("open");
  if (open) open.onclick = async () => { await send({ type: "openApp" }); window.close(); };
  const dis = document.getElementById("discard");
  if (dis) dis.onclick = async () => { if (confirm("Discard the captured screens?")) { await send({ type: "discard" }); render(); } };
}
render();
