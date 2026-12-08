// Converts a Storylane demo (the JSON its share page embeds) into a Syntrove Demos demo.
// Pure function: no network. Used by the import-storylane Edge Function.

const SIDE = { r: "left", l: "right", b: "top", t: "bottom" }; // Storylane anchor → our tooltip side
const ENT = { amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'", apos: "'", nbsp: " " };

export function htmlToText(html) {
  return String(html || "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|h[1-6]|li)>/gi, "\n")
    .replace(/<li[^>]*>/gi, "• ")
    .replace(/<[^>]+>/g, "")
    .replace(/&(#\d+|#x[0-9a-f]+|[a-z0-9]+);/gi, (m, e) =>
      ENT[e.toLowerCase()] ?? (e[0] === "#" ? String.fromCodePoint(e[1] === "x" ? parseInt(e.slice(2), 16) : +e.slice(1)) : m))
    .replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").replace(/[ \t]{2,}/g, " ").trim();
}

// Splits a leading heading (h1–h3, or a paragraph that is only bold text) from the body.
function splitHeading(html) {
  const m = String(html || "").match(/^\s*<(h[1-3])[^>]*>([\s\S]*?)<\/\1>([\s\S]*)$/i)
    || String(html || "").match(/^\s*<(p)[^>]*>\s*<strong>([\s\S]*?)<\/strong>\s*<\/p>([\s\S]*)$/i);
  return m ? [htmlToText(m[2]), htmlToText(m[3])] : ["", htmlToText(html)];
}

const httpsOnly = (u) => (/^https:\/\//i.test(u || "") ? String(u).trim() : "");
const shorten = (t) => { const w = String(t || "").replace(/\s+/g, " ").trim().split(" "); return w.slice(0, 6).join(" ").replace(/[.,;:]$/, "") + (w.length > 6 ? "…" : ""); };
const pretty = (s) => String(s || "").replace(/[-_]+/g, " ").replace(/^\w/, (c) => c.toUpperCase()).trim();

/** @returns {{demo, images: {key, url}[], skipped: Record<string, number>}} */
export function convertStorylane(data, rid) {
  const e = data?.data?.entities;
  if (!e?.projects) throw new Error("This doesn't look like a Storylane demo.");
  const project = e.projects[data.data.result?.project] || Object.values(e.projects)[0];
  const pages = Object.fromEntries((project.pages || []).map((p) => [p.id, p]));
  const flowIds = project.flows?.length ? project.flows : Object.keys(e.flows || {});
  const widgets = flowIds.flatMap((fid) => (e.flows?.[fid]?.widgets || []).map((id) => e.widgets?.[id]).filter(Boolean));

  const steps = [], notes = {}, skipped = {}, images = [];
  let accent = "", cur = null;
  const skip = (why) => { skipped[why] = (skipped[why] || 0) + 1; };
  const newStep = (page, title) => {
    const d = page.dimensions || project.display_config?.renderer_dimensions || { width: 1600, height: 900 };
    const key = `page:${page.id}`;
    if (!images.some((i) => i.key === key)) images.push({ key, url: page.file_url });
    cur = { id: rid(8), title: title || `Step ${steps.length + 1}`, caption: "", options: [], hl: [],
            w: Math.round(d.width), h: Math.round(d.height), _image: key, _page: page.id, _auto: !title };
    steps.push(cur);
    return cur;
  };

  for (const w of widgets) {
    const page = pages[w.page_id];
    const root = w.options?.root || {};
    const descHtml = w.options?.description?.value ?? w.description ?? "";
    if (w.kind === "media" && /^https:\/\//i.test(w.image_url || "")) {
      // An image pop-up: becomes its own step showing that image, with the text as the intro.
      const key = `media:${w.id}`;
      images.push({ key, url: w.image_url });
      const [head, body] = splitHeading(descHtml);
      const title = htmlToText(w.title) || head;
      cur = { id: rid(8), title: title || shorten(body) || `Step ${steps.length + 1}`, caption: body || title || " ", options: [], hl: [],
              w: 0, h: 0, _image: key, _page: `media:${w.id}`, _auto: false };
      steps.push(cur);
      continue;
    }
    if (page && page.kind === "video" && /^https:\/\//i.test(page.file_url || "")) {
      // A recorded clip: becomes a video step (the .webm is copied like a screenshot).
      const key = `page:${page.id}`;
      if (!images.some((i) => i.key === key)) images.push({ key, url: page.file_url });
      const d = page.dimensions || { width: 1280, height: 720 };
      const clip = w.options?.clip || {};
      const [head, body] = splitHeading(descHtml);
      cur = { id: rid(8), title: htmlToText(w.title) || head || shorten(body) || "Video", caption: body || "", options: [], hl: [],
              w: Math.round(d.width), h: Math.round(d.height), media: "video",
              clip: { start: +clip.start_time > 0 ? +clip.start_time : null, end: +clip.end_time > 0 ? +clip.end_time : null },
              _image: key, _page: `video:${w.id}`, _auto: false };
      steps.push(cur);
      continue;
    }
    if (w.kind === "lead_capture" && page && page.kind === "image" && page.file_url) {
      // Storylane's lead form: a form step over the same screen.
      const r = root, [head, body] = splitHeading(descHtml);
      const s = newStep(page, htmlToText(w.title) || head || "Get in touch");
      s.caption = body;
      s.form = {
        fields: r.show_name_field === false ? ["email"] : ["name", "email"],
        cta: String(w.cta || "Submit").slice(0, 40),
        allowSkip: !!r.allowSkip,
        skipKnown: true,
        terms: htmlToText(w.options?.termsAndConditions?.value || ""),
      };
      continue;
    }
    if (!page || page.kind !== "image" || !page.file_url) { skip(page?.kind === "video" || /video/.test(w.kind) ? "video steps" : "steps without a screenshot"); continue; }

    if (w.kind === "popup" || w.kind === "modal") {
      const [head, body] = splitHeading(descHtml);
      const title = htmlToText(w.title) || head;
      // A pop-up opens a step; if this screen already has highlights, start a fresh step on the same screen.
      const s = (cur && cur._page === page.id && !cur.hl.length && !cur.caption) ? cur : newStep(page, title);
      if (title) s.title = title;
      s.caption = body || title || " ";
      if (w.presenter_notes) notes[s.id] = [notes[s.id], htmlToText(w.presenter_notes)].filter(Boolean).join("\n\n");
      accent ||= w.options?.cta?.backgroundColor?.hex || "";
      continue;
    }

    if (w.kind === "hotspot" || w.kind === "tooltip" || w.kind === "callout" || w.kind === "guide") {
      const s = cur && cur._page === page.id ? cur : newStep(page);
      const off = root.offset || { x: 50, y: 50 };
      const [head, body] = splitHeading(descHtml);
      const rect = root.backdropRect;
      // Only a real spotlight becomes a box; Storylane's default 10x12 rect is a placeholder, so those become a dot at the anchor.
      const boxed = root.hasSpotlight && rect && isFinite(rect.left) && isFinite(rect.top) && rect.width > 0 && rect.height > 0 && !(rect.width === 10 && rect.height === 12);
      const r1 = (n) => Math.round(n * 10) / 10;
      let geo;
      if (boxed) {
        const x = Math.max(0, Math.min(99, +rect.left)), y = Math.max(0, Math.min(99, +rect.top));
        geo = { x: r1(x), y: r1(y), w: r1(Math.min(100 - x, +rect.width)), h: r1(Math.min(100 - y, +rect.height)), kind: root.hasSpotlight ? "box" : "outline" };
      } else {
        const dw = 3, dh = r1(3 * s.w / s.h);
        geo = { x: r1(Math.max(0, Math.min(100 - dw, +off.x - dw / 2))), y: r1(Math.max(0, Math.min(100 - dh, +off.y - dh / 2))), w: dw, h: dh, kind: "dot" };
      }
      s.hl.push({
        id: rid(8), ...geo,
        title: htmlToText(w.title) || head,
        text: body || head,
        pos: SIDE[String(root.alignment || "")[0]] || "auto",
        target: "",
        btn: w.kind === "hotspot" ? !!root.next_button : root.next_button !== false,
      });
      if (s._auto) { const t = s.hl[0].title || s.hl[0].text; s.title = shorten(t) || s.title; s._auto = false; }
      if (w.presenter_notes) notes[s.id] = [notes[s.id], htmlToText(w.presenter_notes)].filter(Boolean).join("\n\n");
      accent ||= root.beaconColor || w.options?.cta?.backgroundColor?.hex || "";
      continue;
    }
    skip(/lead|form/.test(w.kind || "") ? "lead forms" : `${pretty(w.kind || "other")} steps`);
  }

  if (!steps.length) throw new Error("No screenshot steps found in this demo.");
  const wl = project.whitelabel || {};
  const logoUrl = wl.logo_enabled !== false ? httpsOnly(wl.logo) : "";
  if (logoUrl) images.push({ key: "logo", url: logoUrl });

  const demo = {
    name: String(project.name || "Imported demo").trim().slice(0, 200),
    mode: project.presenter_mode ? "sales" : "guided",
    cta: String(wl.header_link_text || "").trim().slice(0, 60),
    ctaUrl: httpsOnly(wl.header_link_url),
    accent: /^#[0-9a-f]{6}$/i.test(accent) ? accent : "#f3d63a",
    logo: logoUrl ? { _image: "logo" } : null,
    steps,
  };
  return { demo, notes, images, skipped };
}
