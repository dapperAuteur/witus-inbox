# Changelog

Notable user-facing and contract-affecting changes. Format inspired by [Keep a Changelog](https://keepachangelog.com); versions follow [Semantic Versioning](https://semver.org).

## [Unreleased]

Track E open-source launch prep. Final cut of v0.1.0 happens at the launch tag.

### Added

- Anonymous PostHog product analytics per the WitUS ecosystem standard (`lib/analytics/`, mounted in the root layout). Memory-only persistence, no autocapture, no session replay, no `identify()`; every event carries `app: "inbox"`. Ingest proxied via `/ingest` to the US region. Inert until `NEXT_PUBLIC_POSTHOG_KEY` is set.
- `GET /api/health`: public, unauthenticated uptime-monitor endpoint. Runs a real `select 1` against Neon with a 4-second budget; 200 `{"ok":true,...}` when healthy, 503 `{"ok":false,"error":"database_unreachable"}` otherwise. Never echoes the caught error (a connection failure carries the password) and returns no submission data. Always `no-store`.
- Issue templates (bug, feature, contract-change), PR template, GitHub Actions CI.
- Unit tests for `lib/hmac.ts` and `lib/mailgun-webhook.ts` via vitest.
- Public roadmap at [`docs/roadmap.md`](./docs/roadmap.md).
- `/inbox` list tools: paging (50 per page), five sorts, quick-filter chips with counts (kinds, one per app, High priority, Unread or new, Archived), search over form type and message text as well as name and email, a UTC date range, and the full view in the URL. CSV export follows the same view and gains an `archived_at` column (appended last).
- Archive and unarchive, one (detail page) or many (list checkboxes), plus an Archived view. New nullable column `submission.archived_at`; nothing is deleted, and an inbound submitter reply unarchives. Works without JavaScript (plain form posts to `POST /api/submissions/archive`, which also takes JSON).
- Close, Reopen and Delete. The detail page has an Actions row at the top (Close or Reopen, Archive or Unarchive, Delete…); the list's bulk bar adds Close selected (Reopen selected in the Closed view) and Delete selected…. Delete is permanent and goes through a confirm page (`/inbox/delete`) that names each submission and its reply count; `POST /api/submissions/delete` requires `confirm=delete` and an `ADMIN_EMAIL` session, and removes the replies and the submission in one transaction. `POST /api/submissions/archive` also takes `action=close|reopen` (JSON: `{ ids, action }`; the original `{ ids, archived }` still works). No schema change.
- `docs/deploy-vercel-neon.md`, Schema changes (production): how to apply a schema change by hand before merging it (`db:push` is deliberately not run from CI).
- Generated migrations. `db/migrations/0000_baseline.sql` describes the current schema; `scripts/db/migrate.mjs` (modes `migrate`, `status`, `baseline`) and the **Migrate production database** workflow apply new migrations after every merge to `main` that adds one. Production, built with `db:push`, gets a one-time baseline that records 0000 without running it. Schema changes now ship as `npm run db:generate` files, never `db:push` to production. See `docs/deploy-vercel-neon.md`, Production migrations.
- Spam verdicts. Mark a submission **Likely spam**, **Spam** or **Not spam**, or clear the verdict, on its page or in bulk from the list (`POST /api/submissions/spam`, form or JSON `{ ids, verdict, reason? }`, admin session only). Confirmed spam leaves the default and Archived views; likely spam stays with a badge; the new **Spam** chip (`view=spam`) shows both. Every change writes a row to the new append-only `spam_verdict_event` table (verdict, previous verdict, actor, role, source, optional reason). A verdict never replies, deletes or texts. New nullable columns `submission.spam_verdict`, `spam_verdict_by`, `spam_verdict_at` and enum types `spam_verdict`, `spam_verdict_source`: apply them before deploying (see `docs/deploy-vercel-neon.md`).
- `/inbox/spam-report`: per app and form type counts (total, spam, likely spam, not spam, unjudged) and spam rate for a received-date range, plus link, blank-name, message-length, email-domain and received-via signals for spam against not spam, computed on read. The counts are one `GROUP BY` in the database, exact for any range, and read no name, email or payload; the signals read at most the newest 20,000 rows of the range. `GET /api/inbox/spam-report?from=&to=` exports the per-form counts as CSV with no names, emails or message text.
- The inbox CSV export gains a `spam_verdict` column (appended last). Permanent delete also removes the submission's verdict history, in the same transaction.

### Fixed

- The inbox CSV export (`/api/inbox/export`) now puts an apostrophe before any value that starts with `=`, `+`, `-`, `@`, a tab or a carriage return, so a visitor's name or form type cannot run as a spreadsheet formula when the file is opened. The Spam view makes this export the place where hostile input collects. The spam report's CSV already did this.
- "Sign in with WitUS" now links to an existing account with the same email (the owner's magic-link account) instead of failing with "That account is not linked." WitUS provider only, and only when the IdP asserts `email_verified: true`; an unverified WitUS email gets its own notice. See `lib/sso-linking.ts`.

### Changed

- The default `/inbox` list, the Archived view and their CSV exports now leave out submissions marked **Spam**; the Spam chip shows them. Likely spam stays where it was, with a badge.
- The default `/inbox` list (and the CSV export of it) now hides `closed` submissions, as it hides archived ones. A new **Closed** chip (`status=closed`) shows them, and the Status filter's "All, including Closed" (`status=any`) shows every status. The Status filter's empty option is now labeled "Open (hides Closed)".

- `lib/mailgun.ts` and `lib/sms.ts` no longer fall back to dev-log when `VERCEL_ENV === "production"` and credentials are missing. They return `{ ok: false }` with a sanitized log line, so misconfigured production deploys surface a 502 in the UI instead of a false "Replied" state.

## [0.1.0] — 2026-06-15 (planned, OSS launch)

The first publicly tagged release. Surface as of launch day.

### Receiver

- `POST /api/ingest`: signed-webhook receiver. Verifies HMAC-SHA256 over `${timestamp}.${rawBody}` with a 5-minute replay window and constant-time compare. Per-source `hmac_secret` floor of 32 chars enforced via Zod. Inserts a `submission` row, fires SMS on `priority=high` (Mobile Text Alerts).
- `POST /api/inbound-email`: Mailgun inbound-route receiver. Verifies Mailgun's webhook signature. Extracts the submission UUID from the per-submission Reply-To subaddress (`inbox+<uuid>@<MAILGUN_DOMAIN>`). Inserts an inbound `reply` row and resurfaces the submission to `in_progress` when it had been `replied` or `closed`.
- `POST /api/submissions/[id]/reply`: composer-side outbound. Sends via Mailgun's HTTP API with a per-submission Reply-To.
- `POST /api/submissions/[id]/status`: triage-state transitions.

### Triage UI

- `/auth/sign-in` magic-link sign-in via NextAuth EmailProvider over Mailgun SMTP.
- `/inbox` newest-first list with source / form-type / status filters.
- `/inbox/[id]` payload renderer + status select + reply composer + history (outbound + inbound).
- Single-admin `ADMIN_EMAIL` gate enforced in middleware (`proxy.ts`) AND in the NextAuth `signIn` callback (defense-in-depth).
- Mobile-first at 360px, ARIA-compliant, keyboard-reachable.

### Contract

- Headers: `X-Witus-Source`, `X-Witus-Timestamp`, `X-Witus-Signature: sha256=<hex>`.
- Payload: Zod-validated (`form_type`, `submitter_email?`, `submitter_name?`, `priority?`, `payload`).
- Failure modes: 401 on auth issues, 400 on schema, 500 on DB error. Body always `{"ok":false}` with no diagnostic detail.
- Versioning: v0.1.0 is wire-compatible with the eventual v1; breaking changes go through a 90-day deprecation window.

### Documentation

- `README.md`, `LICENSE` (MIT), `CONTRIBUTING.md`, `SECURITY.md`.
- `docs/webhook-contract.md`: full contract spec with curl example.
- `docs/deploy-vercel-neon.md`: end-to-end Vercel + Neon deploy recipe.
- `docs/roadmap.md`: v0 / v1 / v2 scope.
- `examples/sender.ts`: ~75-line dependency-free TypeScript reference sender.
- `examples/README.md`: integration patterns (Next.js Server Action, Express, other-language).

### Known limitations (v0)

- Single-admin only. Multi-user with per-source ACLs is v2 scope.
- No retry queue on the sender side. Fire-and-forget by design; use a queue if you need durable delivery.
- No automated bounce handling beyond Mailgun's defaults.
- Sender-product wiring backlog has 19 known forms across 10 hosts; only `bam-landing-page` is wired at launch.

### Internals

- Next.js 16 App Router, TypeScript strict, React 19.
- Drizzle ORM with Neon Postgres (pooled for runtime, unpooled for DDL).
- Tailwind v4, `@headlessui/react`, `lucide-react`, `class-variance-authority`.
- NextAuth v4 with EmailProvider via Mailgun SMTP, JWT sessions.
- Vitest for security-path unit tests.

[unreleased]: https://github.com/dapperAuteur/witus-inbox/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/dapperAuteur/witus-inbox/releases/tag/v0.1.0
