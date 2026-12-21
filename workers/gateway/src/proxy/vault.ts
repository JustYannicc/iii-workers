// The proxy holds the envelope key. OAuth records cross iii sealed, and the
// gateway never creates a secret or changes the operator's consumer grants.
// Parsing, answering, swapping and retiring stay in one file: each step's
// checks depend on the one before it, and splitting them would hide that.
import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { chmodSync } from "node:fs";
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import pathsNode from "node:path";

import { Clock, Effect, identity, Redacted, Schema } from "effect";
import { call, defineFunction } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import type { PoolRuntime } from "iii-effect-adapters/pool-runtime";
import { payloadsOffTraces } from "iii-effect/payloads-off";

import type { AccountAudit, VaultOperation } from "./account-audit.ts";
import type { DisconnectWork } from "./account-disconnect.ts";
import { DrainTimeout, RefreshDrain } from "./account-drain.ts";
import type { proxyClient } from "./client.ts";
import { refreshContinuations } from "./refresh-continuation.ts";
import { disconnectAccount, emptyMarker } from "./vault-disconnect.ts";
import { probeReads } from "./vault-probes.ts";
import {
  denied,
  isEnvelope,
  readRecord,
  verifySlot,
  validPolicy,
} from "./vault-records.ts";
import type { VaultPolicy, VaultRefused } from "./vault-records.ts";

const notRotated = Symbol("not_rotated");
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

const markerAllowed = (options: Options, account: string, raw: string) =>
  options.consumer === "pools" &&
  options.serviceAccounts?.includes(account) !== true &&
  options.inactiveAccounts?.includes(account) !== true &&
  emptyMarker(raw);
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
const checkedSwap = (
  options: Options,
  account: string,
  expected: string,
  value: string,
  step?: "claim" | "commit" | "clear",
  disconnected?: AbortSignal
) =>
  Effect.gen(function* sendSwap() {
    const admitted = yield* Effect.isSuccess(verifySlot(options, account));
    if (!admitted) {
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
    const result = yield* call(
      replace,
      { name: `pool.${account}`, expected, value },
      { timeout: swapTimeout(options.ttlMs) }
    ).pipe(
      Effect.map(({ swapped }) =>
        swapped ? ("applied" as const) : ("failed" as const)
      ),
      Effect.catch(({ code }) =>
        code === "SECRET_FORBIDDEN" || code === "FORBIDDEN"
          ? Effect.succeed("denied" as const)
          : Effect.fail(denied())
      )
    );
    // A lost post-write check is uncertain. Only the intent owner may
    // resolve it, and no caller can repeat it while the slot is quarantined.
    if (result === "applied") {
      const committed = yield* readRecord(options, account);
      if (Redacted.value(committed) !== value) {
        return yield* Effect.fail(denied());
      }
    }
    return result;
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
    yield* verifySlot(options, account);
    // Stock CAS checks the calling consumer, but cannot atomically require
    // the exact grant set or backend. Recheck inside the durable intent.
    const attempt = checkedSwap(
      options,
      account,
      expected,
      value,
      step,
      disconnected
    );
    const refresh = step && {
      step,
      fingerprint:
        step === "commit" && options.consumer === "pools"
          ? options.commitProof?.(account, value)
          : undefined,
      digest: createHmac("sha256", claimDigestKey(options.key))
        .update(step === "claim" ? value : expected)
        .digest("hex"),
    };
    yield* options.audit.perform(
      account,
      operation,
      attempt,
      refresh,
      disconnected,
      markerAllowed(options, account, expected)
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

const authorizeRead = (
  options: Options,
  probes: ReturnType<typeof probeReads>,
  request: IncomingMessage,
  { account, expected, value }: typeof input.Type
) =>
  Effect.gen(function* authorizeVaultRequest() {
    const ticket = request.headers["x-pool-probe"];
    if (ticket === undefined) {
      return yield* options.audit.available(account);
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
    // reporting a busy or quarantined slot only blocks normal operations.
    yield* options.audit.isAvailable(account);
    return "probe" as const;
  });

const retryHeader = "x-pool-final-retry";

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
    let held = false;
    if (step !== "commit" || request.headers["x-pool-probe"] !== undefined) {
      held =
        (yield* authorizeRead(options, probes, request, {
          account,
          expected,
          value,
        })) === "disconnected";
    }
    if (
      options.inactiveAccounts?.includes(account) === true &&
      (value !== "" || expected !== "")
    ) {
      return yield* Effect.fail(denied());
    }
    if (value === "key" && expected === "") {
      // Only the preconfigured service slot can resolve its separate grant.
      // Neither a request nor an admin can supply a reference.
      const service = yield* readRecord(options, account, true);
      yield* options.check;
      return Redacted.value(service);
    }
    if (value === "" && expected === "") {
      const secret = Redacted.value(yield* readRecord(options, account));
      const marker = markerAllowed(options, account, secret);
      if (!(marker || (!held && (secret === "empty" || isEnvelope(secret))))) {
        return yield* Effect.fail(denied());
      }
      yield* options.check;
      return secret;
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
    yield* change.pipe(
      Effect.provideService(RefreshDrain, {
        ...claim,
        stopping: options.stopping,
      })
    );
    claims.forget(account);
    return yield* hold(value, response, (replacement) =>
      options.check.pipe(
        Effect.andThen(
          changeRecord(options, "refresh", "commit", replacement.disconnected, {
            account,
            expected: value,
            value: replacement.value,
          })
        )
      )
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

export const serveVault = (options: Options) =>
  Effect.gen(function* openVault() {
    if (
      !Number.isSafeInteger(options.ttlMs) ||
      options.ttlMs < 3 ||
      !pathsNode.isAbsolute(options.socket) ||
      !/^[a-f0-9]{64}$/u.test(options.key) ||
      !validPolicy(options)
    ) {
      return yield* Effect.fail(denied());
    }
    const context = yield* Effect.context<IIIWorker>();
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
                Effect.matchCause({
                  onFailure: () => {
                    if (res.writableEnded || res.destroyed) {
                      return;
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
        Effect.andThen(probes.verify),
        Effect.andThen(options.check),
        Effect.mapError(denied)
      ),
    };
  });
