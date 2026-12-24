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
import { prepare, publish } from "./ntfy.ts";
import { generation, receiptKey, route } from "./receipts.ts";
import { refreshStatus } from "./status-change.ts";
import { lookup, replace, rows } from "./store.ts";
import type { Payload, Row } from "./store.ts";

const day = 86_400_000;
let storageFailure = false;
let failures = 0;
const failed = () =>
  Effect.sync(() => {
    storageFailure = true;
    failures += 1;
  });

const attempt = (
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
    const payload = prepare(caller, input, process.env.INBOX_DECIDE_URL ?? "");
    if (!payload) {
      return yield* new NotificationLinkRefused({});
    }
    const id = input.deliveryId;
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
    return yield* new DeliveryPending({});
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
      if (row.state === "pending" && row.retry <= now) {
        yield* resume(row, yield* Clock.currentTimeMillis, send).pipe(
          // Swallowed on purpose: the winning reservation owns the outcome shown by status.
          Effect.catchTag("DeliveryUnknown", () => Effect.void)
        );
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
      return row.payload !== undefined || row.retry > now - day;
    }
    if (row.state === "unknown") {
      return row.created > now - 2 * day;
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
