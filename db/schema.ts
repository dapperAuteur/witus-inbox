import {
  pgTable,
  pgEnum,
  text,
  timestamp,
  uuid,
  jsonb,
  primaryKey,
  integer,
  index,
} from "drizzle-orm/pg-core";
import type { AdapterAccount } from "next-auth/adapters";

export const submissionStatus = pgEnum("submission_status", [
  "new",
  "in_progress",
  "replied",
  "waiting",
  "closed",
]);

export const submissionPriority = pgEnum("submission_priority", [
  "normal",
  "high",
]);

export const receivedVia = pgEnum("received_via", [
  "webhook",
  "email",
  "manual",
]);

export const replyDirection = pgEnum("reply_direction", [
  "outbound",
  "inbound",
]);

/**
 * The operator's spam call on a submission (added 2026-12-09). NULL on the
 * submission means nobody has judged it yet. `likely_spam` stays in the default
 * list with a badge until someone confirms it; `spam` leaves the default list for
 * the Spam view. Nothing is deleted, replied to or texted because of a verdict.
 */
export const spamVerdict = pgEnum("spam_verdict", [
  "likely_spam",
  "spam",
  "not_spam",
]);

/**
 * Where a verdict came from. `inbox-ui` is the operator's buttons (phase 1).
 * `triage-agent` is reserved for the WitUS Triage Agent posting its spam
 * classification back as `likely_spam` (phase 2, plans/03, not built yet).
 */
export const spamVerdictSource = pgEnum("spam_verdict_source", [
  "inbox-ui",
  "triage-agent",
]);

export const submissions = pgTable("submission", {
  id: uuid("id").defaultRandom().primaryKey(),
  source: text("source").notNull(),
  formType: text("form_type").notNull(),
  submitterEmail: text("submitter_email"),
  submitterName: text("submitter_name"),
  payload: jsonb("payload").notNull(),
  status: submissionStatus("status").notNull().default("new"),
  priority: submissionPriority("priority").notNull().default("normal"),
  receivedVia: receivedVia("received_via").notNull().default("webhook"),
  receivedAt: timestamp("received_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  threadId: text("thread_id"),
  // W3C trace context captured from the sending app's request (format-validated in the ingest
  // route). Lets the async hop to the triage agent continue the same distributed trace instead of
  // starting a fresh one. Trace ID + span ID + flags only — never request bodies or other headers.
  // NULL for pre-existing rows and for senders that don't propagate a trace.
  traceparent: text("traceparent"),
  tracestate: text("tracestate"),
  // Set when the operator archives the row; NULL means it is in the active list.
  // Archiving never deletes: the row, its replies and its status are kept, and
  // unarchiving sets this back to NULL. An inbound reply from the submitter also
  // clears it (app/api/inbound-email), so an archived thread resurfaces.
  archivedAt: timestamp("archived_at", { withTimezone: true }),
  // The current spam verdict and who set it when (lib/spam.ts). All three are
  // NULL until someone judges the row, and go back to NULL on Clear. The full
  // history, including every Clear, is in spam_verdict_event.
  spamVerdict: spamVerdict("spam_verdict"),
  spamVerdictBy: text("spam_verdict_by"),
  spamVerdictAt: timestamp("spam_verdict_at", { withTimezone: true }),
});

/**
 * Append-only history of every spam verdict change: one row per change, never
 * updated. `verdict` NULL means the verdict was cleared. The app only inserts
 * here; rows go away only with their submission (permanent delete), which is why
 * the report asks the operator to mark spam rather than delete it.
 */
export const spamVerdictEvents = pgTable(
  "spam_verdict_event",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    submissionId: uuid("submission_id")
      .notNull()
      .references(() => submissions.id, { onDelete: "cascade" }),
    verdict: spamVerdict("verdict"),
    previousVerdict: spamVerdict("previous_verdict"),
    /** The signed-in operator's email, or the agent's name for `triage-agent`. */
    actor: text("actor").notNull(),
    /** `admin` for the Inbox operator; `agent` is reserved for phase 2. */
    role: text("role").notNull(),
    source: spamVerdictSource("source").notNull(),
    reason: text("reason"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index("spam_verdict_event_submission_id_idx").on(t.submissionId, t.createdAt),
  ]
);

export const replies = pgTable("reply", {
  id: uuid("id").defaultRandom().primaryKey(),
  submissionId: uuid("submission_id")
    .notNull()
    .references(() => submissions.id, { onDelete: "cascade" }),
  body: text("body").notNull(),
  sentAt: timestamp("sent_at", { withTimezone: true }).notNull().defaultNow(),
  mailgunMessageId: text("mailgun_message_id"),
  direction: replyDirection("direction").notNull().default("outbound"),
  sentByEmail: text("sent_by_email"),
});

export const webhookSources = pgTable("webhook_source", {
  id: uuid("id").defaultRandom().primaryKey(),
  slug: text("slug").notNull().unique(),
  hmacSecret: text("hmac_secret").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

/** NextAuth tables. Standard @auth/drizzle-adapter shape. */
export const users = pgTable("user", {
  id: text("id")
    .primaryKey()
    .$defaultFn(() => crypto.randomUUID()),
  name: text("name"),
  email: text("email").notNull().unique(),
  emailVerified: timestamp("emailVerified", { mode: "date", withTimezone: true }),
  image: text("image"),
});

export const accounts = pgTable(
  "account",
  {
    userId: text("userId")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    type: text("type").$type<AdapterAccount["type"]>().notNull(),
    provider: text("provider").notNull(),
    providerAccountId: text("providerAccountId").notNull(),
    refresh_token: text("refresh_token"),
    access_token: text("access_token"),
    expires_at: integer("expires_at"),
    token_type: text("token_type"),
    scope: text("scope"),
    id_token: text("id_token"),
    session_state: text("session_state"),
  },
  (account) => [
    primaryKey({ columns: [account.provider, account.providerAccountId] }),
  ]
);

export const sessions = pgTable("session", {
  sessionToken: text("sessionToken").primaryKey(),
  userId: text("userId")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  expires: timestamp("expires", { mode: "date", withTimezone: true }).notNull(),
});

export const verificationTokens = pgTable(
  "verificationToken",
  {
    identifier: text("identifier").notNull(),
    token: text("token").notNull(),
    expires: timestamp("expires", { mode: "date", withTimezone: true }).notNull(),
  },
  (vt) => [primaryKey({ columns: [vt.identifier, vt.token] })]
);
