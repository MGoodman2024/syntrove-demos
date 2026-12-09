# Syntrove Demos

Build click-through product demos from screenshots. Share a link on **demo.syntrove.com**. Prospects don't need to sign in, and you can add a password to demos that show client data.

- **Editors:** anyone with an `@syntrove.com` email. They sign in with an emailed link.
- **Viewers:** anyone with a demo link, at `https://demo.syntrove.com/d/<id>`.
- **Password protection:** the screens, text and notes are encrypted in the browser (AES-256-GCM, key from PBKDF2 with 310,000 iterations). The server only stores ciphertext. Without the password, nobody can view the demo, including Supabase and your host.

Open `index.html` without filling in `config.js` and the app runs in **preview mode**, saving everything in your browser only.

---

## Setup (about 20 minutes)

### 1. Create the backend (Supabase, free tier is fine)
1. Create a project at https://supabase.com.
2. Go to **SQL Editor → New query**, paste in `supabase/schema.sql`, and click **Run**. This creates:
   - the `demos` table
   - the access rules
   - the one-demo-per-link lookup
   - the `demo-assets` storage bucket
3. Go to **Authentication → URL Configuration**:
   - **Site URL:** `https://demo.syntrove.com`
   - **Redirect URLs:** add `https://demo.syntrove.com/**`
4. Go to **Authentication → Providers → Email** and make sure Email is enabled.
   - Optional: turn off "Allow new users to sign up" and invite your team under **Authentication → Users**. Even with sign-up left on, only `@syntrove.com` addresses can see or change demos.
5. Go to **Project Settings → API** and copy the **Project URL** and the **anon public** key.

### 2. Configure the app
Open `config.js` and fill in:
```js
supabaseUrl: "https://YOUR-PROJECT.supabase.co",
supabaseAnonKey: "YOUR-ANON-KEY",
teamEmailDomain: "syntrove.com",
publicBaseUrl: "https://demo.syntrove.com",
```
The anon key is meant to be public. Security comes from the database rules in `schema.sql`.

### 3. Deploy the folder (Vercel or Netlify, both free)
- **Vercel:** `npx vercel` in this folder, or import it from a GitHub repo. `vercel.json` already routes `/d/<id>` links.
- **Netlify:** drag the folder onto https://app.netlify.com/drop. `_redirects` already routes `/d/<id>` links.

### 4. Point demo.syntrove.com at it
1. In Vercel (**Project → Settings → Domains**) or Netlify (**Domain management**), add `demo.syntrove.com`.
2. At your DNS provider, add the record it shows you. This is usually:

   | Type  | Name | Value                                                 |
   |-------|------|-------------------------------------------------------|
   | CNAME | demo | `cname.vercel-dns.com` (or your `*.netlify.app` site) |

3. HTTPS is issued automatically within a few minutes.

### 5. Turn on email alerts (optional, about 10 minutes)
Alerts are sent by a small Supabase Edge Function through [Resend](https://resend.com), which is free for up to 3,000 emails a month.
1. **Set up Resend:**
   - Create a Resend account.
   - Add and verify the domain `syntrove.com`. Resend gives you DNS records to add.
   - Create an API key.
2. **Turn on pg_net:** in Supabase, go to **Database → Extensions** and enable `pg_net`. (`schema.sql` tries to do this too.)
3. **Deploy the function** from this folder, using the [Supabase CLI](https://supabase.com/docs/guides/cli):
   ```bash
   supabase login
   supabase link --project-ref YOUR-PROJECT-REF
   supabase functions deploy demo-alerts --no-verify-jwt
   supabase secrets set RESEND_API_KEY=re_xxx \
     ALERT_SECRET=$(openssl rand -hex 32) \
     ALERT_FROM="Syntrove Demos <demos@syntrove.com>" \
     APP_URL=https://demo.syntrove.com TEAM_EMAIL_DOMAIN=syntrove.com
   ```
   You'll need the `ALERT_SECRET` value again in the next step. To see it, run `supabase secrets list`, or set your own value instead of `$(openssl rand -hex 32)`.
4. **Connect the database to the function.** In the SQL Editor, run the following, with your project ref and the same secret:
   ```sql
   insert into private.settings (key, value) values
     ('alerts_url',    'https://YOUR-PROJECT-REF.supabase.co/functions/v1/demo-alerts'),
     ('alerts_secret', 'SAME-VALUE-AS-ALERT_SECRET')
   on conflict (key) do update set value = excluded.value;
   ```
5. **Check it works:** open a demo, go to **Email alerts**, and click **Send a test email**.

### 6. Try it
1. Open https://demo.syntrove.com and sign in with your work email.
2. Click **Load sample tour** (or **New demo**), then **Share → Copy**.
3. Open the link in a private window to see what a prospect sees.

---

## Using it
- **Add screens:** drop screenshots on the editor, paste with Ctrl/Cmd+V, or click **+ Add screens**. Each screenshot becomes a step.
- **Highlights:** click **+ Highlight**.
  - *Click* to place a pulsing dot with a speech-bubble tooltip.
  - *Drag* to place a spotlight box with a tooltip card.
  - Each highlight can jump to any step when clicked.
- **Intro pop-up:** a centered message before the step's highlights. Use it on step 1 as a welcome.
- **Choose-your-path buttons:** let viewers branch to different steps.
- **Sales-led mode:** **Preview** shows a step list and your presenter notes. You can hide tooltips while you talk. Viewers never receive presenter notes.
- **Branding:** logo, dot/button colour, and the header button (for example "Solutions Start Now!").
- **Password:** under **Access**, choose **Protect with password**. Send the password separately from the link. **It can't be recovered**, so keep it in your password manager.

## View tracking (Insights)
- **Where:** each demo card shows its view count and finish rate. Click **Insights**, from the card or inside the editor, for the full breakdown.
- **What's recorded for each viewing session:**
  - steps reached and whether they finished
  - choose-your-path picks
  - clicks on the header/CTA button
  - time in the demo
  - device (desktop/mobile) and the referring site
  - for password demos, whether they got past the password screen
- **What Insights shows:**
  - headline numbers
  - a step-by-step drop-off chart, with the biggest drop marked
  - views per day and path choices
  - a by-recipient table and recent sessions
  - filters for 7, 30 or 90 days, or all time
- **Personalised links:** in **Share**, type a name like "Jane, Acme Corp". The link gets `?r=Jane...` added, and Insights then shows exactly who opened it and how far they got.
- **What isn't counted:** your own **Preview**, and links opened by teammates while signed in to the editor.
- **What isn't collected:** no cookies, IP addresses or personal data. The only name stored is the one you add to the link.
- **Already set up before this update?** Run `supabase/schema.sql` again. It's safe to re-run and adds the `demo_views` table and the tracking functions.

## Recording demos (Chrome extension)
Download the recorder from **demo.syntrove.com/recorder.html**. It has install steps; it needs desktop Chrome, Edge or Brave.

To use it:
1. Click **Record new demo** and click through the product.
2. Each click saves the screen as it was before the click, with a hotspot on the spot you clicked.
3. Press **Alt+Shift+S** to capture a screen without clicking.
4. Click **Stop and build demo**, then choose a new demo or add the screens to an existing one.

The source is in `extension/`. Rebuild the download with `zip -r syntrove-demo-recorder.zip extension`.

## Video steps, lead forms and personalised text
- **Video steps:** add an MP4 or WebM clip (up to 50 MB) as a step. You can set start and stop times.
- **Lead form:** on any step, choose **Ask viewers for their details**. You can pick the fields; email is always asked.
  - Leads appear in **Insights** (with **Copy as CSV**) and trigger a "New lead" email.
  - The form is skipped when the link already carries the details, for example `…/d/<id>?name=Jane%20Doe&email=jane@acme.com&company=Acme`.
- **Personalised text:** write `{first_name}`, `{name}` or `{company}` in any tooltip or pop-up. The values come from the link (`?first_name=`, `?company=`, or `?r=Jane, Acme`) or from the lead form.

## Embedding a demo on a website
In **Share**, click **Copy embed code** and paste it into the page's HTML. In Wix: **Add → Embed code → Embed HTML**. The code keeps the demo's shape at any width. If you personalise the link first, the embed code is personalised too. Views from embedded demos show in Insights, and Accounts lists the page under **Embedded on**.

## Accounts: which companies viewed your demos
Click **Accounts** in the demo library for one row per company across all demos, like Storylane's account export:
last demo viewed, last view, visits, demos viewed, how far they got, leads, intent, the page the demo was embedded on, and where they came from. **Copy as CSV** and **Download CSV** export it.

- **How companies are identified**, best first:
  - the lead form (company, or the work email's domain)
  - personalised links (`?company=Acme` or `?r=Jane Doe, Acme`)
  - an IP-address lookup by [IPLocate](https://www.iplocate.io). Home, mobile and VPN connections can't be matched and are counted separately.
- **Intent** is High, Medium or Low, from visits, progress, header-button clicks, leads and how recent the last visit was.
- **Your own company** is hidden unless you tick **Include syntrove.com**.

**Setting up the IP lookup:** create a free IPLocate account (1,000 lookups a day), copy the API key, and add it in Supabase under **Edge Functions → Secrets** as `IPLOCATE_API_KEY`. Lookups are cached for 30 days and capped at 900 a day.
**Privacy:** IP addresses are never stored. The database keeps only a salted hash (to cache lookups) and the company name. If you have EU viewers, mention demo analytics in your privacy notice.

## Email alerts
- **Turning them on:** in each demo's settings, under **Email alerts**, choose when to be emailed:
  - someone opens the demo
  - someone finishes it
  - someone clicks the header button
- **Defaults:** new demos alert the person who created them, for personalised links only. Untick **Only for personalised links** to hear about every viewer.
- **What an alert contains:** who it was (the name in the link), how far they got, time spent, device, where they came from, the paths they chose, and an **Open Insights** button.
- **Limits that prevent spam:**
  - at most one "opened" email per recipient per demo every 30 minutes
  - "finished" and "clicked" are sent once per viewing session
  - alerts only go to @syntrove.com addresses
- **Password-protected demos:** these are named by their **internal label** in emails, so the real (encrypted) demo name never leaves the browser.

## Good to know
- Links are unguessable random IDs and aren't listed anywhere. Treat an unprotected link like an unlisted video: anyone who has it can view it.
- Use a password for anything showing real client data. Choose a long one (four or more words), because anyone with the link can guess passwords offline.
- Deleting a demo removes its screens and turns off its link.
