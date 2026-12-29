import {
  constants,
  closeSync,
  fstatSync,
  openSync,
  readFileSync,
} from "node:fs";
import path from "node:path";

import { Clock, Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { call } from "iii-effect";
import { defineFunction } from "iii-effect/contract";

import { aliases } from "./aliases.ts";
import { servedKey } from "./incidents.ts";
import { Digest, Notice, sealSummary } from "./notice.ts";
import type { Target } from "./notice.ts";
import type { Delivery, DeliveryResult } from "./outbox.ts";
import { paidUsage } from "./readings.ts";
import { actionLines, weeklyActions } from "./weekly-actions.ts";
import type { WeeklyActions } from "./weekly-actions.ts";

// Stock Slack's PostMessageReq and flattened SlackResponse. Do not send
// extra parameters. The operator supplies a bot-only default workspace.
const timestamp = Schema.String.check(Schema.isPattern(/^\d{10,12}\.\d{6}$/u));
const postMessage = defineFunction({
  description: "Post one Watch notice to the configured operations channel.",
  id: "slack::chat::post-message",
  input: Schema.Struct({
    channel: Schema.String,
    text: Schema.String,
    thread_ts: Schema.optionalKey(timestamp),
  }),
  output: Schema.Struct({
    ok: Schema.Literal(true),
    channel: Schema.String,
    ts: timestamp,
  }),
});

const roster = Schema.fromJsonString(
  Schema.Array(
    Schema.String.check(Schema.isPattern(/^[a-z][a-z0-9-]{0,47}$/u))
  ).check(Schema.isUnique(), Schema.isMaxLength(1024))
);
const parseRoster = Schema.decodeUnknownSync(roster);
const slots = () => {
  const file = process.env.POOL_WATCH_ROSTER_FILE;
  if (file === undefined || !path.isAbsolute(file)) {
    return [];
  }
  try {
    const fd = openSync(
      file,
      constants.O_RDONLY + constants.O_NOFOLLOW + constants.O_NONBLOCK
    );
    try {
      const stat = fstatSync(fd);
      if (
        stat.isFile() &&
        stat.uid === process.geteuid?.() &&
        stat.nlink === 1 &&
        stat.mode % 64 === 0 &&
        stat.size <= 65_536
      ) {
        return parseRoster(readFileSync(fd, "utf-8"));
      }
    } finally {
      closeSync(fd);
    }
  } catch {
    return [];
  }
  return [];
};

export const digestActions = (config: Target) => weeklyActions(config, slots());

/** What a notice is about, as far as only the incident can tell. */
interface Subject {
  readonly slot?: string | undefined;
  /** Out because of paid use: one account, or every one of the provider. */
  readonly paid?: "account" | "provider";
}

// Never send the stored incident key or alias. Only a configured slot
// whose two bindings match the incident may be shown.
export const subjectOf = (item: Delivery) =>
  Effect.gen(function* lookup() {
    if (item.kind === "digest" || item.incidentId === null) {
      return {};
    }
    const sql = yield* SqlClient.SqlClient;
    const [row] = yield* sql<{
      kind: string;
      provider: string;
      signal_key: string;
    }>`SELECT kind,provider,signal_key FROM watch_incidents WHERE incident_id=${item.incidentId}
      AND kind IN ('disconnected',${paidUsage})`;
    if (!row) {
      return {};
    }
    if (row.signal_key === servedKey(row.provider)) {
      return { paid: "provider" } satisfies Subject;
    }
    const isPaid = row.kind === paidUsage;
    if (!isPaid && item.kind === "recovery") {
      return {};
    }
    const names = yield* aliases;
    const slot = slots().find(
      (label) =>
        names.incident(row.provider, names.account(row.provider, label)) ===
        row.signal_key
    );
    return (isPaid ? { paid: "account", slot } : { slot }) satisfies Subject;
  });

const uuid = Schema.is(Schema.String.check(Schema.isUUID(4)));
const parseDigest = Schema.decodeUnknownSync(Schema.fromJsonString(Digest), {
  onExcessProperty: "error",
});

const spends = {
  claude: {
    why: "Extra usage is on, so use beyond the plan would be paid",
    act: "Turn Extra usage off in the account's settings",
  },
  codex: {
    why: "It can spend credits, and Codex does that by itself once the plan is used up",
    act: "Use the credits up elsewhere and turn automatic reload off, or ask the workspace's owner",
  },
} as const;

// These travel as a disconnect, the one kind of notice about an account that
// the previous release can read. Only the incident says what it really is.
const paidSummary = (
  { action, provider: name }: { action: string; provider: string },
  { paid, slot }: Subject,
  signInUrl: string
) => {
  const who = slot === undefined ? "A slot" : `Slot ${slot}`;
  if (action === "recovered") {
    return paid === "provider"
      ? "An account serves again."
      : `${who} is used again, as far as its plan goes.`;
  }
  const { why, act } = name === "claude" ? spends.claude : spends.codex;
  return paid === "provider"
    ? `Nobody can use ${name} now. None of its accounts serves, and at least one is left out because use beyond its plan would be paid. ${act}, or sign in another account: ${signInUrl}`
    : `${who} is left out on purpose. ${why}. ${act}. Then it is used again without a new sign-in.${slot === undefined ? ' "leftOut" in the operator report says which one.' : ""}`;
};

// Without a name the message says where one is found.
const whichOne = (slot: string | undefined) =>
  slot === undefined
    ? ' See "accountsOut" in the operator report for which one.'
    : "";

// An account whose sign-in Claude refused can be in both lists.
const staleReadings = (name: string) =>
  name === "claude"
    ? 'Readings stale or unavailable. Look first at "accountsOut" in the operator report: an account there may need a new sign-in. One that is only in "usagePages", with "answered": false, waits for Claude\'s usage page. Leave it alone: a new sign-in does not help.'
    : 'Readings stale or unavailable. Look first at "accountsOut" in the operator report: an account may need a new sign-in.';

const summary = (
  notice: typeof Notice.Type,
  config: Target,
  about: Subject,
  now: number
) => {
  if (notice.kind === "usage_seals") {
    return sealSummary(notice.since);
  }
  const { kind, action, additional, reset, severity } = notice;
  if (about.paid !== undefined) {
    return paidSummary(notice, about, config.signInUrl);
  }
  const { slot } = about;
  switch (kind) {
    case "disconnected": {
      if (action === "recovered") {
        return "Slot reconnected.";
      }
      const who = slot === undefined ? "Slot" : `Slot ${slot}`;
      if (notice.guidance === "reconcile_first") {
        return `${who} disconnected. Credential renewal was interrupted.${whichOne(slot)} Disconnect it with pools admin disconnect, then sign in again at ${config.signInUrl}`;
      }
      return `${who} disconnected.${whichOne(slot)} Sign in: ${config.signInUrl}`;
    }
    case "heartbeat": {
      return action === "recovered"
        ? "Inventory reporting again."
        : "No current inventory.";
    }
    case "readings": {
      return action === "recovered"
        ? "Readings current again."
        : staleReadings(notice.provider);
    }
    case "capacity": {
      if (action === "recovered") {
        return "Capacity pressure cleared.";
      }
      const pressure =
        severity === "critical" ? "exhausted or near exhaustion" : "low";
      const stale =
        notice.guidanceUntil === null || notice.guidanceUntil <= now;
      const suggestion =
        stale || additional === null
          ? ""
          : ` Suggested additional accounts: ${additional}.`;
      const calendar =
        stale || reset === null || reset <= now
          ? ""
          : ` Scheduled calendar reset: ${new Date(reset).toISOString()}.`;
      return `At detection, current or forecast capacity: ${pressure}.${suggestion}${calendar}`;
    }
    default: {
      return "";
    }
  }
};

const render = (
  parseNotice: (payload: string) => typeof Notice.Type,
  item: Delivery,
  config: Target,
  about: Subject,
  now: number,
  current: WeeklyActions | undefined
) => {
  if (!uuid(item.eventId) || item.payload.length > 12_000) {
    return;
  }
  const footer = `On-call: ${config.owner} · Runbook: ${config.runbookUrl}\nEvent ${item.eventId}`;
  if (item.kind === "digest") {
    const { week, verdicts } = parseDigest(item.payload);
    if (
      item.incidentId !== null ||
      item.threadTs !== null ||
      verdicts.some((v) => !config.providers.includes(v.provider))
    ) {
      return;
    }
    const lines = verdicts.map((v) => {
      const outcome = v.disconnected
        ? "disconnect observed"
        : "no disconnect observed";
      return `${v.provider}: ${outcome}, coverage ${v.coverage}`;
    });
    lines.push(...actionLines(current, week, now, config));
    return `INFO · Service checks for week starting ${week}\n${lines.join("\n")}\n${footer}`;
  }
  const n = parseNotice(item.payload);
  if (
    !uuid(item.incidentId) ||
    (item.kind === "recovery") !== (n.action === "recovered") ||
    (n.kind === "usage_seals" &&
      ((n.since === null) !== (n.action === "recovered") ||
        (n.since !== null && (n.since % 900_000 !== 0 || n.since > now)))) ||
    (n.kind === "heartbeat" || n.kind === "usage_seals"
      ? n.provider !== "pool"
      : !config.providers.includes(n.provider))
  ) {
    return;
  }
  const heading =
    n.action === "recovered" ? "RECOVERED" : n.severity.toUpperCase();
  return `${heading} · ${n.provider} · ${n.action}. ${summary(n, config, about, now)}\nIncident ${item.incidentId}\n${footer}`;
};

const retry = { kind: "failed", failure: "transient" } as const;

export const sender = (schema: typeof Notice | (typeof Notice.members)[0]) => {
  const parseNotice = Schema.decodeUnknownSync(Schema.fromJsonString(schema), {
    onExcessProperty: "error",
  });
  return (
    item: Delivery,
    config: Target,
    about: Subject = {},
    current?: WeeklyActions,
    stopping?: AbortSignal
  ) =>
    Effect.gen(function* send() {
      const text = render(
        parseNotice,
        item,
        config,
        about,
        yield* Clock.currentTimeMillis,
        current
      );
      if (text === undefined || config.functionId !== postMessage.id) {
        return retry;
      }
      if (stopping?.aborted === true) {
        return yield* Effect.interrupt;
      }
      const result = yield* call(
        postMessage,
        item.threadTs === null
          ? { channel: config.channel, text }
          : { channel: config.channel, text, thread_ts: item.threadTs },
        { timeout: "5 seconds", dispatch: "remote" }
      );
      return result.channel === config.channel
        ? ({ kind: "sent", threadTs: result.ts } as const)
        : retry;
    }).pipe(
      Effect.timeout("5 seconds"),
      // Swallowed on purpose: the outbox records the failure and alerts without logging private receiver errors.
      Effect.catchCause(() =>
        stopping?.aborted === true
          ? Effect.interrupt
          : Effect.succeed<DeliveryResult>(retry)
      )
    );
};

export const deliver = sender(Notice);
