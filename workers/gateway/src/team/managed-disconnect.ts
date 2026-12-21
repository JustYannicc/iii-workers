import { Effect } from "effect";

import { AccountBlocked } from "../proxy/account-blocked.ts";
import type { ExpectedSlot } from "../proxy/client.ts";
import { GrantBlocked } from "../proxy/grant-check.ts";
import { VaultRefused } from "../proxy/vault-records.ts";
import { JOURNAL_MS } from "./managed-admin.ts";
import type { AdminStep } from "./managed-admin.ts";
import { unavailable, unknown } from "./managed-framing.ts";
import type { RunTask } from "./managed-models.ts";
import { targetOf } from "./managed-sign-in.ts";

export type Disconnect = (
  account: string,
  actor: string,
  deadline: number
) => Effect.Effect<"disconnecting" | "disconnected" | "completed", unknown>;

// What the work after the hold leaves the answer: the gate's audit row and
// a second to reply, inside the route's own deadline.
const REPLY_MS = 1000;

// Row 16 takes one literal slot. A JSON decoder alone would accept two
// account keys and silently choose the last one.
const exact =
  /^\s*\{\s*"account"\s*:\s*"(?<account>[a-z][a-z0-9-]{0,47})"\s*\}\s*$/u;

export const disconnectStep = ({
  slots,
  disconnect,
  run,
}: {
  readonly slots: readonly ExpectedSlot[];
  readonly disconnect: Disconnect;
  readonly run: RunTask;
}): AdminStep<string> => ({
  action: "accounts.disconnect",
  account: (account) => account,
  decode: (_value, bytes) => {
    const slot = exact.exec(bytes.toString("utf-8"))?.groups?.account;
    return slot === undefined ? undefined : targetOf(slots)(slot)?.account;
  },
  run: async (principal, _session, account, signal, remainingMs) => {
    const deadline =
      performance.now() + Math.max(0, remainingMs() - JOURNAL_MS - REPLY_MS);
    const result = await run(
      disconnect(account, principal.caller, deadline).pipe(Effect.result),
      signal
    );
    if (result._tag === "Failure") {
      const { failure } = result;
      if (
        failure instanceof GrantBlocked ||
        failure instanceof AccountBlocked
      ) {
        return { answer: { status: 409, code: "blocked" }, journal: true };
      }
      return {
        answer: failure instanceof VaultRefused ? unavailable : unknown,
        journal: true,
      };
    }
    const state =
      result.success === "disconnecting" ? "disconnecting" : "disconnected";
    const data = Buffer.from(JSON.stringify({ state }));
    // Routing stopped but the clear is not confirmed: the gate records the
    // attempt as uncertain under this administrator.
    if (result.success === "disconnecting") {
      return { data, journal: true, applied: true, outcome: "uncertain" };
    }
    // The journal records a confirmed clear once, as ok, under whoever
    // started it. Finishing someone else's hold is this caller's own act, so
    // the gate records it as ok under this caller too; a no-op writes nothing.
    return {
      data,
      journal: result.success === "completed",
      applied: true,
    };
  },
});
