// Supabase Edge Function: works out which company a demo viewer's IP address belongs to (IPLocate).
// Called only by the database (track_view), checked against the secret kept in private.settings.
// Deploy:  supabase functions deploy enrich-company --no-verify-jwt
// Secret:  IPLOCATE_API_KEY (free at iplocate.io, 1,000 lookups a day). The IP address is used for
// the lookup and then dropped; only the company and a salted hash of the address are stored.

const SERVICE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";

const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });
const rpc = (fn: string, body: unknown) =>
  fetch(`${SUPABASE_URL}/rest/v1/rpc/${fn}`, {
    method: "POST",
    headers: { apikey: SERVICE, Authorization: `Bearer ${SERVICE}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ error: "method" }, 405);
  const given = req.headers.get("x-alert-secret") ?? "";
  const ok = given.length >= 32 && await rpc("alerts_secret_ok", { p: given })
    .then((r) => r.ok ? r.json() : false).catch(() => false);
  if (ok !== true) return json({ error: "forbidden" }, 403);

  let b: Record<string, unknown>;
  try { b = await req.json(); } catch { return json({ error: "bad json" }, 400); }
  const ip = String(b.ip ?? "").trim(), hash = String(b.ip_hash ?? "");
  if (!/^[0-9a-fA-F:.]{3,45}$/.test(ip) || !/^[0-9a-f]{64}$/.test(hash)) return json({ error: "bad input" }, 400);
  const KEY = Deno.env.get("IPLOCATE_API_KEY") ?? "";
  if (!KEY) return json({ error: "IPLOCATE_API_KEY is not set" }, 500);

  const r = await fetch(`https://iplocate.io/api/lookup/${encodeURIComponent(ip)}`, {
    headers: { "X-API-Key": KEY },
  });
  if (!r.ok) return json({ error: `iplocate ${r.status}` }, 502);
  const d = await r.json();
  const c = d.company ?? {}, a = d.asn ?? {};
  // Treat VPN / proxy / Tor traffic as unknown rather than crediting the VPN company.
  const masked = d.privacy && ((d.privacy.is_vpn || d.privacy.is_proxy || d.privacy.is_tor || d.privacy.is_icloud_relay || d.privacy.is_anonymous));
  const name = masked ? "" : String(c.name || a.name || "");
  const domain = masked ? "" : String(c.domain || a.domain || "");
  const type = masked ? "vpn" : String(c.type || a.type || "").toLowerCase();
  const s = await rpc("save_ip_company", { p_hash: hash, p_name: name, p_domain: domain, p_type: type });
  if (!s.ok) return json({ error: `save ${s.status}` }, 500);
  return json({ ok: true, type });
});
