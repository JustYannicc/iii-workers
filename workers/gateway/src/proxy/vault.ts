// The proxy holds the envelope key. OAuth records cross iii sealed, and the
// gateway never creates a secret or changes the operator's consumer grants.
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync } from "node:fs";
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import pathsNode from "node:path";

import { Effect, Redacted, Schema } from "effect";
import { call, defineFunction } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { payloadsOffTraces } from "iii-effect/payloads-off";

import type { AccountAudit, VaultOperation } from "./account-audit.ts";
import { DrainTimeout } from "./account-drain.ts";
import {
  denied,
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

// A third of the default 30 s lease. The lease length is a setting and a
// check only proves it has not expired yet, so this bounds the hold; it does
// not prove the lease outlives it. A swap that times out is uncertain and
// stays quarantined until an operator reconciles it.
const SWAP_TIMEOUT = "10 seconds";

interface Options extends VaultPolicy {
  readonly audit: AccountAudit;
  readonly readiness: (signal: AbortSignal, ticket: string) => Promise<boolean>;
  readonly matchesSlots?: (signal: AbortSignal) => Promise<boolean>;
  readonly key: string;
  readonly socket: string;
  readonly check: Effect.Effect<void, unknown>;
}

const isEnvelope = (text: string) =>
  text.length >= 40 && text.length <= 65_536 && /^[A-Za-z0-9_-]+$/u.test(text);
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
    const attempt = Effect.gen(function* checkedSwap() {
      const admitted = yield* Effect.isSuccess(verifySlot(options, account));
      if (!admitted) {
        return "denied" as const;
      }
      // The metadata reads above are asynchronous. A replacement may have
      // taken the lease, or payloads may be traced, by the time they answer,
      // so check both again right before the call. The SDK can still hold the
      // call through an engine outage; the timeout bounds that hold, and a
      // call held past it is never sent. What gets
      // past this anyway lands in the committed intent: a successor
      // quarantines it, and a stale owner cannot resolve it.
      const owned = yield* Effect.isSuccess(options.check);
      if (!owned || !payloadsOffTraces()) {
        return "denied" as const;
      }
      const result = yield* call(
        replace,
        { name: `pool.${account}`, expected, value },
        { timeout: SWAP_TIMEOUT }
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
    const refresh = step && {
      disconnected,
      step,
      digest: createHmac("sha256", Buffer.from(options.key, "hex"))
        .update(step === "claim" ? value : expected)
        .digest("hex"),
    };
    yield* options.audit.perform(account, operation, attempt, refresh);
  });

const changeRecord = (
  options: Options,
  operation: string | string[] | undefined,
  step: "claim" | "commit" | undefined,
  disconnected: AbortSignal,
  { account, expected, value }: typeof input.Type
) =>
  Effect.gen(function* replaceEnvelope() {
    if (!isEnvelope(value) || !(expected === "empty" || isEnvelope(expected))) {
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

// Only a live, gateway-initiated readiness call has these one-use reads.
// Nothing sent by a gateway client can issue a ticket. The companion may
// only return the matching inventory, never the records it checked.
const probeReads = (options: Options) => {
  const live = new Map<
    string,
    { reads: Set<string>; controller: AbortController }
  >();
  const verify = Effect.acquireUseRelease(
    Effect.sync(() => {
      const ticket = randomBytes(32).toString("hex");
      const reads = new Set(options.accounts);
      for (const account of options.serviceAccounts ?? []) {
        reads.add(`key.${account}`);
      }
      live.set(ticket, { reads, controller: new AbortController() });
      return ticket;
    }),
    (ticket) =>
      Effect.tryPromise({
        try: async (signal) => await options.readiness(signal, ticket),
        catch: denied,
      }).pipe(
        Effect.flatMap((ok) => (ok ? Effect.void : Effect.fail(denied())))
      ),
    (ticket) =>
      Effect.sync(() => {
        live.get(ticket)?.controller.abort();
        live.delete(ticket);
      })
  );
  const consume = (ticket: string, account: string, value: string) =>
    live
      .get(ticket)
      ?.reads.delete(value === "key" ? `key.${account}` : account) === true;
  const signalFor = (req: IncomingMessage, res: ServerResponse) => {
    const ticket = req.headers["x-pool-probe"];
    if (ticket === undefined) {
      return;
    }
    const probe = Schema.is(Schema.String)(ticket)
      ? live.get(ticket)
      : undefined;
    if (!probe) {
      return;
    }
    const peer = new AbortController();
    res.once("close", () => {
      peer.abort();
    });
    const signal = AbortSignal.any([peer.signal, probe.controller.signal]);
    signal.addEventListener(
      "abort",
      () => {
        if (!res.writableEnded) {
          res.destroy();
        }
      },
      { once: true }
    );
    return signal;
  };
  return { verify, consume, signalFor };
};

const authorizeRead = (
  options: Options,
  probes: ReturnType<typeof probeReads>,
  request: IncomingMessage,
  { account, expected, value }: typeof input.Type
) =>
  Effect.gen(function* authorizeVaultRequest() {
    const ticket = request.headers["x-pool-probe"];
    if (ticket === undefined) {
      yield* options.audit.available(account);
      return;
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
  });

const respond = (
  options: Options,
  token: Buffer,
  request: IncomingMessage,
  probes: ReturnType<typeof probeReads>,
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
    const operation = request.headers["x-pool-operation"];
    const step = request.headers["x-pool-step"];
    if (step !== undefined && step !== "claim" && step !== "commit") {
      return yield* Effect.fail(denied());
    }
    if (
      (operation === "refresh") !== (step !== undefined) ||
      (expected === "" && operation !== undefined)
    ) {
      return yield* Effect.fail(denied());
    }
    yield* options.check;
    // The journal checks the open claim under its generation fence.
    // No probe ticket can authorize a write.
    if (step !== "commit" || request.headers["x-pool-probe"] !== undefined) {
      yield* authorizeRead(options, probes, request, {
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
    if (value === "key" && expected === "") {
      // Only the preconfigured service slot can resolve its separate grant.
      // Neither a request nor an admin can supply a reference.
      const service = yield* readRecord(options, account, true);
      yield* options.check;
      return Redacted.value(service);
    }
    if (value === "" && expected === "") {
      const secret = Redacted.value(yield* readRecord(options, account));
      if (secret !== "empty" && !isEnvelope(secret)) {
        return yield* Effect.fail(denied());
      }
      yield* options.check;
      return secret;
    }
    return yield* changeRecord(options, operation, step, disconnected, {
      account,
      expected,
      value,
    });
  });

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
      !pathsNode.isAbsolute(options.socket) ||
      !/^[a-f0-9]{64}$/u.test(options.key) ||
      !validPolicy(options)
    ) {
      return yield* Effect.fail(denied());
    }
    const context = yield* Effect.context<IIIWorker>();
    const probes = probeReads(options);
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
    yield* Effect.acquireRelease(
      Effect.callback<Server, VaultRefused>((resume) => {
        const server = createServer(
          { requestTimeout: 15_000, headersTimeout: 5000 },
          (req, res) => {
            res.setHeader("Cache-Control", "no-store");
            // An expired ticket must also cancel reads already in flight.
            // Ordinary mutations finish recording their outcome after disconnect.
            const signal = probes.signalFor(req, res);
            // Only a claim still waiting for holds can be abandoned.
            const peer = new AbortController();
            res.once("close", () => {
              peer.abort();
            });
            run(
              respond(options, token, req, probes, peer.signal).pipe(
                Effect.catchIf(
                  (error) => error instanceof DrainTimeout,
                  () => Effect.succeed<typeof notRotated>(notRotated)
                ),
                Effect.matchCause({
                  onFailure: () => {
                    res.writeHead(403);
                    res.end();
                  },
                  onSuccess: (answer) => {
                    if (signal?.aborted !== true && !res.destroyed) {
                      if (answer === notRotated) {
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
          resume(Effect.fail(denied()));
        });
        server.listen(options.socket, () => {
          try {
            chmodSync(options.socket, 0o600);
            resume(Effect.succeed(server));
          } catch {
            server.close();
            resume(Effect.fail(denied()));
          }
        });
      }),
      (server) =>
        Effect.callback<undefined>((resume) => {
          server.close(() => {
            resume(Effect.undefined);
          });
          server.closeAllConnections();
        })
    );
    return {
      verify: policy.pipe(
        Effect.andThen(probes.verify),
        Effect.andThen(options.check),
        Effect.mapError(denied)
      ),
    };
  });
