import { randomBytes } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";

import { Effect, Schema } from "effect";

import { denied } from "./vault-records.ts";
import type { VaultPolicy } from "./vault-records.ts";

interface ProbeOptions extends VaultPolicy {
  readonly readiness: (signal: AbortSignal, ticket: string) => Promise<boolean>;
}

// Only a live, gateway-initiated readiness call has these one-use reads.
// Nothing sent by a gateway client can issue a ticket. The companion may
// only return the matching inventory, never the records it checked.
export const probeReads = (options: ProbeOptions) => {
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
