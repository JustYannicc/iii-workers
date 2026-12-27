// The proxy holds the envelope key. OAuth records cross iii sealed, and the
// gateway never creates a secret or changes the operator's consumer grants.
// Parsing, answering, swapping and retiring stay in one file: each step's
// checks depend on the one before it, and splitting them would hide that.
import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { chmodSync } from "node:fs";
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import pathsNode from "node:path";

import {
  Cause,
  Clock,
  Effect,
  Exit,
  identity,
  Redacted,
  Schedule,
  Schema,
} from "effect";
import { constUndefined } from "effect/Function";
import { call, defineFunction } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { LeaseLost } from "iii-effect-adapters/generation";
import type { PoolRuntime } from "iii-effect-adapters/pool-runtime";
import { payloadsOffTraces } from "iii-effect/payloads-off";

import { RenewalRow } from "./account-audit.ts";
import type {
  AccountAudit,
  RenewalRowId,
  VaultOperation,
} from "./account-audit.ts";
import { AccountBlocked } from "./account-blocked.ts";
import { AccountBusy } from "./account-busy.ts";
import type { DisconnectWork } from "./account-disconnect.ts";
import { DrainTimeout, RefreshDrain } from "./account-drain.ts";
import type { proxyClient } from "./client.ts";
import { refreshContinuations } from "./refresh-continuation.ts";
import { disconnectAccount } from "./vault-disconnect.ts";
import { recordMarks, RecordUnread } from "./vault-marks.ts";
import type { StoreState } from "./vault-marks.ts";
import { probeReads, StoreAway } from "./vault-probes.ts";
import {
  denied,
  emptyMarker,
  isEnvelope,
  readRecord,
  readUnlessKnown,
  validPolicy,
  VaultRefused,
  verifySlot,
} from "./vault-records.ts";
import type { VaultPolicy } from "./vault-records.ts";

// The store would not take a refresh claim, so none was sent. Unlike a drain
// that ran out, live requests are no reason and ending them would not help.
class ClaimNotSent extends Schema.TaggedError<ClaimNotSent>()(
  "ClaimNotSent",
  {}
) {}
const notSent = Symbol("not_sent");
const notRotated = Symbol("not_rotated");
const unchanged = Symbol("unchanged");
const limited = Symbol("limited");
const replaced = Symbol("replaced");
const replace = defineFunction({
  description: "Replace an existing vault record only if it still matches.",
  id: "secrets::compare-and-set",
  input: Schema.Struct({
    expected: Schema.String,
    name: Schema.String,
    value: Schema.String,
  }),
  output: Schema.Struct({ swapped: Schema.Boolean }),
});

// Cap time in the SDK queue at a third of the configured lease, at most ten
// seconds. A timeout is still uncertain and leaves the slot quarantined.
const swapTimeout = (ttlMs: number) => Math.min(10_000, Math.floor(ttlMs / 3));
// The lease must outlast that cap plus a margin: the time from the start of
// the lease check until the call enters the queue. The lease was measured
// after the check started, so a send that ends within the margin plus the
// cap ends inside the lease. The check itself may use half the margin, on
// the monotonic clock; the other half covers the steps from its answer to
// the SDK starting the timeout. A slower check refuses.
const swapMarginMs = (ttlMs: number) => Math.min(1000, swapTimeout(ttlMs));
const checkBudgetNanos = (ttlMs: number) =>
  BigInt(Math.floor(swapMarginMs(ttlMs) / 2)) * 1_000_000n;
export const swapLeaseMs = (ttlMs: number) =>
  swapTimeout(ttlMs) + swapMarginMs(ttlMs);

interface VaultOptions extends VaultPolicy {
  readonly snapshot?: (account: string) => () => void;
  readonly audit: AccountAudit;
  readonly ttlMs: number;
  readonly readiness: (signal: AbortSignal, ticket: string) => Promise<boolean>;
  readonly matchesSlots?: (signal: AbortSignal) => Promise<boolean>;
  readonly key: string;
  readonly socket: string;
  readonly onListenerRefused?: () => void;
  readonly check: Effect.Effect<void, unknown>;
  readonly fresh?: () => boolean;
  /**
   * Refuse unless this writer holds the lease for at least `forMs` more, on
   * the lease's own clock (`heldFor` in iii-effect-adapters/generation). A
   * check that passes while the lease expires sooner is not enough here.
   * Releasing the lease ends that promise early, so run each vault request
   * inside the pool runtime's `run`: a planned drain then waits for a swap
   * before it releases. With a lease under about 3 s and renewal at a third
   * of it, swaps late in a renewal cycle refuse; nothing is sent.
   */
  readonly holds: (forMs: number) => Effect.Effect<void, unknown>;
}

type Options = VaultOptions &
  (
    | {
        readonly consumer: "pools";
        /** Told each time the store's state is learned, changed or not. */
        readonly onStore?: ((state: StoreState) => void) | undefined;
        /** Whoever watches the pool leaves it up while its store is away, so it
         * may say that it is not ready when only the accesses have ended. */
        readonly waits?: boolean | undefined;
        readonly run: PoolRuntime["run"];
        readonly stopping: () => boolean;
        readonly commitProof?: (
          account: string,
          value: string
        ) => ((id: string) => string) | undefined;
      }
    | { readonly consumer?: "gateway" }
  );

// The socket's bearer key authenticates callers. The claim digest, which
// the journal stores, is keyed with a separate key derived from it.
export const claimDigestKey = (key: string) =>
  createHmac("sha256", Buffer.from(key, "hex"))
    .update("pool-claim-digest")
    .digest();

const digestOf = (key: string, claim: string) =>
  createHmac("sha256", claimDigestKey(key)).update(claim).digest("hex");

const canBeEmptied = (options: Options, account: string) =>
  options.consumer === "pools" &&
  options.serviceAccounts?.includes(account) !== true &&
  options.inactiveAccounts?.includes(account) !== true;
const markerAllowed = (options: Options, account: string, raw: string) =>
  canBeEmptied(options, account) && emptyMarker(raw);
const input = Schema.Struct({
  account: Schema.String,
  expected: Schema.String,
  value: Schema.String,
});

const parse = async (req: IncomingMessage, token: Buffer) => {
  const actual = Buffer.from(req.headers.authorization ?? "");
  if (
    req.method !== "POST" ||
    req.url !== "/vault" ||
    actual.length !== token.length ||
    !timingSafeEqual(actual, token)
  ) {
    throw denied();
  }
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of req) {
    if (!Buffer.isBuffer(chunk)) {
      throw denied();
    }
    length += chunk.length;
    if (length > 132_000) {
      throw denied();
    }
    chunks.push(chunk);
  }
  const body: unknown = JSON.parse(Buffer.concat(chunks).toString("utf-8"));
  if (!Schema.is(input)(body)) {
    throw denied();
  }
  return body;
};
const claimKey = (account: string) => `claim.${account}`;
// The secrets worker answers these only before it saves a swap, when it
// could not read or write the value's store. Its other failures prove nothing.
// With the last one the store may still finish the write, but into an item no
// record will ever point at (tests/late-write-live.ts).
const unanswered = "SECRET_BACKEND_UNAVAILABLE";
const beforeSaving = new Set([
  "BACKEND_ERROR",
  "BACKEND_AUTH_FAILED",
  unanswered,
]);
/** How a swap ended that did not visibly apply: nothing was saved, as the store
 * said or because it did not answer, or, for a commit, nobody knows yet.
 * `unread`: the store confirmed the commit, and the look at it failed. */
type Ended = "refused" | "unanswered" | "unsure" | "unread";
type Untouched = (ended: Ended) => void;

/** Sends one swap, its checks done, and tells the marks how it ended. */
const sendReplacement = (
  options: Options,
  account: string,
  record: {
    /** What the secrets worker showed for it right before. */
    readonly before: string | undefined;
    readonly expected: string;
    readonly value: string;
  },
  step: "claim" | "commit" | "clear" | undefined,
  asked: bigint,
  onUntouched: Untouched | undefined
) =>
  Effect.gen(function* sendOnce() {
    const { marks } = options;
    const { before, expected, value } = record;
    // A claim is retried by a machine, so it rests like a read. A person's
    // step, and a commit whose claim is out, always go.
    const settle = yield* (
      marks?.begin(claimKey(account), before, step !== "claim") ??
      Effect.undefined
    );
    if (marks && !settle) {
      onUntouched?.("refused");
      return "denied" as const;
    }
    const restoreMark = marks?.drop(`pool.${account}`);
    return yield* call(
      replace,
      { name: `pool.${account}`, expected, value },
      { timeout: swapTimeout(options.ttlMs) }
    ).pipe(
      Effect.map(({ swapped }) =>
        swapped ? ("applied" as const) : ("failed" as const)
      ),
      Effect.catch(({ code }) =>
        Effect.gen(function* explainFailure() {
          if (code === "SECRET_FORBIDDEN" || code === "FORBIDDEN") {
            return "denied" as const;
          }
          // Refused before saving, and the record still shows what it showed:
          // nothing was written. A commit may then be sent again.
          if (marks && beforeSaving.has(code)) {
            const shown = verifySlot(options, account);
            // A commit is safe to send again even if nothing can be shown: it
            // still replaces only its own claim.
            const now = yield* step === "commit"
              ? Effect.orElseSucceed(shown, () => ({ envelope: before }))
              : shown;
            if (before !== undefined && now.envelope === before) {
              restoreMark?.();
              // Learn why, so nothing else is started at a limit.
              const well = yield* marks.wellSince(asked);
              yield* marks.wrote(false, well);
              onUntouched?.(code === unanswered ? "unanswered" : "refused");
              return "denied" as const;
            }
          }
          if (marks && step === "commit" && code !== "SECRET_NOT_FOUND") {
            onUntouched?.("unsure");
            return "denied" as const;
          }
          return yield* Effect.fail(denied());
        })
      ),
      Effect.onExit(
        (exit) =>
          settle?.(Exit.isSuccess(exit) && exit.value !== "denied") ??
          Effect.void
      )
    );
  });

// Whether the claim made way for this very commit. A read that fails decides
// nothing.
const readBack = (
  options: Options,
  account: string,
  value: string,
  onUntouched: Untouched | undefined
) =>
  readRecord(options, account).pipe(
    Effect.map((shown) =>
      Redacted.value(shown) === value
        ? ("applied" as const)
        : ("failed" as const)
    ),
    Effect.catch(() =>
      Effect.sync(() => {
        onUntouched?.("unsure");
        return "denied" as const;
      })
    )
  );

// The store confirmed the write. The record itself has the last word: one that
// shows anything else, or is no longer the slot's, is in doubt at once. A
// commit that nobody could look at is told so, to be looked at again.
const confirmSaved = (
  options: Options,
  account: string,
  value: string,
  onUnread: Untouched | undefined
) =>
  Effect.gen(function* lookAtSaved() {
    const shown = yield* Effect.option(readRecord(options, account));
    if (shown._tag === "Some" && Redacted.value(shown.value) === value) {
      return "applied" as const;
    }
    if (shown._tag === "Some" || !onUnread) {
      return yield* Effect.fail(denied());
    }
    yield* verifySlot(options, account).pipe(
      Effect.catchIf(
        (failure) => failure === "unanswered",
        () => Effect.void
      )
    );
    onUnread("unread");
    return "denied" as const;
  });

const checkedSwap = (
  options: Options,
  account: string,
  expected: string,
  value: string,
  step?: "claim" | "commit" | "clear",
  disconnected?: AbortSignal,
  onUntouched?: Untouched
) =>
  Effect.gen(function* sendSwap() {
    const admitted = yield* Effect.option(verifySlot(options, account));
    if (admitted._tag === "None") {
      return "denied" as const;
    }
    // The metadata reads above are asynchronous. A replacement may have
    // taken the lease, or payloads may be traced, by the time they answer,
    // so check both again right before the call, and require the lease to
    // outlast the call's timeout. The SDK can hold the call through an
    // engine outage; the timeout drops it from that queue. A frame already
    // written to a stalled connection can still arrive later, which is
    // why the outcome stays uncertain. A successor quarantines an
    // unresolved intent, and a stale owner cannot resolve it.
    const asked = yield* Clock.monotonicTimeNanos;
    const owned = yield* Effect.isSuccess(
      options.holds(swapLeaseMs(options.ttlMs))
    );
    const answered = yield* Clock.monotonicTimeNanos;
    if (
      !owned ||
      options.fresh?.() === false ||
      answered - asked >= checkBudgetNanos(options.ttlMs) ||
      !payloadsOffTraces()
    ) {
      return "denied" as const;
    }
    // A reservation can outlive the request that started it or spend the
    // entire drain waiting on a slot. This is the last check before CAS.
    if (
      (step === "claim" || step === "clear") &&
      options.consumer === "pools" &&
      (options.stopping() || disconnected?.aborted === true)
    ) {
      return "abandoned" as const;
    }
    const result = yield* sendReplacement(
      options,
      account,
      { before: admitted.value.envelope, expected, value },
      step,
      asked,
      onUntouched
    );
    // A lost post-write check is uncertain. Only the intent owner may
    // resolve it, and no caller can repeat it while the slot is quarantined.
    // A commit that finds its claim gone may have landed on an earlier try.
    if (result === "failed" && step === "commit") {
      return yield* readBack(options, account, value, onUntouched);
    }
    if (result === "applied") {
      yield* options.marks?.wrote(true) ?? Effect.void;
      return yield* confirmSaved(
        options,
        account,
        value,
        step === "commit" ? onUntouched : undefined
      );
    }
    return result;
  });

// A commit holds the only copy of a sign-in: the one the provider just issued,
// or the old one on its way back. A store that refused it before saving, at
// its limit for example, may take it later, so it waits with the slot closed.
// Every write checks the lease and the record again, and still replaces only its
// own claim: a sign-out meanwhile wins. A refusal can also be a write the
// store's worker could not confirm, which leaves an item too, so these tries
// grow rare quickly: fifteen at most. After an hourly limit the 1Password
// worker can go on refusing by itself until minute 78, so this outlasts that.
const commitPatienceMs = 90 * 60_000;
// A store that did not answer may still be busy with the write, and finishes
// it into an item nobody uses. So the next one comes late, then ever later:
// at most six such items however long it hangs.
const unansweredWaitMs = 5 * 60_000;
const maybeLanded = (ended: Ended | undefined) =>
  ended === "unsure" || ended === "unread";
const patientCommit = <E, R>(
  options: Options,
  attempt: Effect.Effect<"applied" | "failed" | "denied" | "abandoned", E, R>,
  untouched: () => Ended | undefined,
  /** What `secrets` shows of the record, asked without the store. */
  stamp: Effect.Effect<string | undefined, never, R>,
  before: string | undefined
) =>
  Effect.gen(function* commitPatiently() {
    const now = Clock.currentTimeMillis;
    const deadline = (yield* now) + commitPatienceMs;
    let refusedMs = 1000;
    let unansweredMs = unansweredWaitMs;
    let waited = false;
    // Once a try may have landed, giving up leaves the outcome uncertain, and
    // the journal keeps what the next writer needs to recognise it.
    let unsure = false;
    let seen = before;
    const giveUp = (result: "applied" | "failed" | "denied" | "abandoned") =>
      unsure && result !== "applied"
        ? Effect.fail(denied())
        : Effect.succeed(result);
    while (true) {
      const result = yield* attempt;
      const ended = untouched();
      unsure ||= maybeLanded(ended);
      // Only the store's own trouble starts the wait. After that, a check
      // that fails before a try is sent costs that try alone.
      if (
        result !== "denied" ||
        !(waited || ended) ||
        options.consumer !== "pools" ||
        (yield* now) >= deadline
      ) {
        return yield* giveUp(result);
      }
      waited = true;
      let until = yield* now;
      if (ended === "unanswered" || ended === "unsure") {
        until += unansweredMs;
        unansweredMs *= 2;
      } else {
        until += refusedMs;
        refusedMs = Math.min(refusedMs * 4, 10 * 60_000);
      }
      // The last try comes at the deadline itself.
      until = Math.min(until, deadline);
      // In short steps. A pause of the lease is waited out. A planned stop is
      // not: it gets one last try.
      for (
        let second = 1;
        (yield* now) < until || options.fresh?.() === false;
        second += 1
      ) {
        if (options.stopping()) {
          const last = yield* attempt;
          unsure ||= maybeLanded(untouched());
          return yield* giveUp(last);
        }
        if ((yield* now) > deadline) {
          return yield* giveUp(result);
        }
        yield* Effect.sleep(1000);
        // One that landed late is found within ten seconds. Each change of
        // the record is looked at once, or the pace above would be lost.
        const shown = unsure && second % 10 === 0 ? yield* stamp : undefined;
        if (shown !== undefined && shown !== seen) {
          seen = shown;
          break;
        }
      }
    }
  });

const auditedSwap = (
  options: Options,
  account: string,
  operation: VaultOperation,
  expected: string,
  value: string,
  step?: "claim" | "commit",
  disconnected?: AbortSignal
) =>
  Effect.gen(function* performSwap() {
    // A commit that never gets to its journal row loses its sign-in, so one
    // failed look does not decide.
    const look = verifySlot(options, account);
    const { envelope: before } = yield* step === "commit"
      ? look.pipe(
          Effect.retry({ times: 4, schedule: Schedule.spaced("2 seconds") })
        )
      : look;
    let untouched: Ended | undefined;
    // Stock CAS checks the calling consumer, but cannot atomically require
    // the exact grant set or backend. Recheck inside the durable intent.
    const tell: Untouched = (ended) => {
      untouched = ended;
    };
    const once = Effect.suspend(() => {
      const saved = untouched === "unread";
      untouched = undefined;
      // What the store has confirmed is never sent again, only looked for.
      return saved
        ? confirmSaved(options, account, value, tell)
        : checkedSwap(
            options,
            account,
            expected,
            value,
            step,
            disconnected,
            tell
          );
    });
    const attempt =
      step === "commit"
        ? patientCommit(
            options,
            once,
            () => untouched,
            look.pipe(
              Effect.map(({ envelope }) => envelope),
              Effect.orElseSucceed(constUndefined)
            ),
            before
          )
        : once;
    const refresh = step && {
      step,
      fingerprint:
        step === "commit" && options.consumer === "pools"
          ? options.commitProof?.(account, value)
          : undefined,
      digest: digestOf(options.key, step === "claim" ? value : expected),
    };
    yield* options.audit
      .perform(
        account,
        operation,
        attempt,
        refresh,
        disconnected,
        markerAllowed(options, account, expected)
      )
      .pipe(
        // The proxy keeps serving on the credential it has, as after any
        // claim that was never written, and asks again later.
        Effect.mapError((failure) =>
          // Any other failure, such as a lost lease, is this writer's own.
          untouched && step === "claim" && failure instanceof AccountBlocked
            ? new ClaimNotSent()
            : failure
        )
      );
  });

const changeRecord = (
  options: Options,
  operation: string | string[] | undefined,
  step: "claim" | "commit" | undefined,
  disconnected: AbortSignal,
  { account, expected, value }: typeof input.Type
) =>
  Effect.gen(function* replaceEnvelope() {
    if (
      !isEnvelope(value) ||
      !(
        expected === "empty" ||
        isEnvelope(expected) ||
        (operation === "account.sign_in" &&
          markerAllowed(options, account, expected))
      )
    ) {
      return yield* Effect.fail(denied());
    }
    const service = options.serviceAccounts?.includes(account) === true;
    if (
      (operation === "refresh" && !service && expected !== "empty") ||
      (operation === "account.enroll" && service && expected === "empty") ||
      (operation === "account.sign_in" && !service)
    ) {
      yield* auditedSwap(
        options,
        account,
        operation,
        expected,
        value,
        step,
        disconnected
      );
    } else {
      return yield* Effect.fail(denied());
    }
    yield* options.check;
    return "swapped";
  });

// On a readiness read: requests on the record it names are refused by now, since
// its access has ended. Only the proxy can tell. It says nothing of another one.
const endedHeader = "x-pool-ended";
// Nothing about a signed-out account is unsure, however its read ends.
const signedOut = new WeakSet<ServerResponse>();

const authorizeRead = (
  options: Options,
  probes: ReturnType<typeof probeReads>,
  request: IncomingMessage,
  response: ServerResponse,
  { account, expected, value }: typeof input.Type
) =>
  Effect.gen(function* authorizeVaultRequest() {
    const ticket = request.headers["x-pool-probe"];
    if (ticket === undefined) {
      const state = yield* options.audit.available(account);
      if (state === "disconnected") {
        signedOut.add(response);
      }
      return state;
    }
    if (
      !Schema.is(Schema.String)(ticket) ||
      expected !== "" ||
      (value !== "" && value !== "key") ||
      !probes.consume(ticket, account, value)
    ) {
      return yield* Effect.fail(denied());
    }
    // A failed audit query still closes readiness. A successful query
    // reporting a busy or quarantined slot only blocks normal operations, and
    // such a slot is none that can serve.
    // A metered slot needs its key too, so it never speaks for the pool.
    const free = yield* options.audit.isAvailable(account);
    if (options.serviceAccounts?.includes(account) === true) {
      return "closed" as const;
    }
    if (free) {
      return "probe" as const;
    }
    // A renewal under way holds the slot for a moment, or for as long as the
    // store refuses it, and may have ended since. One in doubt or signed out
    // needs a person.
    return yield* options.audit.available(account).pipe(
      Effect.map((state) =>
        state === undefined ? ("probe" as const) : ("closed" as const)
      ),
      // It is closed by the first answer. This one can only tell more.
      Effect.catch((error) =>
        Effect.succeed(
          error instanceof AccountBusy
            ? ("changing" as const)
            : ("closed" as const)
        )
      )
    );
  });

const retryHeader = "x-pool-final-retry";
// The proxy names the record it holds by its mark and is spared the store's
// answer when that is still the slot's record. Only a plain or probe read may.
const knownHeader = "x-pool-known";
// On a refused plain read: nothing was found against the record, only the
// answer could not be made. The proxy may keep what it has a little longer.
const unsureHeader = "x-pool-unsure";
const refused = (cause: Cause.Cause<unknown>) =>
  cause.reasons.some(
    (reason) =>
      Cause.isFailReason(reason) &&
      (reason.error instanceof VaultRefused ||
        (reason.error instanceof RecordUnread && !reason.error.intact) ||
        reason.error instanceof AccountBlocked)
  );
const knownRecord = (request: IncomingMessage) => {
  const known = request.headers[knownHeader];
  if (known === undefined) {
    return Effect.undefined;
  }
  return Schema.is(Schema.String)(known) && /^[a-f0-9]{64}$/u.test(known)
    ? Effect.succeed(known)
    : Effect.fail(denied());
};

interface RefreshAttempt {
  readonly record: string;
  retry?: { readonly id: string; readonly interrupt: () => void };
}

const refreshClaims = (options: Options) => {
  const slots = new Map<string, RefreshAttempt>();
  const prepare = (
    account: string,
    expected: string,
    retryId: string | undefined,
    response: ServerResponse
  ) =>
    Effect.gen(function* prepareClaim() {
      const previous = slots.get(account);
      const record = createHmac("sha256", claimDigestKey(options.key))
        .update(expected)
        .digest("hex");
      const retry = previous?.retry;
      if (
        retryId !== undefined &&
        (previous?.record !== record || retry?.id !== retryId)
      ) {
        return yield* Effect.fail(new DrainTimeout());
      }
      const attempt: RefreshAttempt = { record };
      slots.set(account, attempt);
      let interrupt: (() => void) | undefined;
      return {
        reserved: Effect.suspend(() => {
          if (slots.get(account) !== attempt) {
            return Effect.fail(new DrainTimeout());
          }
          if (retryId === undefined) {
            interrupt = options.snapshot?.(account);
          } else {
            retry?.interrupt();
          }
          return Effect.void;
        }),
        timedOut: () => {
          if (
            interrupt &&
            slots.get(account) === attempt &&
            !response.destroyed
          ) {
            attempt.retry = { id: randomUUID(), interrupt };
            response.setHeader(retryHeader, attempt.retry.id);
          }
        },
      };
    });
  return { prepare, forget: (account: string) => slots.delete(account) };
};

const operationOf = (request: IncomingMessage, expected: string) => {
  const operation = request.headers["x-pool-operation"];
  const step = request.headers["x-pool-step"];
  const retry = request.headers[retryHeader];
  if (
    (retry !== undefined &&
      (step !== "claim" || !Schema.is(Schema.String)(retry))) ||
    (step !== undefined && step !== "claim" && step !== "commit") ||
    (operation === "refresh") !== (step !== undefined) ||
    (expected === "" && operation !== undefined)
  ) {
    return Effect.fail(denied());
  }
  return Effect.succeed({ operation, step, retry } as const);
};

// Parse and authenticate the second message without reopening admission.
// Only a live, matching claim can consume it. No other request can run here.
const submitCommit = (
  request: IncomingMessage,
  token: Buffer,
  rotations: ReturnType<typeof refreshContinuations>,
  disconnected: AbortSignal
) =>
  Effect.gen(function* receiveCommit() {
    const { account, expected, value } = yield* Effect.tryPromise({
      try: async () => await parse(request, token),
      catch: denied,
    }).pipe(Effect.timeout(15_000));
    const { step } = yield* operationOf(request, expected);
    if (
      step !== "commit" ||
      request.headers["x-pool-probe"] !== undefined ||
      !isEnvelope(value) ||
      value === expected ||
      disconnected.aborted
    ) {
      return yield* Effect.fail(denied());
    }
    return yield* rotations.submit(account, expected, { value, disconnected });
  });

// Only the preconfigured service slot can resolve its separate grant.
// Neither a request nor an admin can supply a reference.
const answerRead = (
  options: Options,
  account: string,
  service: boolean,
  known: string | undefined,
  asked: {
    readonly heldEmpty: boolean;
    readonly probe: boolean;
    /** Told when a readiness check finds a sign-in, and whether it is still in
     * the record the proxy named. */
    readonly found: (same: boolean) => void;
  }
) =>
  Effect.gen(function* readSlot() {
    const { kind, value } = yield* readUnlessKnown(
      options,
      account,
      service,
      known,
      asked
    );
    const marker = kind === "marker" && canBeEmptied(options, account);
    if (!(service || marker || (!asked.heldEmpty && kind === "record"))) {
      return yield* Effect.fail(denied());
    }
    yield* options.check;
    const raw = value === undefined ? undefined : Redacted.value(value);
    const vacant =
      raw === undefined
        ? options.marks?.digest("empty") === known
        : raw === "empty";
    if (kind === "record" && !vacant) {
      asked.found(raw === undefined);
    }
    return raw ?? unchanged;
  });

// While the store would not take the claim, it would fail after the drain too,
// so the live requests that outlasted it are left alone.
const afterDrain = (
  { marks }: Options,
  account: string,
  timeout: DrainTimeout
) =>
  (marks?.takesNoWrites(claimKey(account)) ?? Effect.succeed(false)).pipe(
    Effect.flatMap((unsent) =>
      Effect.fail(unsent ? new ClaimNotSent() : timeout)
    )
  );

// Not a claim that was never written, and not a writer that is going away:
// the next one judges what that leaves.
const endedByItself = (cause: Cause.Cause<unknown>) =>
  !Cause.hasInterrupts(cause) &&
  !cause.reasons.some(
    (reason) =>
      Cause.isFailReason(reason) &&
      (reason.error instanceof DrainTimeout ||
        reason.error instanceof ClaimNotSent)
  );

// The renewal ended without a sign-in and nobody works on it any more: the
// proxy never came back, its commit was refused before the journal had it, or
// the journal could not take the outcome. Say so now, not at the next start.
const forsakeRenewal = ({ audit }: Options, id: string | undefined) =>
  id === undefined || audit.forsake === undefined
    ? Effect.void
    : audit.forsake(id).pipe(
        Effect.retry({
          times: 3,
          schedule: Schedule.spaced("5 seconds"),
          // Another writer has the pool now, and recovers the row itself.
          while: (error) => !(error instanceof LeaseLost),
        }),
        Effect.catch(() => Effect.logWarning("lost_renewal_unrecorded"))
      );

const respond = (
  options: Options,
  token: Buffer,
  request: IncomingMessage,
  probes: ReturnType<typeof probeReads>,
  claims: ReturnType<typeof refreshClaims>,
  rotations: ReturnType<typeof refreshContinuations>,
  response: ServerResponse,
  disconnected: AbortSignal
) =>
  Effect.gen(function* handleVaultRequest() {
    const { account, expected, value } = yield* Effect.tryPromise({
      try: async () => await parse(request, token),
      catch: denied,
    });
    if (!options.accounts.includes(account)) {
      return yield* Effect.fail(denied());
    }
    const { operation, step, retry } = yield* operationOf(request, expected);
    yield* options.check;
    // The journal checks the open claim under its generation fence.
    // No probe ticket can authorize a write.
    let state: Effect.Success<ReturnType<typeof authorizeRead>>;
    if (step !== "commit" || request.headers["x-pool-probe"] !== undefined) {
      state = yield* authorizeRead(options, probes, request, response, {
        account,
        expected,
        value,
      });
    }
    if (
      options.inactiveAccounts?.includes(account) === true &&
      (value !== "" || expected !== "")
    ) {
      return yield* Effect.fail(denied());
    }
    if (expected === "" && (value === "key" || value === "")) {
      return yield* answerRead(
        options,
        account,
        value === "key",
        yield* knownRecord(request),
        {
          heldEmpty: state === "disconnected",
          probe: request.headers["x-pool-probe"] !== undefined,
          found: (same) => {
            const ended = same && request.headers[endedHeader] === "1";
            if (state === "probe") {
              probes.note(request, ended ? "ended" : "serving");
            } else if (state === "changing" && same) {
              probes.note(request, ended ? "ended" : "held");
            }
          },
        }
      );
    }
    // A store that says no would refuse half of a change. Start none: a
    // claim's caller keeps the credential it has.
    if (step !== "commit" && options.marks) {
      const allowed = yield* options.marks.mayChange(
        step === "claim" ? claimKey(account) : undefined,
        verifySlot(options, account).pipe(
          Effect.map(({ envelope }) => envelope)
        )
      );
      if (!allowed) {
        return yield* Effect.fail(
          step === "claim" ? new ClaimNotSent() : denied()
        );
      }
    }
    const change = changeRecord(options, operation, step, disconnected, {
      account,
      expected,
      value,
    });
    if (step !== "claim") {
      claims.forget(account);
      return yield* change;
    }
    if (options.consumer !== "pools") {
      return retry === undefined
        ? yield* change
        : yield* Effect.fail(new DrainTimeout());
    }
    if (options.stopping()) {
      return yield* Effect.fail(denied());
    }
    const hold = rotations.prepare(account);
    const claim = yield* claims.prepare(account, expected, retry, response);
    const row: RenewalRowId = { id: undefined };
    return yield* change.pipe(
      Effect.provideService(RefreshDrain, {
        ...claim,
        stopping: options.stopping,
      }),
      Effect.catchIf(
        (error) => error instanceof DrainTimeout,
        (timeout) => afterDrain(options, account, timeout)
      ),
      Effect.andThen(() => {
        claims.forget(account);
        return hold(value, response, (next) =>
          options.check.pipe(
            Effect.andThen(
              changeRecord(options, "refresh", "commit", next.disconnected, {
                account,
                expected: value,
                value: next.value,
              })
            )
          )
        );
      }),
      Effect.tapCause((cause) =>
        endedByItself(cause) ? forsakeRenewal(options, row.id) : Effect.void
      ),
      Effect.provideService(RenewalRow, row)
    );
  }).pipe(options.consumer === "pools" ? options.run : identity);

// Retiring a service slot invalidates only its encrypted activation, never
// the granted key. Verify the inventory before touching any record. An
// uncertain swap quarantines the slot, even if a later read finds it empty.
const retire = (options: Options) =>
  Effect.gen(function* retireSlots() {
    const inactive = options.inactiveAccounts ?? [];
    if (inactive.length === 0) {
      return;
    }
    const matches = options.matchesSlots;
    if (
      matches === undefined ||
      new Set(inactive).size !== inactive.length ||
      inactive.some(
        (account) =>
          !options.accounts.includes(account) ||
          options.serviceAccounts?.includes(account) === true
      )
    ) {
      return yield* Effect.fail(denied());
    }
    const verified = yield* Effect.tryPromise({ try: matches, catch: denied });
    if (!verified) {
      return yield* Effect.fail(denied());
    }
    const records: { expected: string; account: string }[] = [];
    for (const account of inactive) {
      yield* options.audit.available(account);
      yield* options.check;
      const secret = yield* readRecord(options, account);
      const expected = Redacted.value(secret);
      if (expected !== "empty" && !isEnvelope(expected)) {
        return yield* Effect.fail(denied());
      }
      records.push({ expected, account });
    }
    for (const { account, expected } of records) {
      if (expected !== "empty") {
        yield* options.check;
        yield* auditedSwap(
          options,
          account,
          "account.retire",
          expected,
          "empty"
        );
        yield* options.check;
      }
    }
  });

// A start gives its two steps after the first proof three minutes each, and
// stops for good if the pool is not ready then. So a new writer is ready with
// accounts whose access has ended, and waits for the store only past all that.
const startNanos = 10n * 60n * 1_000_000_000n;

export const serveVault = (supplied: Options) =>
  Effect.gen(function* openVault() {
    if (
      !Number.isSafeInteger(supplied.ttlMs) ||
      supplied.ttlMs < 3 ||
      !pathsNode.isAbsolute(supplied.socket) ||
      !/^[a-f0-9]{64}$/u.test(supplied.key) ||
      !validPolicy(supplied)
    ) {
      return yield* Effect.fail(denied());
    }
    // A new writer starts without marks and reads every record itself.
    const options: Options =
      supplied.consumer === "pools"
        ? {
            ...supplied,
            marks: recordMarks(
              supplied.key,
              supplied.expectedBackend,
              supplied.accounts.length,
              supplied.onStore
            ),
          }
        : supplied;
    // When this writer first proved every record.
    let provenAt: bigint | undefined;
    const context = yield* Effect.context<IIIWorker>();
    const refreshWord = Effect.provide(
      options.marks?.refresh ?? Effect.void,
      context
    );
    const away = options.marks?.away ?? Effect.succeed(false);
    // A metered slot is out with a store that is away, since its key is read for
    // every use. One that only refuses writes leaves it serving.
    const refusesWrites =
      (options.serviceAccounts?.length ?? 0) === 0 && options.marks
        ? options.marks.refusesWrites
        : Effect.succeed(false);
    const awaitRenewals = Effect.gen(function* waitForStore() {
      const now = yield* Clock.monotonicTimeNanos;
      if (
        options.consumer === "pools" &&
        options.waits === true &&
        provenAt !== undefined &&
        now - provenAt >= startNanos &&
        ((yield* away) || (yield* refusesWrites))
      ) {
        return yield* Effect.fail(new StoreAway());
      }
    });
    const probes = probeReads(options);
    const claims = refreshClaims(options);
    const rotations = refreshContinuations(options.fresh);
    const policy = Effect.gen(function* verifyRecords() {
      yield* options.check;
      yield* Effect.forEach(
        options.accounts,
        (account) => verifySlot(options, account),
        { concurrency: 8, discard: true }
      );
      yield* options.check;
    }).pipe(Effect.provide(context), Effect.mapError(denied));
    if ((options.inactiveAccounts?.length ?? 0) > 0) {
      yield* policy;
    }
    yield* retire(options);
    const token = Buffer.from(`Bearer ${options.key}`);
    const run = Effect.runForkWith(context);
    let listening = false;
    yield* Effect.acquireRelease(
      Effect.callback<Server, VaultRefused>((resume) => {
        const server = createServer(
          { requestTimeout: 15_000, headersTimeout: 5000 },
          (req, res) => {
            res.setHeader("Cache-Control", "no-store");
            // An expired ticket must also cancel reads already in flight.
            // Ordinary mutations finish recording their outcome after disconnect.
            const signal = probes.signalFor(req, res);
            // Any operation still draining can be abandoned.
            const peer = new AbortController();
            res.once("close", () => {
              peer.abort();
            });
            // Bound the entire plain read, including admission and all record
            // checks. Probe tickets and journalled writes have their own bounds.
            const response =
              options.consumer === "pools" &&
              req.headers["x-pool-step"] === "commit"
                ? submitCommit(req, token, rotations, peer.signal)
                : respond(
                    options,
                    token,
                    req,
                    probes,
                    claims,
                    rotations,
                    res,
                    peer.signal
                  );
            const plain =
              req.headers["x-pool-operation"] === undefined &&
              req.headers["x-pool-probe"] === undefined;
            run(
              (plain ? response.pipe(Effect.timeout(5000)) : response).pipe(
                Effect.catchIf(
                  (error) => error instanceof DrainTimeout,
                  () => Effect.succeed<typeof notRotated>(notRotated)
                ),
                Effect.catchIf(
                  (error) => error instanceof ClaimNotSent,
                  () => Effect.succeed<typeof notSent>(notSent)
                ),
                // After one full proof, an account whose record can't be read
                // is out alone, as long as another one can serve. Before it,
                // or for a plain read, this is a refusal like any other.
                Effect.catchIf(
                  (error) =>
                    error instanceof RecordUnread &&
                    provenAt !== undefined &&
                    req.headers["x-pool-probe"] !== undefined,
                  () => {
                    probes.note(req, "doubted");
                    return Effect.succeed<typeof limited>(limited);
                  }
                ),
                Effect.catchIf(
                  (error) =>
                    error instanceof RecordUnread && error.replaced && plain,
                  () => Effect.succeed<typeof replaced>(replaced)
                ),
                Effect.matchCause({
                  onFailure: (cause) => {
                    if (res.writableEnded || res.destroyed) {
                      return;
                    }
                    if (
                      options.marks &&
                      plain &&
                      !signedOut.has(res) &&
                      !refused(cause)
                    ) {
                      res.setHeader(unsureHeader, "1");
                    }
                    res.writeHead(403);
                    res.end();
                  },
                  onSuccess: (answer) => {
                    if (
                      options.fresh?.() === false &&
                      !res.writableEnded &&
                      !res.destroyed
                    ) {
                      res.removeHeader(retryHeader);
                      res.writeHead(403).end();
                      return;
                    }
                    if (
                      signal?.aborted !== true &&
                      !res.destroyed &&
                      !res.writableEnded
                    ) {
                      if (answer === notSent) {
                        res.removeHeader(retryHeader);
                        res.writeHead(409, {
                          "content-type": "application/json",
                        });
                        res.end(
                          JSON.stringify({
                            status: "not_rotated",
                            reason: "not_sent",
                          })
                        );
                        return;
                      }
                      if (answer === notRotated) {
                        // Even without a retry ID, a 409 can tell the proxy
                        // to cut live streams. Check again at the wire.
                        if (
                          options.consumer === "pools" &&
                          options.stopping()
                        ) {
                          res.removeHeader(retryHeader);
                          res.writeHead(403);
                          res.end();
                          return;
                        }
                        res.writeHead(409, {
                          "content-type": "application/json",
                        });
                        res.end(
                          JSON.stringify({
                            status: "not_rotated",
                            reason: "drain_timeout",
                          })
                        );
                        return;
                      }
                      if (answer === replaced) {
                        res.writeHead(410).end();
                        return;
                      }
                      if (answer === unchanged || answer === limited) {
                        res.writeHead(answer === unchanged ? 204 : 429);
                        res.end();
                        return;
                      }
                      res.end(answer);
                    }
                  },
                })
              ),
              { signal }
            );
          }
        );
        server.once("error", () => {
          if (!listening) {
            options.onListenerRefused?.();
          }
          resume(Effect.fail(denied()));
        });
        try {
          server.listen(options.socket, () => {
            try {
              chmodSync(options.socket, 0o600);
              listening = true;
              resume(Effect.succeed(server));
            } catch {
              if (!listening) {
                options.onListenerRefused?.();
              }
              server.close();
              resume(Effect.fail(denied()));
            }
          });
        } catch {
          if (!listening) {
            options.onListenerRefused?.();
          }
          server.close();
          resume(Effect.fail(denied()));
        }
      }),
      (server) =>
        Effect.callback<undefined>((resume) => {
          server.close(() => {
            resume(Effect.undefined);
          });
          server.closeAllConnections();
        })
    );
    const disconnect = (
      account: string,
      actor: string,
      peer: Pick<
        ReturnType<typeof proxyClient>,
        "supportsDisconnect" | "forget" | "signInPending"
      >,
      record: DisconnectWork<never>["record"],
      deadline?: number
    ) => {
      if (
        options.consumer !== "pools" ||
        !options.snapshot ||
        !options.audit.disconnect
      ) {
        return Effect.fail(denied());
      }
      return disconnectAccount(
        {
          ...options,
          stopping: () => options.stopping() || options.fresh?.() === false,
          snapshot: options.snapshot,
          peer,
          disconnect: options.audit.disconnect,
          cancel: () => {
            claims.forget(account);
            rotations.cancel(account);
          },
          replace: (slot, expected, value) =>
            checkedSwap(options, slot, expected, value, "clear"),
        },
        account,
        actor,
        record,
        deadline
      ).pipe(Effect.provide(context));
    };
    return {
      disconnect,
      verify: policy.pipe(
        // A store that is slow to say how it is must not use up a check's time.
        Effect.andThen(refreshWord),
        Effect.andThen(probes.verify),
        // Only the store's own worker can say that it is the store.
        Effect.catchTag("StoreAway", (failure) =>
          away.pipe(
            Effect.flatMap((sure) => Effect.fail(sure ? failure : denied()))
          )
        ),
        Effect.tap(() => options.check),
        Effect.tap(() =>
          Effect.gen(function* noteProof() {
            provenAt ??= yield* Clock.monotonicTimeNanos;
          })
        ),
        // Every record is good, only no access is left. Unless the store is what
        // stops the renewals, one is on its way or somebody else's to mend, and
        // a pool that is ready can wait for that.
        Effect.flatMap((ended) => (ended ? awaitRenewals : Effect.void)),
        Effect.mapError((failure) =>
          failure instanceof StoreAway ? failure : denied()
        )
      ),
    };
  });
