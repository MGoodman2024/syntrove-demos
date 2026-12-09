-- Syntrove Demos: database + storage setup.
-- Run this once in Supabase: SQL Editor > New query > paste > Run.
-- If your team email domain is not syntrove.com, change it in is_team() below AND in config.js.

-- 1. Demos table -------------------------------------------------------------
create table if not exists public.demos (
  id           text primary key,              -- random 16-char id used in share links
  label        text not null default '',      -- internal name shown in your team's library
  is_protected boolean not null default false,
  salt         text,                          -- key-derivation salt for password-protected demos
  content      text not null,                 -- demo JSON (AES-GCM encrypted when protected)
  notes        text,                          -- presenter notes (encrypted when protected; never sent to viewers)
  asset_paths  text[] not null default '{}',
  created_by   uuid default auth.uid(),
  updated_at   timestamptz not null default now()
);
alter table public.demos enable row level security;
-- Explicit API grants (works whether or not "Grant API access to new tables automatically" is on).
-- Row Level Security below still decides what each person can actually see or change.
grant select, insert, update, delete on public.demos to authenticated;
revoke all on public.demos from anon;

-- Who counts as your team: signed-in users with a verified @syntrove.com email.
create or replace function public.is_team() returns boolean
language sql stable as $$
  select coalesce(lower(auth.jwt() ->> 'email') like '%@syntrove.com', false)
$$;

drop policy if exists "team manages demos" on public.demos;
create policy "team manages demos" on public.demos
  for all to authenticated
  using (public.is_team()) with check (public.is_team());

-- 2. Public read of ONE demo by its link id ----------------------------------
-- Viewers can't list or query the table; they can only fetch the demo whose id is in their link.
-- Presenter notes and internal labels are never returned.
create or replace function public.get_demo(p_id text)
returns table (id text, is_protected boolean, salt text, content text, updated_at timestamptz)
language sql stable security definer set search_path = public as $$
  select d.id, d.is_protected, d.salt, d.content, d.updated_at
  from public.demos d where d.id = p_id
$$;
revoke all on function public.get_demo(text) from public;
grant execute on function public.get_demo(text) to anon, authenticated;

-- 3. Screenshot storage ------------------------------------------------------
-- Public bucket: files are readable by URL (paths are random and unlisted).
-- Screens of password-protected demos are stored encrypted, so their URLs are useless without the password.
insert into storage.buckets (id, name, public)
values ('demo-assets', 'demo-assets', true)
on conflict (id) do nothing;

drop policy if exists "team reads demo files"   on storage.objects;
drop policy if exists "team uploads demo files" on storage.objects;
drop policy if exists "team updates demo files" on storage.objects;
drop policy if exists "team deletes demo files" on storage.objects;
create policy "team reads demo files"   on storage.objects for select to authenticated using (bucket_id = 'demo-assets' and public.is_team());
create policy "team uploads demo files" on storage.objects for insert to authenticated with check (bucket_id = 'demo-assets' and public.is_team());
create policy "team updates demo files" on storage.objects for update to authenticated using (bucket_id = 'demo-assets' and public.is_team());
create policy "team deletes demo files" on storage.objects for delete to authenticated using (bucket_id = 'demo-assets' and public.is_team());

-- 4. View tracking -----------------------------------------------------------
-- One row per viewing session. Viewers can only write through track_view();
-- only your team can read or clear the results.
create table if not exists public.demo_views (
  id           uuid primary key,
  demo_id      text not null references public.demos(id) on delete cascade,
  recipient    text,                           -- from personalised links (?r=Jane%20at%20Acme)
  device       text,
  referrer     text,
  started_at   timestamptz not null default now(),
  last_seen    timestamptz not null default now(),
  seconds      int not null default 0,
  max_step     int not null default 0,
  total_steps  int not null default 0,
  unlocked     boolean not null default true,  -- false = stopped at the password screen
  completed    boolean not null default false,
  cta_clicked  boolean not null default false,
  paths        text[] not null default '{}'
);
create index if not exists demo_views_demo_started on public.demo_views (demo_id, started_at desc);
alter table public.demo_views enable row level security;
grant select, delete on public.demo_views to authenticated;
revoke all on public.demo_views from anon;

drop policy if exists "team reads views"   on public.demo_views;
drop policy if exists "team deletes views" on public.demo_views;
create policy "team reads views"   on public.demo_views for select to authenticated using (public.is_team());
create policy "team deletes views" on public.demo_views for delete to authenticated using (public.is_team());

create or replace function public.track_view(
  p_id uuid, p_demo text, p_step int, p_total int,
  p_unlocked boolean, p_completed boolean, p_cta boolean,
  p_path text default null, p_recipient text default null,
  p_device text default null, p_referrer text default null)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from demos where id = p_demo) then return; end if;
  insert into demo_views as v (id, demo_id, recipient, device, referrer, max_step, total_steps, unlocked, completed, cta_clicked, paths)
  values (p_id, p_demo, left(p_recipient, 80), left(p_device, 20), left(p_referrer, 200),
          greatest(0, least(coalesce(p_step, 0), 500)), greatest(0, least(coalesce(p_total, 0), 500)),
          coalesce(p_unlocked, false), coalesce(p_completed, false), coalesce(p_cta, false),
          case when p_path is null then '{}'::text[] else array[left(p_path, 80)] end)
  on conflict (id) do update set
    last_seen   = now(),
    seconds     = least(extract(epoch from now() - v.started_at)::int, 86400),
    max_step    = greatest(v.max_step, excluded.max_step),
    total_steps = excluded.total_steps,
    unlocked    = v.unlocked or excluded.unlocked,
    completed   = v.completed or excluded.completed,
    cta_clicked = v.cta_clicked or excluded.cta_clicked,
    paths       = case when p_path is null or coalesce(array_length(v.paths, 1), 0) >= 50
                       then v.paths else v.paths || left(p_path, 80) end
  where v.demo_id = excluded.demo_id;
end $$;
revoke all on function public.track_view(uuid, text, int, int, boolean, boolean, boolean, text, text, text, text) from public;
grant execute on function public.track_view(uuid, text, int, int, boolean, boolean, boolean, text, text, text, text) to anon, authenticated;

-- Per-demo totals for the library (runs with the caller's rights, so team only).
create or replace function public.demo_stats()
returns table (demo_id text, views bigint, completed bigint, last_view timestamptz)
language sql stable security invoker as $$
  select demo_id, count(*), count(*) filter (where completed), max(started_at)
  from public.demo_views group by demo_id
$$;
grant execute on function public.demo_stats() to authenticated;

-- 5. Email alerts ------------------------------------------------------------
-- When a view is recorded, this trigger calls the demo-alerts Edge Function, which emails your team.
-- Needs the pg_net extension (Database > Extensions) and the two settings at the bottom.
create extension if not exists pg_net;

alter table public.demos      add column if not exists alerts  jsonb;                         -- {open,finish,cta,namedOnly,to[],title,ctaLabel}
alter table public.demo_views add column if not exists alerted text[] not null default '{}';  -- which alerts already went out for this session

create schema if not exists private;   -- not exposed through the API
revoke all on schema private from anon, authenticated;
create table if not exists private.settings (key text primary key, value text not null);

create or replace function public.demo_view_alerts() returns trigger
language plpgsql security definer set search_path = public, private as $$
declare
  a jsonb; lbl text; ev text[] := '{}'; url text; secret text;
begin
  -- An upsert fires BEFORE INSERT even when the row exists; the UPDATE trigger handles that case.
  if tg_op = 'INSERT' and exists (select 1 from demo_views where id = new.id) then return new; end if;

  select d.alerts, d.label into a, lbl from demos d where d.id = new.demo_id;
  if a is null or coalesce(jsonb_array_length(a->'to'), 0) = 0 then return new; end if;
  if coalesce((a->>'namedOnly')::boolean, false) and coalesce(new.recipient, '') = '' then return new; end if;

  if tg_op = 'INSERT' and coalesce((a->>'open')::boolean, false)
     -- at most one "opened" email per recipient per demo every 30 minutes
     and not exists (select 1 from demo_views v
                     where v.demo_id = new.demo_id and coalesce(v.recipient, '') = coalesce(new.recipient, '')
                       and 'open' = any(v.alerted) and v.started_at > now() - interval '30 minutes') then
    ev := ev || 'open'::text;
  end if;
  if new.completed and not ('finish' = any(new.alerted)) and coalesce((a->>'finish')::boolean, false) then ev := ev || 'finish'::text; end if;
  if new.cta_clicked and not ('cta' = any(new.alerted)) and coalesce((a->>'cta')::boolean, false) then ev := ev || 'cta'::text; end if;
  if coalesce(array_length(ev, 1), 0) = 0 then return new; end if;

  select value into url    from private.settings where key = 'alerts_url';
  select value into secret from private.settings where key = 'alerts_secret';
  if url is null or secret is null then return new; end if;

  new.alerted := new.alerted || ev;
  perform net.http_post(
    url     := url,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-alert-secret', secret),
    body    := jsonb_build_object(
      'events', to_jsonb(ev), 'demo_id', new.demo_id,
      'title', coalesce(a->>'title', nullif(lbl, ''), 'Demo'), 'cta_label', a->>'ctaLabel', 'to', a->'to',
      'recipient', new.recipient, 'device', new.device, 'referrer', new.referrer,
      'max_step', new.max_step, 'total_steps', new.total_steps, 'seconds', new.seconds,
      'unlocked', new.unlocked, 'paths', to_jsonb(new.paths)));
  return new;
end $$;

drop trigger if exists demo_view_alerts on public.demo_views;
create trigger demo_view_alerts before insert or update on public.demo_views
  for each row execute function public.demo_view_alerts();

-- After deploying the Edge Function (README step 6), run this once with your values:
-- insert into private.settings (key, value) values
--   ('alerts_url',    'https://YOUR-PROJECT.supabase.co/functions/v1/demo-alerts'),
--   ('alerts_secret', 'THE-SAME-LONG-RANDOM-STRING-AS-ALERT_SECRET')
-- on conflict (key) do update set value = excluded.value;

-- 6. Alert secret check (added when alerts were switched on) ----------------
-- The Edge Function asks the database whether the secret it received is right; only the service role may ask.
create or replace function public.alerts_secret_ok(p text) returns boolean
language sql stable security definer set search_path = private as $$
  select exists (select 1 from private.settings where key = 'alerts_secret' and value = p)
$$;
revoke all on function public.alerts_secret_ok(text) from public, anon, authenticated;
grant execute on function public.alerts_secret_ok(text) to service_role;
-- Generates the shared secret inside the database; nobody needs to copy it anywhere.
insert into private.settings (key, value) values
  ('alerts_url', 'https://YOUR-PROJECT-REF.supabase.co/functions/v1/demo-alerts'),
  ('alerts_secret', encode(extensions.gen_random_bytes(32), 'hex'))
on conflict (key) do nothing;

-- 7. Lead capture (lead-form steps) -------------------------------------------
create table if not exists public.demo_leads (
  id uuid primary key default gen_random_uuid(),
  demo_id text not null references public.demos(id) on delete cascade,
  view_id uuid, data jsonb not null, source text not null default 'form',
  created_at timestamptz not null default now()
);
create index if not exists demo_leads_demo_created on public.demo_leads (demo_id, created_at desc);
alter table public.demo_leads enable row level security;
grant select, delete on public.demo_leads to authenticated;
revoke all on public.demo_leads from anon;
drop policy if exists "team reads leads" on public.demo_leads;
drop policy if exists "team deletes leads" on public.demo_leads;
create policy "team reads leads"   on public.demo_leads for select to authenticated using (public.is_team());
create policy "team deletes leads" on public.demo_leads for delete to authenticated using (public.is_team());

create or replace function public.submit_lead(p_demo text, p_view uuid, p_data jsonb, p_source text default 'form')
returns boolean language plpgsql security definer set search_path = public as $$
declare clean jsonb := '{}'; k text;
begin
  if not exists (select 1 from demos where id = p_demo) then return false; end if;
  if p_view is not null and (select count(*) from demo_leads where view_id = p_view) >= 3 then return false; end if;
  foreach k in array array['name','email','company','title','phone'] loop
    if coalesce(p_data->>k, '') <> '' then clean := clean || jsonb_build_object(k, left(trim(p_data->>k), 200)); end if;
  end loop;
  if clean = '{}'::jsonb then return false; end if;
  insert into demo_leads (demo_id, view_id, data, source)
  values (p_demo, p_view, clean, case when p_source = 'link' then 'link' else 'form' end);
  return true;
end $$;
revoke all on function public.submit_lead(text, uuid, jsonb, text) from public;
grant execute on function public.submit_lead(text, uuid, jsonb, text) to anon, authenticated;

create or replace function public.demo_lead_alert() returns trigger
language plpgsql security definer set search_path = public, private as $$
declare a jsonb; lbl text; url text; secret text; v record;
begin
  select d.alerts, d.label into a, lbl from demos d where d.id = new.demo_id;
  if a is null or coalesce(jsonb_array_length(a->'to'), 0) = 0 or coalesce((a->>'lead')::boolean, true) = false then return new; end if;
  select value into url from private.settings where key = 'alerts_url';
  select value into secret from private.settings where key = 'alerts_secret';
  if url is null or secret is null then return new; end if;
  select recipient, device, referrer, max_step, total_steps into v from demo_views where id = new.view_id;
  perform net.http_post(url := url,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-alert-secret', secret),
    body := jsonb_build_object('events', '["lead"]'::jsonb, 'demo_id', new.demo_id,
      'title', coalesce(a->>'title', nullif(lbl, ''), 'Demo'), 'to', a->'to', 'lead', new.data,
      'recipient', coalesce(v.recipient, new.data->>'name'), 'device', v.device, 'referrer', v.referrer,
      'max_step', v.max_step, 'total_steps', v.total_steps));
  return new;
end $$;
revoke all on function public.demo_lead_alert() from public, anon, authenticated;
drop trigger if exists demo_lead_alert on public.demo_leads;
create trigger demo_lead_alert after insert on public.demo_leads for each row execute function public.demo_lead_alert();

-- 8. Accounts: which companies view demos -----------------------------------
-- Companies come from (a) personalised links (?company= or ?r=Name, Company), (b) the lead form,
-- and (c) an IP-to-company lookup (IPLocate) done by the enrich-company Edge Function.
-- Raw IP addresses are never stored: only a salted hash, used to cache lookups and group visits.
alter table public.demo_views add column if not exists company    text;   -- from the link
alter table public.demo_views add column if not exists host_url   text;   -- page the demo was embedded in
alter table public.demo_views add column if not exists ip_hash    text;
alter table public.demo_views add column if not exists ip_company text;
alter table public.demo_views add column if not exists ip_domain  text;
alter table public.demo_views add column if not exists ip_type    text;   -- business, education, government, isp, hosting
create index if not exists demo_views_ip_hash on public.demo_views (ip_hash);

create table if not exists private.ip_company (
  ip_hash text primary key, name text, domain text, type text,
  status text not null default 'pending',          -- pending | done
  looked_up_at timestamptz not null default now()
);
insert into private.settings (key, value) values ('ip_salt', encode(extensions.gen_random_bytes(16), 'hex'))
on conflict (key) do nothing;

drop function if exists public.track_view(uuid, text, int, int, boolean, boolean, boolean, text, text, text, text);
create or replace function public.track_view(
  p_id uuid, p_demo text, p_step int, p_total int,
  p_unlocked boolean, p_completed boolean, p_cta boolean,
  p_path text default null, p_recipient text default null,
  p_device text default null, p_referrer text default null,
  p_company text default null, p_host text default null)
returns void language plpgsql security definer set search_path = public, private, extensions as $$
declare
  is_new boolean; ip text; h text; c record; url text; secret text;
begin
  if not exists (select 1 from demos where id = p_demo) then return; end if;
  is_new := not exists (select 1 from demo_views where id = p_id);
  insert into demo_views as v (id, demo_id, recipient, device, referrer, max_step, total_steps, unlocked, completed, cta_clicked, paths, company, host_url)
  values (p_id, p_demo, left(p_recipient, 80), left(p_device, 20), left(p_referrer, 200),
          greatest(0, least(coalesce(p_step, 0), 500)), greatest(0, least(coalesce(p_total, 0), 500)),
          coalesce(p_unlocked, false), coalesce(p_completed, false), coalesce(p_cta, false),
          case when p_path is null then '{}'::text[] else array[left(p_path, 80)] end,
          nullif(left(trim(p_company), 120), ''), nullif(left(p_host, 300), ''))
  on conflict (id) do update set
    last_seen   = now(),
    seconds     = least(extract(epoch from now() - v.started_at)::int, 86400),
    max_step    = greatest(v.max_step, excluded.max_step),
    total_steps = excluded.total_steps,
    unlocked    = v.unlocked or excluded.unlocked,
    completed   = v.completed or excluded.completed,
    cta_clicked = v.cta_clicked or excluded.cta_clicked,
    paths       = case when p_path is null or coalesce(array_length(v.paths, 1), 0) >= 50
                       then v.paths else v.paths || left(p_path, 80) end
  where v.demo_id = excluded.demo_id;

  if not is_new then return; end if;
  -- Company lookup, first call of a session only.
  begin
    ip := trim(split_part(coalesce(
            current_setting('request.headers', true)::json->>'cf-connecting-ip',
            current_setting('request.headers', true)::json->>'x-forwarded-for', ''), ',', 1));
  exception when others then ip := null; end;
  if coalesce(ip, '') = '' then return; end if;
  h := encode(digest((select value from settings where key = 'ip_salt') || ip, 'sha256'), 'hex');
  update demo_views set ip_hash = h where id = p_id;

  select * into c from ip_company where ip_hash = h;
  if found and (c.status = 'done' and c.looked_up_at > now() - interval '30 days'
                or c.status = 'pending' and c.looked_up_at > now() - interval '1 day') then
    if c.status = 'done' then
      update demo_views set ip_company = c.name, ip_domain = c.domain, ip_type = c.type where id = p_id;
    end if;
    return;
  end if;
  -- Stay inside the free plan: at most 900 lookups a day.
  if (select count(*) from ip_company where looked_up_at > now() - interval '1 day') >= 900 then return; end if;
  select value into url    from settings where key = 'enrich_url';
  select value into secret from settings where key = 'alerts_secret';
  if url is null or secret is null then return; end if;
  insert into ip_company (ip_hash) values (h)
    on conflict (ip_hash) do update set status = 'pending', looked_up_at = now();
  -- The address goes to the lookup function in the request body only; it isn't saved anywhere.
  perform net.http_post(url := url,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-alert-secret', secret),
    body    := jsonb_build_object('ip', ip, 'ip_hash', h));
end $$;
revoke all on function public.track_view(uuid, text, int, int, boolean, boolean, boolean, text, text, text, text, text, text) from public;
grant execute on function public.track_view(uuid, text, int, int, boolean, boolean, boolean, text, text, text, text, text, text) to anon, authenticated;

-- Called by the enrich-company Edge Function (service role only).
create or replace function public.save_ip_company(p_hash text, p_name text, p_domain text, p_type text)
returns void language plpgsql security definer set search_path = public, private as $$
begin
  update ip_company set name = nullif(left(p_name, 160), ''), domain = nullif(lower(left(p_domain, 160)), ''),
         type = nullif(left(p_type, 20), ''), status = 'done', looked_up_at = now()
   where ip_hash = p_hash;
  update demo_views set ip_company = nullif(left(p_name, 160), ''), ip_domain = nullif(lower(left(p_domain, 160)), ''),
         ip_type = nullif(left(p_type, 20), '')
   where ip_hash = p_hash and ip_type is null and started_at > now() - interval '31 days';
end $$;
revoke all on function public.save_ip_company(text, text, text, text) from public, anon, authenticated;
grant execute on function public.save_ip_company(text, text, text, text) to service_role;

insert into private.settings (key, value) values
  ('enrich_url', 'https://YOUR-PROJECT-REF.supabase.co/functions/v1/enrich-company')
on conflict (key) do nothing;
