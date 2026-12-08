// Supabase Edge Function: imports a Storylane demo from its share link into Syntrove Demos.
// Called from the editor by a signed-in team member. Copies every screenshot into your own storage,
// so the imported demo keeps working even after the Storylane subscription ends.
import { convertStorylane } from "./convert.js";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";
const ANON = Deno.env.get("SUPABASE_ANON_KEY") ?? "";
const SERVICE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const DOMAIN = (Deno.env.get("TEAM_EMAIL_DOMAIN") ?? "syntrove.com").toLowerCase();
const BUCKET = "demo-assets";
const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { ...cors, "Content-Type": "application/json" } });

const ALPHA = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
const rid = (n = 16) => [...crypto.getRandomValues(new Uint8Array(n))].map((x) => ALPHA[x % ALPHA.length]).join("");
const EXT: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif", "image/svg+xml": "svg", "video/webm": "webm", "video/mp4": "mp4" };

// Accepts https://<team>.storylane.io/share/<id>, .../demo/<id>, or app.storylane.io/share/<id>
function parseLink(raw: string): { host: string; id: string } | null {
  try {
    const u = new URL(String(raw).trim());
    if (u.protocol !== "https:" || !/(^|\.)storylane\.io$/i.test(u.hostname)) return null;
    const m = u.pathname.match(/\/(?:share|demo)\/([a-z0-9]{6,40})\/?$/i);
    return m ? { host: u.hostname, id: m[1] } : null;
  } catch { return null; }
}

async function storylaneData(host: string, id: string) {
  const r = await fetch(`https://${host}/demo/${id}?embed=inline`, { headers: { "User-Agent": UA, Accept: "text/html" } });
  if (!r.ok) throw new Error(`Storylane answered ${r.status} for that link.`);
  const html = await r.text();
  const m = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
  if (!m) throw new Error("Couldn't read that demo. Is the link public (not password-protected or private)?");
  const raw = JSON.parse(m[1])?.props?.pageProps?.ssResponseDataStr;
  if (!raw) throw new Error("That demo needs a password or sign-in on Storylane. Make it public there, import it, then switch it back.");
  return JSON.parse(raw);
}

function sniffType(b: Uint8Array): string | null {
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "image/png";
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) return "image/gif";
  if (b.length > 12 && String.fromCharCode(b[0], b[1], b[2], b[3], b[8], b[9], b[10], b[11]) === "RIFFWEBP") return "image/webp";
  if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return "video/webm";
  if (b.length > 12 && String.fromCharCode(b[4], b[5], b[6], b[7]) === "ftyp") return "video/mp4";
  const head = new TextDecoder().decode(b.subarray(0, 256)).trimStart().toLowerCase();
  if (head.startsWith("<svg") || (head.startsWith("<?xml") && head.includes("<svg"))) return "image/svg+xml";
  return null;
}

// Reads width/height from a PNG, JPEG, GIF or WebP header (for image pop-ups, whose size Storylane doesn't store).
function imageSize(b: Uint8Array): { w: number; h: number } | null {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (b.length > 24 && b[0] === 0x89 && b[1] === 0x50) return { w: dv.getUint32(16), h: dv.getUint32(20) };
  if (b.length > 10 && b[0] === 0x47 && b[1] === 0x49) return { w: dv.getUint16(6, true), h: dv.getUint16(8, true) };
  if (b.length > 30 && String.fromCharCode(b[8], b[9], b[10], b[11], b[12], b[13], b[14], b[15]) === "WEBPVP8X")
    return { w: 1 + (b[24] | b[25] << 8 | b[26] << 16), h: 1 + (b[27] | b[28] << 8 | b[29] << 16) };
  if (b[0] === 0xff && b[1] === 0xd8) {
    let i = 2;
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) { i++; continue; }
      const m = b[i + 1], len = dv.getUint16(i + 2);
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { w: dv.getUint16(i + 7), h: dv.getUint16(i + 5) };
      i += 2 + len;
    }
  }
  return null;
}

async function upload(path: string, bytes: Uint8Array, type: string) {
  const r = await fetch(`${SUPABASE_URL}/storage/v1/object/${BUCKET}/${path}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${SERVICE}`, apikey: SERVICE, "Content-Type": type, "Cache-Control": "max-age=31536000", "x-upsert": "false" },
    body: bytes,
  });
  if (!r.ok) throw new Error(`Saving a screenshot failed (${r.status}).`);
  return `${SUPABASE_URL}/storage/v1/object/public/${BUCKET}/${path}`;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "method" }, 405);

  // Only signed-in team members may import.
  const ures = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
    headers: { authorization: req.headers.get("authorization") ?? "", apikey: ANON },
  });
  const user = ures.ok ? await ures.json() : null;
  if (!String(user?.email ?? "").toLowerCase().endsWith("@" + DOMAIN)) return json({ error: "Sign in with your team email to import." }, 403);

  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return json({ error: "bad json" }, 400); }
  const link = parseLink(String(body.url ?? ""));
  if (!link) return json({ error: "That isn't a Storylane share link (https://…storylane.io/share/…)." }, 400);

  const demoId = rid(16);
  const uploaded: string[] = [];
  try {
    const data = await storylaneData(link.host, link.id);
    const { demo, notes, images, skipped } = convertStorylane(data, rid);

    // Copy screenshots (and logo) into our own storage, a few at a time.
    const urlFor: Record<string, { path: string; url: string; tag: string; type: string }> = {};
    const sizes: Record<string, { w: number; h: number } | null> = {};
    for (let i = 0; i < images.length; i += 4) {
      await Promise.all(images.slice(i, i + 4).map(async (img: { key: string; url: string }) => {
        const r = await fetch(img.url, { headers: { "User-Agent": UA } });
        if (!r.ok) throw new Error(`Couldn't download a screenshot (${r.status}).`);
        if (+(r.headers.get("content-length") || 0) > 50 * 1024 * 1024) throw new Error("A video clip in this demo is over 50 MB, too large to copy.");
        const bytes = new Uint8Array(await r.arrayBuffer());
        // Storylane sometimes labels screenshots with the wrong type (e.g. multipart/form-data), so read it from the bytes.
        const type = sniffType(bytes) ?? (r.headers.get("content-type") || "").split(";")[0].trim();
        if (!EXT[type]) throw new Error("A screenshot in this demo isn't an image or video file we can use.");
        const path = `${demoId}/${rid(12)}.${EXT[type]}`;
        const url = await upload(path, bytes, type);
        uploaded.push(path);
        urlFor[img.key] = { path, url, tag: "plain", type };
        sizes[img.key] = imageSize(bytes);
      }));
    }

    const steps = demo.steps.map(({ _image, _page, _auto, ...s }: Record<string, any>) => {
      if (!s.w || !s.h) { const z = sizes[_image] || { w: 1600, h: 900 }; s.w = z.w; s.h = z.h; }
      return { ...s, asset: urlFor[_image as string] };
    });
    const content = { ...demo, logo: demo.logo ? { asset: urlFor.logo } : null, steps };
    const row = {
      id: demoId,
      label: "",
      is_protected: false,
      salt: null,
      content: JSON.stringify(content),
      notes: JSON.stringify(notes),
      asset_paths: uploaded,
      created_by: user.id,
      alerts: { open: true, finish: true, cta: true, namedOnly: true, to: [String(user.email).toLowerCase()], title: demo.name, ctaLabel: demo.cta },
    };
    const ins = await fetch(`${SUPABASE_URL}/rest/v1/demos`, {
      method: "POST",
      headers: { Authorization: `Bearer ${SERVICE}`, apikey: SERVICE, "Content-Type": "application/json", Prefer: "return=minimal" },
      body: JSON.stringify(row),
    });
    if (!ins.ok) throw new Error(`Saving the demo failed (${ins.status}).`);
    return json({ ok: true, id: demoId, name: demo.name, steps: steps.length,
                  highlights: steps.reduce((a: number, s: { hl: unknown[] }) => a + s.hl.length, 0), skipped });
  } catch (e) {
    // Clean up any screenshots copied before the failure.
    if (uploaded.length) {
      await fetch(`${SUPABASE_URL}/storage/v1/object/${BUCKET}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${SERVICE}`, apikey: SERVICE, "Content-Type": "application/json" },
        body: JSON.stringify({ prefixes: uploaded }),
      }).catch(() => {});
    }
    return json({ ok: false, error: e instanceof Error ? e.message : String(e) }, 422);
  }
});
