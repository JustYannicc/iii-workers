import { randomUUID } from "node:crypto";

import { Clock, Effect } from "effect";
import { implement } from "iii-effect";
import { schedule } from "iii-effect-adapters/schedule";

import {
  DeliveryExpired,
  DeliveryPending,
  DeliveryUnknown,
  NotificationLinkRefused,
  NotificationIdRequired,
  OutboxUnavailable,
  deliveryStatus,
} from "./contracts.ts";
import type { notify } from "./contracts.ts";
import { noticeFor, prepare, publish } from "./ntfy.ts";
import { generation, receiptKey, retract, route } from "./receipts.ts";
import { refreshStatus } from "./status-change.ts";
import { forget, lookup, replace, rows } from "./store.ts";
import type { Payload, Row } from "./store.ts";

const day = 86_400_000;
/** How long iii shows a notice nobody took back. */
export const SHOWN_MS = 14 * day;
/** How long the device is asked to dismiss one that is over, once a minute. */
const RETRACT_MS = 3_600_000;
/** What stays with a notice through every state of its delivery. */
const kept = ({ chat, notice }: Row) => ({
  ...(chat !== undefined && { chat }),
  ...(notice !== undefined && { notice }),
});
/**
 * Chats end many times a day. One that is off the device, or never reached it, needs its receipt no longer
 * than its sender may ask again.
 */
const isPastChat = ({ chat, created, state }: Row, now: number) =>
  chat !== undefined &&
  created <=
    now - (state === "withdrawn" || state === "pending" ? 2 * day : SHOWN_MS);
let storageFailure = false;
let failures = 0;
const failed = () =>
  Effect.sync(() => {
    storageFailure = true;
    failures += 1;
  });

/** It was taken back while it was on its way: what came of the attempt decides how. */
const settleOver = (sent: Row, send: typeof publish) =>
  Effect.gen(function* takeBackSent() {
    const current = yield* lookup(sent.key);
    if (current?.over === undefined) {
      return;
    }
    const { generation: instance, receipt } = sent;
    const settled: Row =
      sent.state === "accepted"
        ? {
            ...current,
            ...(instance !== undefined && { generation: instance }),
            receipt,
            state: "accepted",
          }
        : { ...current, state: "withdrawn" };
    if ((yield* replace(settled, current)) && settled.state === "accepted") {
      yield* retract(settled, send);
    }
  });

export const attempt = (
  row: Row,
  payload: Payload,
  now: number,
  previous?: Row,
  send = publish
) =>
  Effect.gen(function* tryOnce() {
    // A committed reservation is a tombstone even when the worker dies mid-request.
    const claim: Row = {
      key: row.key,
      created: row.created,
      expires: row.expires,
      attempts: row.attempts + 1,
      receipt: "",
      state: "unknown",
      retry: 0,
      ...kept(row),
    };
    if (!(yield* replace(claim, previous))) {
      return yield* new DeliveryUnknown({});
    }
    const dated =
      previous?.payload && payload.click === undefined
        ? {
            ...payload,
            message: `As of ${new Date(row.created).toISOString()} · ${
              payload.message
            }`,
          }
        : payload;
    const instance = yield* generation;
    const result = yield* send(route(), dated);
    if (result.kind === "unknown") {
      return claim;
    }
    let next: Row;
    if (result.kind === "accepted") {
      next = {
        ...claim,
        state: "accepted",
        generation: instance,
        receipt: result.receipt,
      };
    } else {
      const pending: Row = {
        ...claim,
        state: "pending",
        retry: now + Math.min(900_000, 5000 * 2 ** Math.min(8, row.attempts)),
      };
      // Inbox owns the next attempt while its item is open. Never store decision links.
      next = row.retry === -1 ? pending : { ...pending, payload };
    }
    if (!(yield* replace(next, claim))) {
      yield* settleOver(next, send);
      return yield* new DeliveryUnknown({});
    }
    return next;
  });

const resume = (
  row: Row,
  now: number,
  send = publish,
  callerPayload?: Payload
) =>
  Effect.gen(function* retry() {
    if (row.state !== "pending") {
      return row;
    }
    if (now >= row.expires) {
      const expired: Row = {
        key: row.key,
        created: row.created,
        attempts: row.attempts,
        expires: row.expires,
        state: "expired",
        receipt: "",
        retry: 0,
        ...kept(row),
      };
      if (!(yield* replace(expired, row))) {
        return yield* new DeliveryUnknown({});
      }
      return expired;
    }
    if (row.retry > now) {
      return row;
    }
    if (row.payload) {
      return yield* attempt(row, row.payload, now, row, send);
    }
    if (callerPayload) {
      return yield* attempt(
        { ...row, retry: -1 },
        callerPayload,
        now,
        row,
        send
      );
    }
    return row;
  });

export const enqueue = (
  caller: string,
  input: typeof notify.input.Type,
  send = publish
) =>
  Effect.gen(function* sendNotice() {
    const payload = prepare(
      caller,
      input,
      process.env.INBOX_DECIDE_URL ?? "",
      process.env.NOTIFY_CONSOLE_URL ?? ""
    );
    if (!payload) {
      return yield* new NotificationLinkRefused({});
    }
    // `apps` tells of a pause once and has nothing to try again with: each of its notices is a new one.
    const made = caller === "apps" && input.deliveryId === undefined;
    const id = made ? randomUUID() : input.deliveryId;
    if (id === undefined || id.trim() === "" || id.length > 512) {
      return yield* new NotificationIdRequired({});
    }
    const key = receiptKey(caller, id);
    const now = yield* Clock.currentTimeMillis;
    const prior = yield* lookup(key);
    const row = prior
      ? yield* resume(prior, now, send, payload)
      : yield* attempt(
          {
            key,
            created: now,
            receipt: "",
            state: "pending",
            attempts: 0,
            retry: caller === "inbox" ? -1 : 0,
            expires: caller === "inbox" ? Number.MAX_SAFE_INTEGER : now + day,
            ...(caller !== "inbox" && { notice: noticeFor(caller, input) }),
          },
          payload,
          now,
          undefined,
          send
        );
    if (row.state === "accepted") {
      return { chat: "device", message: row.receipt };
    }
    if (row.state === "unknown" || row.state === "withdrawn") {
      return yield* new DeliveryUnknown({});
    }
    if (row.state === "expired") {
      return yield* new DeliveryExpired({});
    }
    // Nobody can ask again under an id only notify knows, and it sends this one itself.
    return made
      ? { chat: "device", message: "queued" }
      : yield* new DeliveryPending({});
  }).pipe(
    Effect.tapErrorTag("OutboxUnavailable", failed),
    Effect.ensuring(refreshStatus)
  );

export const drain = (send = publish) =>
  Effect.gen(function* retryDue() {
    const now = yield* Clock.currentTimeMillis;
    const before = failures;
    const entries = yield* rows;
    for (const row of entries) {
      if (isPastChat(row, now)) {
        yield* forget(row);
      } else if (row.state === "pending" && row.retry <= now) {
        yield* resume(row, yield* Clock.currentTimeMillis, send).pipe(
          // Swallowed on purpose: the winning reservation owns the outcome shown by status.
          Effect.catchTag("DeliveryUnknown", () => Effect.void)
        );
      } else if (
        row.state === "accepted" &&
        row.over !== undefined &&
        row.over > now - RETRACT_MS
      ) {
        yield* retract(row, send);
      } else if (row.notice !== undefined && row.created <= now - SHOWN_MS) {
        const { notice: _old, ...rest } = row;
        yield* replace(rest, row);
      }
    }
    if (before === failures) {
      storageFailure = false;
    }
  }).pipe(Effect.tapError(failed), Effect.ensuring(refreshStatus));

// The default chat worker has no outbox and does not require cron.
export const sweep = () =>
  schedule(
    {
      id: "notify::retry",
      description: "Retry definite refusals.",
      cron: "* * * * *",
      error: OutboxUnavailable,
    },
    () => drain()
  );
const minimum = (times: number[]) => (times.length ? Math.min(...times) : null);
export const report = Effect.gen(function* summary() {
  const now = yield* Clock.currentTimeMillis;
  // Inbox owns its retries. If it stops asking, age the refusal off the
  // display without changing its receipt or deciding whether it still waits.
  const unresolved = (yield* rows).filter((row) => {
    if (row.state === "pending") {
      // The harness shows a chat's in the console meanwhile, and does not say when it stops asking.
      if (row.chat !== undefined) {
        return false;
      }
      return row.payload !== undefined || row.retry > now - day;
    }
    if (row.state === "unknown") {
      return row.over === undefined && row.created > now - 2 * day;
    }
    return row.state === "expired" && row.expires > now - day;
  });
  const pending = unresolved.filter((row) => row.state === "pending");
  return {
    pending: pending.length,
    retrying: pending.filter(
      (row) => row.payload !== undefined && row.expires > now
    ).length,
    unknown: unresolved.filter((row) => row.state === "unknown").length,
    expired: unresolved.filter((row) => row.state === "expired").length,
    oldest: minimum(unresolved.map((row) => row.created)),
    retry: minimum(
      pending
        .filter((row) => row.payload !== undefined && row.retry > now)
        .map((row) => row.retry)
    ),
    storageFailure,
  };
});
export const statusLive = implement(deliveryStatus, () =>
  process.env.NOTIFY_BACKEND === "ntfy"
    ? report.pipe(Effect.map((counts) => ({ ...counts, device: true })))
    : Effect.succeed({
        device: false,
        pending: 0,
        retrying: 0,
        unknown: 0,
        expired: 0,
        oldest: null,
        retry: null,
        storageFailure: false,
      })
);
