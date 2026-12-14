# Deploy on Vercel + Neon

End-to-end recipe to get a working Inbox at `https://your-domain.example` with a Production + Preview environment, signed-webhook ingest, magic-link sign-in, and zero PII bleed between environments. About 30 minutes of Vercel and Neon clicks plus DNS.

This is the path the canonical deployment at [`inbox.witus.online`](https://inbox.witus.online) was built on. If you self-host on a different stack (Fly, Railway, your own Postgres + Mailgun replacements), the Vercel-specific steps swap out, but the env-var contract stays the same.

---

## Prerequisites

- Vercel account ([vercel.com/signup](https://vercel.com/signup), free tier works).
- A custom domain you can edit DNS for (for example, `inbox.your-domain.example`). You can ship a working Inbox on the default `*.vercel.app` URL and add a custom domain later.
- A Mailgun account with a verified sending subdomain (for example, `mg.your-domain.example`) for sign-in magic links and outbound replies. The free 100/day sandbox works for evaluation.
- A locally cloned copy of this repo and Node 24+.
- (Optional) A [Mobile Text Alerts](https://mobile-text-alerts.com) account for SMS on `priority=high` submissions.

---

## 1. Fork and clone

```bash
# Fork on GitHub (UI), then:
git clone https://github.com/<your-handle>/witus-inbox.git
cd witus-inbox
npm install
```

---

## 2. Create the Vercel project

```bash
# From the repo root:
npx vercel link
# Pick or create a Vercel project; let it detect Next.js.
```

Don't deploy yet. Env vars need to land first.

---

## 3. Provision Neon (Production + Preview branches)

The Vercel + Neon Marketplace integration provisions a Postgres database and auto-injects connection-string env vars into your Vercel project.

1. **Vercel dashboard** → your project → **Storage** → **Create Database** → **Neon**.
2. Pick a region (US-East-1 is usually fine; pick closest to your Vercel functions region).
3. **Important configuration** for the integration:
   - **Production database branch**: `main` (default).
   - **Create database branch for deployment** = **Preview**.
   - **Preview branches: empty template, NOT clone of production.** This is the rule from the project's [non-negotiables](../plans/00-descriptions.md) §3. Preview must never carry real PII.
   - **Auto-delete preview branches after 7 days** (or 14; Neon free tier caps branches at ~10).
   - **Custom env prefix** = `STORAGE_`. The receiver code reads `STORAGE_DATABASE_URL` and `STORAGE_DATABASE_URL_UNPOOLED`. If you skip the prefix, you'll need to rename the vars in your code.
4. Save. Vercel injects `STORAGE_DATABASE_URL`, `STORAGE_DATABASE_URL_UNPOOLED`, plus 13 alternative representations the code doesn't use.

### Apply the Drizzle schema to each branch

```bash
# Pull preview env locally so drizzle-kit can target the preview branch:
vercel env pull .env.preview.local --environment=preview
# Push the schema to the preview branch:
set -a; source .env.preview.local; set +a
npm run db:push     # drizzle-kit creates 7 tables + 4 enums
```

Repeat for production:

```bash
vercel env pull .env.production.local --environment=production
set -a; source .env.production.local; set +a
npm run db:push
```

Without this step, the first sign-in attempt will 500 (NextAuth's adapter `getUserByEmail` query fails on a missing `user` table).

---

## 4. Production environment variables

In Vercel → **Settings → Environment Variables → Production**, add:

| Var | Value | Notes |
|---|---|---|
| `NEXTAUTH_URL` | `https://your-domain.example` | Canonical URL with the domain you'll connect in step 7. No trailing slash. |
| `NEXTAUTH_SECRET` | `openssl rand -base64 32` | 32+ random bytes. Distinct from any other env. |
| `EMAIL_SERVER` | `smtp://postmaster@mg.your-domain.example:<password>@smtp.mailgun.org:587` | Mailgun SMTP creds. The username is the Mailgun "SMTP credentials" entry on your sending subdomain; the password is the secret Mailgun shows once at credential-creation. |
| `EMAIL_FROM` | `Inbox <inbox@your-domain.example>` | Header `From:` on outbound mail. The `mg.` subdomain handles delivery; the parent domain is what users see. |
| `ADMIN_EMAIL` | `you@your-domain.example` | The only address that can sign in. Magic links to other addresses get rejected by the auth callback. |
| `MAILGUN_API_KEY` | from Mailgun dashboard | Used by the reply composer for outbound mail via Mailgun's HTTP API. |
| `MAILGUN_DOMAIN` | `mg.your-domain.example` | Same subdomain as `EMAIL_SERVER`. |
| `MAILGUN_WEBHOOK_SIGNING_KEY` | from Mailgun → Sending → Webhooks | Required for inbound reply threading. The `/api/inbound-email` route refuses every request without it. Distinct from `MAILGUN_API_KEY`. |
| `BVC_SUBMISSIONS_EMAIL` | `submissions@your-domain.example` | DR archive address every publisher product also emails. Optional; defaults to a witus-specific address that you'll want to override. |
| `INGEST_SOURCES` | `[{"slug":"my-publisher","hmac_secret":"<openssl rand -hex 32>"}]` | One entry per publisher product. `hmac_secret` MUST be ≥32 chars. |
| `MOBILE_TEXT_ALERTS_API_KEY` | from MTA dashboard | Optional. Without it, `lib/sms.ts` falls back to dev-log. |
| `MOBILE_TEXT_ALERTS_RECIPIENTS` | `["+15551234567"]` | E.164 strings. Optional. |

---

## 5. Preview environment variables

**Critical for PII safety:** preview must not be able to send real email or SMS, and must use distinct secrets from production.

In Vercel → **Settings → Environment Variables → Preview**:

| Var | Value | Notes |
|---|---|---|
| `NEXTAUTH_URL` | _unset_ | Leave blank. NextAuth falls back to `VERCEL_URL` (the per-deploy preview URL) automatically. |
| `NEXTAUTH_SECRET` | a **separate** `openssl rand -base64 32` value | Don't share with prod. Distinct so preview JWTs never validate against prod cookies. |
| `EMAIL_SERVER` | `smtp://nobody:none@localhost:25` | **Non-routable placeholder.** EmailProvider constructs OK; send attempts fail. Preview cannot accidentally email a real submitter. (Or use a Mailtrap or Ethereal capture SMTP if you want to inspect what would have sent.) |
| `EMAIL_FROM` | same string as Production is fine | Header value only; never actually sent in this env. |
| `ADMIN_EMAIL` | same as Production | Diverging weakens the gate. |
| `MAILGUN_API_KEY` | _unset_ | `lib/mailgun.ts` falls back to dev-log. |
| `MAILGUN_DOMAIN` | _unset_ | Same. |
| `INGEST_SOURCES` | a **separate** array with **separate** `hmac_secret` values | Per-environment secrets. Rotating prod never affects preview. |
| `MOBILE_TEXT_ALERTS_API_KEY` | _unset_ | `lib/sms.ts` falls back to dev-log. |
| `STORAGE_DATABASE_URL` / `_UNPOOLED` | injected by the Neon integration | Don't set manually. |

Also turn on **Vercel Preview Protection** (Project → Settings → Deployment Protection): preview deploys then require Vercel SSO or a password. Without this, anyone who guesses a `*.vercel.app` URL can hit your authed routes.

---

## 6. First deploy

```bash
git push origin main          # if your default branch ships to production
# or click "Deploy" in the Vercel dashboard.
```

Watch the build log. Common first-time failures:

| Failure | Fix |
|---|---|
| `Invalid environment variables: <FIELD>: ...` | Required env var missing in the environment Vercel is building for. Add it; Vercel auto-redeploys on env change. |
| `[adapter_error_getUserByEmail] Failed query: select … from "user"` (runtime, after build succeeds) | The Neon branch for that environment is empty. Run `npm run db:push` against it (step 3). |
| `Invalid login: 535 Authentication failed` (runtime, on sign-in) | `EMAIL_SERVER` password placeholder. Generate the real Mailgun SMTP credential and replace it. |

---

## 7. Custom domain (optional)

1. Vercel → your project → **Settings → Domains** → **Add** `inbox.your-domain.example`.
2. Vercel shows the CNAME / A record value. Add it at your DNS provider.
3. Wait for DNS propagation (a few minutes typically).
4. Update `NEXTAUTH_URL` in Production to `https://inbox.your-domain.example` if you didn't already.
5. **DKIM/SPF for Mailgun.** In your DNS provider, add the records Mailgun showed you when you set up `mg.your-domain.example`: typically one TXT for SPF (`v=spf1 include:mailgun.org ~all`) and one TXT for DKIM. If these aren't in place, magic-link emails will land in Spam (or be silently dropped) by Gmail/Outlook.
6. **MX records for inbound** (only if you want submitter-reply threading). Add Mailgun's two MX records to `mg.your-domain.example` (`10 mxa.mailgun.org`, `10 mxb.mailgun.org`). Without these, Mailgun cannot accept inbound mail for your subdomain and Step 7b's route will never fire.

---

## 7a. Inbound route for submitter-reply threading (optional)

If you want submitter replies to appear in the Inbox triage UI as a threaded conversation (instead of routing to your DR archive Gmail and being invisible to the Inbox), configure a Mailgun route:

1. Vercel → **Settings → Environment Variables → Production** → set `MAILGUN_WEBHOOK_SIGNING_KEY` (from Mailgun → Sending → Webhooks).
2. Mailgun dashboard → **Receiving → Routes → Create Route**:
   - **Filter expression:** `match_recipient("^inbox\\+.+@mg.your-domain.example$")`
   - **Action:** `forward("https://inbox.your-domain.example/api/inbound-email")` and `stop()`
   - **Priority:** 0
3. Save. Send a test reply to a submission and verify it lands as an inbound row in the detail view's history section.

If `MAILGUN_WEBHOOK_SIGNING_KEY` is unset on your deploy, the inbound route silently 503s every request from Mailgun, so the conversation falls back to your DR archive Gmail. That's a reasonable opt-out: leave the env var unset and you'll get the simpler one-way behavior.

---

## 8. Wire your first publisher product

Server-side (in your publisher product's repo):

```ts
import { sendToInbox } from "./lib/inbox-sender"; // copy from witus-inbox/examples/sender.ts

await sendToInbox({
  inboxUrl:    process.env.INBOX_INGEST_URL!,    // https://inbox.your-domain.example/api/ingest
  sourceSlug:  process.env.INBOX_SOURCE_SLUG!,   // "my-publisher"; must match INGEST_SOURCES on the receiver
  hmacSecret:  process.env.INBOX_INGEST_SECRET!, // identical string to receiver's INGEST_SOURCES[i].hmac_secret
  submission:  {
    form_type: "contact",
    submitter_email: form.email,
    submitter_name: form.name,
    payload: form,
  },
});
```

The publisher's `INBOX_INGEST_SECRET` (per environment) MUST be identical to the receiver's matching `INGEST_SOURCES` entry's `hmac_secret`. See [`examples/README.md`](../examples/README.md) for Server Action and Express patterns.

---

## 9. Sanity check

From a fresh shell, against your live production URL:

```bash
SECRET="<the production hmac_secret for your slug>"
SOURCE="my-publisher"
INBOX="https://inbox.your-domain.example/api/ingest"

BODY='{"form_type":"smoke","submitter_email":"you@your-domain.example","priority":"normal","payload":{"hi":"there"}}'
TIMESTAMP=$(date +%s)
SIG=$(printf '%s.%s' "$TIMESTAMP" "$BODY" | openssl dgst -sha256 -hmac "$SECRET" -hex | awk '{print $2}')

curl -i -X POST "$INBOX" \
  -H "Content-Type: application/json" \
  -H "X-Witus-Source: $SOURCE" \
  -H "X-Witus-Timestamp: $TIMESTAMP" \
  -H "X-Witus-Signature: sha256=$SIG" \
  --data-raw "$BODY"
```

Expect `200 {"ok":true,"id":"<uuid>"}`. Then sign in at `https://inbox.your-domain.example/auth/sign-in`; the smoke-test row should appear in the inbox list.

---

## Recurring operations

- **Add a new publisher product:** add an entry to `INGEST_SOURCES` (per environment), distribute the matching secret to the publisher's env, redeploy.
- **Rotate an HMAC secret:** generate fresh, update **both** the receiver and the publisher in lockstep, redeploy both. After rotation, delete any stale preview Neon branches that may still hold the old secret; they'd accept old-signature replays until expiry.
- **Rotate `NEXTAUTH_SECRET`:** invalidates every active session in that environment. Pick a low-traffic window. Recommend every 90 days.
- **Deal with Spam-routing of sign-in emails:** mark the first one "Not spam" on each operator account. Subsequent magic links from the same sender + recipient pair land in Inbox.

### Schema changes (production)

This repo has no migration files yet: `npm run db:push` (drizzle-kit push) compares `db/schema.ts` with the database and runs the difference. It is **run by hand, not from CI**, on purpose: push can drop a column that was removed from the schema without asking, so it needs a person reading the statements first. Moving to generated migrations (a baseline `0000`, then a merge-to-main workflow) is backlog item P3 in the witus repo's `plans/future/post-deploy-automation-backlog-2026-10-28.md`.

**Order: push the schema first, then merge.** Keep schema changes additive (a new nullable column, a new table) so the code already on production keeps working on the new schema; then the merge's deploy finds the column waiting and nothing answers 500 in between.

From a checkout of the branch that changes the schema:

```bash
# drizzle.config.ts reads STORAGE_DATABASE_URL_UNPOOLED from .env.local by itself,
# so nothing is exported or pasted. Make sure .env.local holds the PRODUCTION direct string.
npm run db:push        # read the statements it prints before you confirm
```

Do not build the connection string on the command line (for example `export STORAGE_DATABASE_URL_UNPOOLED="$(neon connection-string ...)"`): if the lookup fails, for instance because the Neon CLI is signed in to another organization, the shell can print the URL, password included. Keep the direct string in `.env.local` (from the Neon console, **Connect**, pooling off, or `vercel env pull .env.production.local --environment=production` when the variable is not marked Sensitive). A variable already exported in the shell wins over `.env.local`.

Expected output for the 2026-10-29 change: one `ALTER TABLE "submission" ADD COLUMN "archived_at" timestamp with time zone;`. Check it read-only afterwards with `select count(*) from submission where archived_at is not null;` (0 until something is archived). Running it again prints "No changes detected".

The 2026-10-30 change (Close, Reopen, permanent Delete) has **no schema change**: `closed` was already a `submission_status` value, and the delete route removes the submission's `reply` rows itself, in the same transaction, so it does not depend on the foreign key's `ON DELETE CASCADE` being present. `npm run db:push` from that branch prints "No changes detected" once the 2026-10-29 `archived_at` column is in; if it prints the `archived_at` statement instead, that earlier step was never run, and `/inbox` errors until it is.

#### 2026-12-09: spam verdicts (additive, run before merging `feat/spam-verdicts`)

The branch adds two enum types (`spam_verdict`: `likely_spam`, `spam`, `not_spam`; `spam_verdict_source`: `inbox-ui`, `triage-agent`), three nullable columns on `submission` (`spam_verdict`, `spam_verdict_by`, `spam_verdict_at`) and an append-only table `spam_verdict_event` with one index. Nothing existing changes. The code on `main` before the merge does not read any of it, so it can run first; it **must** run first, because the branch's `/inbox` reads `spam_verdict` and answers with an error until the column exists.

Either way below gives the same schema (checked on 2026-12-09 against a local Postgres: the SQL's result and `drizzle-kit export` of `db/schema.ts` dump identically).

**A. `npm run db:push`** from a checkout of the branch, as above. Expected statements, in some order: two `CREATE TYPE`, three `ALTER TABLE "submission" ADD COLUMN ...`, one `CREATE TABLE "spam_verdict_event"`, one `ALTER TABLE ... ADD CONSTRAINT "spam_verdict_event_submission_id_submission_id_fk" ... ON DELETE cascade`, one `CREATE INDEX "spam_verdict_event_submission_id_idx"`. Anything else (a `DROP`, or the `archived_at` statement) means production differs from `db/schema.ts` in another way: stop and find out why before confirming.

**B. Plain SQL with `psql`**, the same statements made safe to run twice, in one transaction. The direct string is read from `.env.local` by Node, never typed:

```bash
DB="$(node -e 'process.loadEnvFile(".env.local"); process.stdout.write(process.env.STORAGE_DATABASE_URL_UNPOOLED)')"
psql "$DB" -v ON_ERROR_STOP=1 <<'SQL'
BEGIN;
SET LOCAL lock_timeout = '5s';
DO $$ BEGIN
  IF to_regtype('public.spam_verdict') IS NULL THEN
    CREATE TYPE "public"."spam_verdict" AS ENUM('likely_spam', 'spam', 'not_spam');
  END IF;
  IF to_regtype('public.spam_verdict_source') IS NULL THEN
    CREATE TYPE "public"."spam_verdict_source" AS ENUM('inbox-ui', 'triage-agent');
  END IF;
END $$;
ALTER TABLE "submission" ADD COLUMN IF NOT EXISTS "spam_verdict" "spam_verdict";
ALTER TABLE "submission" ADD COLUMN IF NOT EXISTS "spam_verdict_by" text;
ALTER TABLE "submission" ADD COLUMN IF NOT EXISTS "spam_verdict_at" timestamp with time zone;
CREATE TABLE IF NOT EXISTS "spam_verdict_event" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "submission_id" uuid NOT NULL,
  "verdict" "spam_verdict",
  "previous_verdict" "spam_verdict",
  "actor" text NOT NULL,
  "role" text NOT NULL,
  "source" "spam_verdict_source" NOT NULL,
  "reason" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "spam_verdict_event_submission_id_submission_id_fk"
    FOREIGN KEY ("submission_id") REFERENCES "public"."submission"("id") ON DELETE cascade ON UPDATE no action
);
CREATE INDEX IF NOT EXISTS "spam_verdict_event_submission_id_idx"
  ON "spam_verdict_event" USING btree ("submission_id", "created_at");
COMMIT;
SQL
unset DB
```

Check it read-only afterwards: `select count(*) from submission where spam_verdict is not null;` is 0 until someone marks a row, and `select count(*) from spam_verdict_event;` is 0 too. `npm run db:push` from the branch then prints "No changes detected".

**To back it out:** revert the merge first and let that deploy finish (the branch's pages read these columns), then drop in the reverse order: `DROP TABLE IF EXISTS "spam_verdict_event"; ALTER TABLE "submission" DROP COLUMN IF EXISTS "spam_verdict_at", DROP COLUMN IF EXISTS "spam_verdict_by", DROP COLUMN IF EXISTS "spam_verdict";` then `DROP TYPE IF EXISTS "public"."spam_verdict_source"; DROP TYPE IF EXISTS "public"."spam_verdict";`. That discards every verdict and its history, so export them first if they matter (`\copy (select * from spam_verdict_event) to 'events.csv' csv header`).

**Why no migrate workflow for this change:** the post-deploy automation rule wants a merge-to-main workflow for every migration, but this repo has no migration history. A workflow that ran `drizzle-kit push` unattended could drop a column, and generated migrations need a baseline `0000` that matches production first (backlog item P3 above). Until that baseline lands, schema changes stay manual and are written up here.

---

## What this guide doesn't cover

- Self-hosting on Fly, Railway, or Docker. The env-var contract carries over; the deploy mechanics swap out.
- Replacing Mailgun with another provider such as Postmark or Amazon SES. `EMAIL_SERVER` accepts any SMTP URL; for the reply composer's HTTP API path, `lib/mailgun.ts` would need a sibling for the new provider.
- Replacing Neon with another Postgres. Change `STORAGE_DATABASE_URL` to your provider's URL; `db:push` will run if the SQL surface is compatible. The receiver itself is plain Postgres with JSONB, no Neon-specific features.
- Multi-tenant setups. The receiver is single-operator on purpose. See [CONTRIBUTING.md](../CONTRIBUTING.md) for scope.
