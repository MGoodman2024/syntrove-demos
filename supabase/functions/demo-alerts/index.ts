// Supabase Edge Function: emails your team when a demo is opened, finished, or its CTA is clicked.
// Deploy:  supabase functions deploy demo-alerts --no-verify-jwt
// Secret: RESEND_API_KEY. Optional: ALERT_FROM, APP_URL, TEAM_EMAIL_DOMAIN.
// Calls from the database are checked against a secret kept in the database (private.settings),
// through the service-role-only function public.alerts_secret_ok().

const RESEND_API_KEY = Deno.env.get("RESEND_API_KEY") ?? "";
const SERVICE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const FROM = Deno.env.get("ALERT_FROM") ?? "Syntrove Demos <demos@syntrove.com>";
const APP_URL = (Deno.env.get("APP_URL") ?? "https://demo.syntrove.com").replace(/\/+$/, "");
const DOMAIN = (Deno.env.get("TEAM_EMAIL_DOMAIN") ?? "syntrove.com").toLowerCase();
const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";
const SUPABASE_ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY") ?? "";

const cors = {
  "Access-Control-Allow-Origin": APP_URL,
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { ...cors, "Content-Type": "application/json" } });
const esc = (s: unknown) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
const fmt = (s: number) => (s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`);
// Alerts only ever go to your own team's addresses.
const teamOnly = (to: unknown) =>
  (Array.isArray(to) ? to : []).map((x) => String(x).trim().toLowerCase())
    .filter((x) => /^[^@\s]+@[^@\s]+$/.test(x) && x.endsWith("@" + DOMAIN)).slice(0, 10);

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "method" }, 405);
  let b: Record<string, any>;
  try { b = await req.json(); } catch { return json({ error: "bad json" }, 400); }

  if (b.test) {
    // Test button in the editor: caller must be a signed-in team member.
    const r = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
      headers: { authorization: req.headers.get("authorization") ?? "", apikey: SUPABASE_ANON_KEY },
    });
    const user = r.ok ? await r.json() : null;
    if (!String(user?.email ?? "").toLowerCase().endsWith("@" + DOMAIN)) return json({ error: "not allowed" }, 403);
    b.events = ["test"];
  } else {
    const given = req.headers.get("x-alert-secret") ?? "";
    const ok = given.length >= 32 && await fetch(`${SUPABASE_URL}/rest/v1/rpc/alerts_secret_ok`, {
      method: "POST",
      headers: { apikey: SERVICE, Authorization: `Bearer ${SERVICE}`, "Content-Type": "application/json" },
      body: JSON.stringify({ p: given }),
    }).then((r) => r.ok ? r.json() : false).catch(() => false);
    if (ok !== true) return json({ error: "forbidden" }, 403);
  }

  const to = teamOnly(b.to);
  if (!to.length) return json({ error: `no @${DOMAIN} recipients` }, 400);

  const events: string[] = Array.isArray(b.events) ? b.events : [];
  const who = b.recipient ? String(b.recipient) : "Someone";
  const title = String(b.title ?? "your demo");
  const cta = b.cta_label ? `“${b.cta_label}”` : "the header button";
  const lead = b.lead && typeof b.lead === "object" ? b.lead as Record<string, string> : null;
  const leadWho = lead ? [lead.name, lead.company ? `(${lead.company})` : ""].filter(Boolean).join(" ") || lead.email : "";
  const subject = events.includes("lead") ? `New lead: ${leadWho || "someone"} in “${title}”`
    : events.includes("test") ? `Test alert for “${title}”`
    : events.includes("cta") ? `${who} clicked ${cta} in “${title}”`
    : events.includes("finish") ? `${who} finished “${title}”`
    : `${who} opened “${title}”`;

  const what = events.map((e) => ({
    open: b.unlocked === false ? "opened the link (at the password screen)" : "opened the demo",
    finish: "finished the tour", cta: `clicked ${cta}`, lead: "filled in the lead form", test: "This is a test. Real alerts look like this.",
  }[e] ?? e)).join(", ");
  const rows: [string, string][] = [];
  if (lead) {
    for (const [k, l] of [["name", "Name"], ["email", "Email"], ["company", "Company"], ["title", "Job title"], ["phone", "Phone"]])
      if (lead[k]) rows.push([l, String(lead[k])]);
  }
  if (!events.includes("test")) {
    if (b.total_steps) rows.push(["Progress", `Step ${b.max_step} of ${b.total_steps}`]);
    if (b.seconds) rows.push(["Time in demo", fmt(Number(b.seconds))]);
    if (b.device) rows.push(["Device", String(b.device)]);
    rows.push(["Came from", b.referrer ? String(b.referrer) : "Direct link"]);
    if (Array.isArray(b.paths) && b.paths.length) rows.push(["Paths chosen", b.paths.join(" → ")]);
  }
  const insights = `${APP_URL}/?insights=${encodeURIComponent(String(b.demo_id ?? ""))}`;
  const html = `<div style="font-family:Inter,Arial,sans-serif;color:#1d1b4b;max-width:520px">
  <h2 style="font-size:20px;margin:0 0 8px">${esc(subject)}</h2>
  <p style="margin:0 0 16px;color:#4b4970">${events.includes("test") ? esc(what) : `${esc(lead ? (lead.name || lead.email || who) : who)} ${esc(what)}.`}</p>
  ${rows.length ? `<table style="border-collapse:collapse;font-size:14px;margin-bottom:20px">${rows.map(([k, v]) =>
    `<tr><td style="padding:4px 16px 4px 0;color:#62607e">${esc(k)}</td><td style="padding:4px 0">${esc(v)}</td></tr>`).join("")}</table>` : ""}
  <a href="${esc(insights)}" style="display:inline-block;background:#f3d63a;color:#1d1b4b;text-decoration:none;font-weight:600;padding:10px 18px;border-radius:6px">Open Insights</a>
  <p style="font-size:12px;color:#8a88a5;margin-top:24px">You get these because alerts are on for this demo. Turn them off in the demo's settings.</p></div>`;

  const r = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${RESEND_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from: FROM, to, subject, html }),
  });
  if (!r.ok) return json({ ok: false, status: r.status, error: (await r.text()).slice(0, 300) }, 502);
  return json({ ok: true });
});
