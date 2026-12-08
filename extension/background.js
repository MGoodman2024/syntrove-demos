// Syntrove Demo Recorder: keeps a fresh screenshot of the tab being recorded, and on each click saves
// the screen as it was just before the click, with the click position for a hotspot.
const APP_URL = "https://demo.syntrove.com";
const MIN_GAP = 550; // Chrome allows ~2 screenshots a second

const get = async (k, area = chrome.storage.local) => (await area.get(k))[k];
const set = (k, v, area = chrome.storage.local) => area.set({ [k]: v });

async function rec() { return get("rec"); }
async function frames() { return (await get("frames")) || []; }
async function badge() {
  const r = await rec(), n = (await frames()).length;
  chrome.action.setBadgeBackgroundColor({ color: r ? "#d93636" : "#2b2580" });
  chrome.action.setBadgeText({ text: r ? String(n || "REC") : n ? String(n) : "" });
}

// One screenshot at a time, spaced out, only while the recorded tab is the visible one.
let queue = Promise.resolve();
function shoot() {
  const job = queue.then(async () => {
    const r = await rec();
    if (!r) return null;
    let tab;
    try { tab = await chrome.tabs.get(r.tabId); } catch { return null; }
    if (!tab.active) return null;
    const last = (await get("lastShot", chrome.storage.session)) || 0;
    const wait = MIN_GAP - (Date.now() - last);
    if (wait > 0) await new Promise((res) => setTimeout(res, wait));
    try {
      const img = await chrome.tabs.captureVisibleTab(tab.windowId, { format: "jpeg", quality: 88 });
      await set("lastShot", Date.now(), chrome.storage.session);
      return { img, title: tab.title || "", url: tab.url || "" };
    } catch { return null; }
  });
  queue = job.catch(() => null);
  return job;
}

async function refreshLatest() {
  const s = await shoot();
  if (s) await set("latest", { ...s, at: Date.now() }, chrome.storage.session);
}

async function addFrame(f) {
  const list = await frames();
  list.push({ ...f, at: Date.now() });
  await set("frames", list);
  badge();
}

async function inject(tabId) {
  try { await chrome.scripting.executeScript({ target: { tabId }, files: ["recorder.js"] }); return true; }
  catch { return false; }
}

async function start(tabId) {
  const tab = await chrome.tabs.get(tabId);
  if (!/^https?:/i.test(tab.url || "")) return { error: "Open the web page you want to record first. Chrome's own pages can't be recorded." };
  await set("rec", { tabId, windowId: tab.windowId, startedAt: Date.now() });
  if (!(await inject(tabId))) { await set("rec", null); return { error: "Chrome won't let the recorder run on this page." }; }
  await chrome.storage.session.remove("latest");
  await refreshLatest();
  badge();
  return { ok: true };
}

async function stop() {
  await set("rec", null);
  badge();
  const n = (await frames()).length;
  if (n) await chrome.tabs.create({ url: `${APP_URL}/?capture=1` });
  return { ok: true, count: n };
}

let lastClick = 0;
chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  (async () => {
    const r = await rec();
    if (msg.type === "click" || msg.type === "settled") {
      if (!r || sender.tab?.id !== r.tabId) return;
      if (msg.type === "settled") return refreshLatest();
      if (Date.now() - lastClick < 300) return;
      lastClick = Date.now();
      // The screen as it was just before the click; fall back to a fresh shot if there isn't one yet.
      let snap = await get("latest", chrome.storage.session);
      if (!snap || Date.now() - snap.at > 5 * 60 * 1000) snap = await shoot();
      if (snap) await addFrame({ img: snap.img, x: msg.x, y: msg.y, label: msg.label, title: msg.title || snap.title, url: msg.url });
      setTimeout(refreshLatest, 900);
      return;
    }
    // Messages from the popup
    if (msg.type === "status") {
      const n = (await frames()).length;
      let title = "";
      if (r) { try { title = (await chrome.tabs.get(r.tabId)).title || ""; } catch {} }
      return reply({ recording: !!r, count: n, title });
    }
    if (msg.type === "start") return reply(await start(msg.tabId));
    if (msg.type === "stop") return reply(await stop());
    if (msg.type === "captureNow") {
      const s = await shoot();
      if (s) await addFrame({ img: s.img, title: s.title, url: s.url });
      return reply({ ok: !!s, count: (await frames()).length });
    }
    if (msg.type === "discard") { await set("frames", []); badge(); return reply({ ok: true }); }
    if (msg.type === "openApp") { await chrome.tabs.create({ url: `${APP_URL}/?capture=1` }); return reply({ ok: true }); }
    if (msg.type === "setSize") return reply(await setSize(msg.tabId, msg.w, msg.h));
  })();
  return true; // keep the reply channel open for async answers
});

// Size the window so the page area (what gets captured) is exactly w × h.
async function setSize(tabId, w, h) {
  try {
    const tab = await chrome.tabs.get(tabId);
    const win = await chrome.windows.get(tab.windowId);
    if (win.state !== "normal") await chrome.windows.update(win.id, { state: "normal" });
    const [{ result }] = await chrome.scripting.executeScript({ target: { tabId }, func: () => [innerWidth, innerHeight] });
    const w2 = await chrome.windows.get(tab.windowId);
    await chrome.windows.update(win.id, { width: w + (w2.width - result[0]), height: h + (w2.height - result[1]) });
    return { ok: true };
  } catch (e) { return { error: "Couldn't resize this window. Try on a normal web page." }; }
}

// Keep recording across page loads in the recorded tab.
chrome.tabs.onUpdated.addListener(async (tabId, info) => {
  const r = await rec();
  if (!r || tabId !== r.tabId || info.status !== "complete") return;
  await inject(tabId);
  setTimeout(refreshLatest, 500);
});
chrome.tabs.onActivated.addListener(async ({ tabId }) => {
  const r = await rec();
  if (r && tabId === r.tabId) setTimeout(refreshLatest, 300);
});
chrome.tabs.onRemoved.addListener(async (tabId) => {
  const r = await rec();
  if (r && tabId === r.tabId) { await set("rec", null); badge(); }
});

// Alt+Shift+S: capture the current screen without a click.
chrome.commands.onCommand.addListener(async (cmd) => {
  if (cmd !== "capture-now" || !(await rec())) return;
  const s = await shoot();
  if (s) await addFrame({ img: s.img, title: s.title, url: s.url });
});

chrome.runtime.onStartup.addListener(badge);
chrome.runtime.onInstalled.addListener(badge);
chrome.storage.onChanged.addListener((ch, area) => { if (area === "local" && (ch.frames || ch.rec)) badge(); });
