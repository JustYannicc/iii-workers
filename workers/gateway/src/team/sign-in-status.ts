import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { fenced } from "iii-effect-adapters/generation";
import type { Generation } from "iii-effect-adapters/generation";

import { ok } from "../pool-http.ts";
import { Slot } from "../pool-sign-in.ts";
import type { AccountControl } from "../pool-sign-in.ts";
import { requireReadCommitted } from "../proxy/account-audit.ts";
import type { ExpectedSlot } from "../proxy/client.ts";
import { adminFailure, verifyAdmin } from "./admin.ts";
import type { AdminAccess } from "./admin.ts";
import { refused, unavailable } from "./managed-http.ts";
import type { AdminAction } from "./managed-http.ts";

const valid = Schema.is(Schema.Struct({ account: Slot }));
type Journal = "uncertain" | "applied" | "absent";

// Open claims, including refreshes, take priority over a previous success.
// Never expose the journal row or the inventory outside this worker.
export const signInJournalState = (token: Generation, account: string) =>
  fenced(
    token,
    Effect.gen(function* read() {
      yield* requireReadCommitted;
      const sql = yield* SqlClient.SqlClient;
      const [row] = yield* sql<{ state: Journal }>`SELECT CASE
      WHEN row_security_active('pool_account_audit') THEN 'uncertain'
      WHEN EXISTS(SELECT 1 FROM pool_account_audit WHERE pool=${token.pool}
        AND account=${account} AND (outcome IS NULL OR (outcome='uncertain' AND reconciled_at IS NULL))) THEN 'uncertain'
      WHEN (SELECT outcome FROM pool_account_audit WHERE pool=${token.pool}
        AND account=${account} AND operation='account.sign_in'
        ORDER BY started_at DESC, resolved_at DESC LIMIT 1)='applied' THEN 'applied'
      ELSE 'absent' END AS state`;
      return row?.state ?? "uncertain";
    })
  );

interface StatusProxy extends Pick<AccountControl, "inventory"> {
  readonly pending: (account: string, signal: AbortSignal) => Promise<boolean>;
}

export const signInStatus =
  (
    access: AdminAccess,
    slots: readonly ExpectedSlot[],
    read: (account: string, signal: AbortSignal) => Promise<Journal>,
    proxy: StatusProxy
  ): AdminAction =>
  async ({ handle, signal, body, actor }) => {
    if (!valid(body) || Object.keys(body).length !== 1) {
      return refused(400, "invalid_request");
    }
    const { account } = body;
    const slot = slots.find(
      (candidate) =>
        candidate.account === account &&
        candidate.service !== true &&
        candidate.inactive !== true
    );
    if (!slot) {
      return refused(400, "invalid_request");
    }
    const verified = await Effect.runPromise(
      Effect.result(verifyAdmin(access, handle, signal))
    );
    if (verified._tag === "Failure") {
      return adminFailure(verified.failure);
    }
    if (verified.success.caller !== actor) {
      return refused(403, "access_denied");
    }
    let state: Journal;
    try {
      state = await read(account, signal);
    } catch {
      return unavailable();
    }
    if (state === "uncertain") {
      return ok({ state });
    }
    try {
      if (await proxy.pending(account, signal)) {
        return ok({ state: "pending" });
      }
      if (state === "applied") {
        const inventory = await proxy.inventory(signal);
        const matches = inventory.filter((route) => route.account === account);
        if (
          matches.length > 0 &&
          matches.every(
            (route) => route.provider === slot.provider && route.connected
          )
        ) {
          return ok({ state: "connected" });
        }
      }
      return ok({ state: "disconnected" });
    } catch {
      return ok({ state: "uncertain" });
    }
  };
