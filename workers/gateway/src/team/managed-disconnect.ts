import { Effect } from "effect";

import { AccountBlocked } from "../proxy/account-blocked.ts";
import type { ExpectedSlot } from "../proxy/client.ts";
import { GrantBlocked } from "../proxy/grant-check.ts";
import { VaultRefused } from "../proxy/vault-records.ts";
import type { AdminStep } from "./managed-admin.ts";
import { unavailable, unknown } from "./managed-framing.ts";
import type { RunTask } from "./managed-models.ts";
import { targetOf } from "./managed-sign-in.ts";

export type Disconnect = (
  account: string,
  actor: string
) => Effect.Effect<"disconnecting" | "disconnected", unknown>;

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
  run: async (principal, _session, account, signal) => {
    const result = await run(
      disconnect(account, principal.caller).pipe(Effect.result),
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
    // The durable intent names the actor. Its completion and the one
    // successful administrator audit commit in the same transaction.
    return {
      data: Buffer.from(JSON.stringify({ state: result.success })),
      journal: false,
      applied: true,
    };
  },
});
