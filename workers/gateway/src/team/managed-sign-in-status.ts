// Row 15: the state of one account slot after a lost reply or a 502 on row
// 10, as contract v3.3 defines it. It names no address, credential, provider
// account or other slot, and identifies no attempt.
//   uncertain:    the account journal holds an unreconciled uncertain outcome.
//                 A sign-out and a new sign-in clear it;
//   pending:      the journal holds an entry with no outcome yet (claimed,
//                 draining or pending, a refresh included), or Proxy holds a
//                 pending sign-in or a running credential change. With the
//                 reason secret_store a renewed sign-in waits for the store;
//   connected:    the latest sign-in outcome is applied and Proxy's inventory
//                 shows the slot connected now;
//   disconnected: otherwise.
import { Effect } from "effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { SqlClient } from "effect/sql";
import { fenced } from "iii-effect-adapters/generation";
import type { Generation } from "iii-effect-adapters/generation";

import { Slot } from "../pool-sign-in.ts";
import type { AccountControl } from "../pool-sign-in.ts";
import { requireReadCommitted } from "../proxy/account-audit.ts";
import { journalTable } from "../proxy/account-drain.ts";
import type { ExpectedSlot } from "../proxy/client.ts";
import type { AdminStep, StepResult } from "./managed-admin.ts";
import { unavailable } from "./managed-framing.ts";
import type { RunTask } from "./managed-models.ts";

export type Journal =
  | "disconnecting"
  | "admin_disconnected"
  | "uncertain"
  | "pending"
  | "storing"
  | "applied"
  | "absent";

class JournalUnreadable extends Schema.TaggedError<JournalUnreadable>()(
  "JournalUnreadable",
  {}
) {}

// One read, under the lease, of the journal beside the lease table. A
// journal hidden by row security cannot be read honestly, so it refuses.
export const journalState = (token: Generation, account: string) =>
  fenced(
    token,
    Effect.gen(function* readJournal() {
      yield* requireReadCommitted;
      const sql = yield* SqlClient.SqlClient;
      const { table, regclass } = yield* journalTable("lease");
      const [row] = yield* sql<{
        secured: boolean;
        disconnecting: boolean;
        disconnected: boolean;
        uncertain: boolean;
        open: boolean;
        storing: boolean;
        applied: boolean;
      }>`SELECT
        pg_catalog.row_security_active(${regclass}) AS secured,
        EXISTS(SELECT 1 FROM ${table} WHERE pool=${token.pool} AND account=${account}
          AND phase='disconnecting') AS disconnecting,
        EXISTS(SELECT 1 FROM ${table} WHERE pool=${token.pool} AND account=${account}
          AND phase='disconnected') AS disconnected,
        EXISTS(SELECT 1 FROM ${table} WHERE pool=${token.pool} AND account=${account}
          AND outcome='uncertain' AND reconciled_at IS NULL) AS uncertain,
        EXISTS(SELECT 1 FROM ${table} WHERE pool=${token.pool} AND account=${account}
          AND outcome IS NULL) AS open,
        EXISTS(SELECT 1 FROM ${table} WHERE pool=${token.pool} AND account=${account}
          AND operation='refresh' AND phase='pending' AND outcome IS NULL
          AND claim_digest IS NOT NULL) AS storing,
        COALESCE((SELECT outcome='applied' FROM ${table} WHERE pool=${token.pool}
          AND account=${account} AND operation='account.sign_in' AND outcome IS NOT NULL
          ORDER BY resolved_at DESC, started_at DESC LIMIT 1), false) AS applied`;
      if (row === undefined || row.secured) {
        return yield* new JournalUnreadable();
      }
      if (row.disconnecting) {
        return "disconnecting" satisfies Journal;
      }
      if (row.uncertain) {
        return "uncertain" satisfies Journal;
      }
      // A renewal's second write is under way: the store may still take it.
      if (row.storing) {
        return "storing" satisfies Journal;
      }
      if (row.open) {
        return "pending" satisfies Journal;
      }
      if (row.disconnected) {
        return "admin_disconnected" satisfies Journal;
      }
      return row.applied ? ("applied" satisfies Journal) : "absent";
    })
  );

export interface StatusProxy extends Pick<AccountControl, "inventory"> {
  readonly signInPending: (
    account: string,
    signal: AbortSignal
  ) => Promise<boolean>;
}

const strict = { onExcessProperty: "error" } as const;
// Only a caller that asks for detail gets the reason: earlier command lines
// refuse a reply with a field they do not know.
const StatusInput = Schema.Struct({
  account: Slot,
  detail: Schema.optionalKey(Schema.Literal(true)),
});

const state = (
  value:
    | "disconnecting"
    | "admin_disconnected"
    | "uncertain"
    | "pending"
    | "connected"
    | "disconnected",
  reason?: "secret_store"
) =>
  ({
    data: Buffer.from(JSON.stringify({ state: value, reason })),
    journal: true,
  }) satisfies StepResult;
const failed: StepResult = { answer: unavailable, journal: true };

export const signInStatusStep = (
  slots: readonly ExpectedSlot[],
  read: (account: string, signal: AbortSignal) => Promise<Journal>,
  proxy: StatusProxy
): AdminStep<{
  readonly account: string;
  readonly provider: string;
  readonly detail: boolean;
}> => ({
  action: "sign-in.status",
  account: (input) => input.account,
  // Only a slot the deployment signs in: not a service or inactive one.
  decode: (value) => {
    const input = Option.getOrUndefined(
      Schema.decodeUnknownOption(StatusInput)(value, strict)
    );
    const slot = slots.find(
      (candidate) =>
        candidate.account === input?.account &&
        candidate.service !== true &&
        candidate.inactive !== true
    );
    return slot === undefined
      ? undefined
      : {
          account: slot.account,
          provider: slot.provider,
          detail: input?.detail === true,
        };
  },
  run: async (_principal, _session, { account, provider, detail }, signal) => {
    let journal: Journal;
    try {
      journal = await read(account, signal);
    } catch {
      return failed;
    }
    // Still pending, but signing it out now would throw a sign-in away.
    if (journal === "storing") {
      return state("pending", detail ? "secret_store" : undefined);
    }
    if (
      journal === "disconnecting" ||
      journal === "uncertain" ||
      journal === "pending"
    ) {
      return state(journal);
    }
    try {
      if (await proxy.signInPending(account, signal)) {
        return state("pending");
      }
      if (journal === "admin_disconnected") {
        return state(journal);
      }
      if (journal === "absent") {
        return state("disconnected");
      }
      const inventory = await proxy.inventory(signal);
      const routes = inventory.filter((route) => route.account === account);
      const connected =
        routes.length > 0 &&
        routes.every((route) => route.provider === provider && route.connected);
      return state(connected ? "connected" : "disconnected");
    } catch {
      return failed;
    }
  },
});

// The journal read as the managed runtime runs it.
export const journalReader =
  (token: Generation, run: RunTask) =>
  async (account: string, signal: AbortSignal) =>
    await run(journalState(token, account).pipe(Effect.orDie), signal);
