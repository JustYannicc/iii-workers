import { randomBytes } from "node:crypto";

import { Effect, ErrorReporter, Redacted, References } from "effect";
import type { IIIWorker } from "iii-effect";

import type {
  DisconnectWork,
  disconnectJournal,
} from "./account-disconnect.ts";
import type { proxyClient } from "./client.ts";
import {
  denied,
  emptyMarker,
  isEnvelope,
  readRecord,
} from "./vault-records.ts";
import type { VaultPolicy } from "./vault-records.ts";

// A store that is slow, unreachable or over its limit must not delay a cut.
const lookMs = 1000;
type Peer = Pick<
  ReturnType<typeof proxyClient>,
  "supportsDisconnect" | "forget" | "signInPending"
>;
type Replace = (
  account: string,
  expected: string,
  value: string
) => Effect.Effect<string, unknown, IIIWorker>;
interface Source extends VaultPolicy {
  readonly stopping: () => boolean;
  readonly snapshot: (account: string) => () => void;
  readonly peer: Peer;
  readonly disconnect: ReturnType<typeof disconnectJournal>;
  readonly replace: Replace;
  readonly cancel: () => void;
}

const confirm = (check: (signal: AbortSignal) => Promise<boolean>) =>
  Effect.tryPromise({ try: check, catch: denied }).pipe(
    Effect.flatMap((ok) => (ok ? Effect.void : Effect.fail(denied())))
  );

// When a competing write won, read the winner under the same durable
// exclusion. Never replay an ambiguous swap.
const clear = (source: Source, account: string) =>
  Effect.gen(function* clearSlot() {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      if (source.stopping()) {
        return yield* Effect.fail(denied());
      }
      const expected = Redacted.value(yield* readRecord(source, account));
      if (
        source.stopping() ||
        !(expected === "empty" || emptyMarker(expected) || isEnvelope(expected))
      ) {
        return yield* Effect.fail(denied());
      }
      const next = `pool-v1.empty.${randomBytes(32).toString("hex")}`;
      const result = yield* source.replace(account, expected, next);
      if (result === "applied") {
        return;
      }
      if (result !== "failed") {
        break;
      }
    }
    return yield* Effect.fail(denied());
  });

export const disconnectAccount = (
  source: Source,
  account: string,
  actor: string,
  record: DisconnectWork<never>["record"],
  deadline?: number
) =>
  Effect.gen(function* disconnect() {
    if (
      source.consumer !== "pools" ||
      !source.accounts.includes(account) ||
      source.inactiveAccounts?.includes(account) === true ||
      source.serviceAccounts?.includes(account) === true ||
      source.stopping()
    ) {
      return yield* Effect.fail(denied());
    }
    const pending = Effect.gen(function* checkPending() {
      yield* confirm(source.peer.supportsDisconnect);
      if (source.stopping()) {
        return yield* Effect.fail(denied());
      }
      // The record only tells whether an account already signed out needs a
      // new hold. Not knowing never keeps a slot open: take the hold, and
      // leave the clear to answer for the store.
      const empty = yield* readRecord(source, account).pipe(
        Effect.map((current) => emptyMarker(Redacted.value(current))),
        Effect.timeout(lookMs),
        Effect.orElseSucceed(() => "unknown" as const)
      );
      if (source.stopping()) {
        return yield* Effect.fail(denied());
      }
      const signingIn = yield* Effect.tryPromise({
        try: async (signal) => await source.peer.signInPending(account, signal),
        catch: denied,
      });
      return signingIn || (empty === "unknown" ? empty : !empty);
    });
    return yield* source.disconnect({
      account,
      actor,
      record,
      deadline,
      pending,
      stopping: source.stopping,
      cut: () => {
        source.snapshot(account)();
        source.cancel();
      },
      forget: confirm(
        async (signal) => await source.peer.forget(account, signal)
      ),
      clear: clear(source, account),
    });
  }).pipe(
    Effect.withTracerEnabled(false),
    Effect.provideService(References.CurrentLoggers, new Set()),
    Effect.provideService(ErrorReporter.CurrentErrorReporters, new Set())
  );
