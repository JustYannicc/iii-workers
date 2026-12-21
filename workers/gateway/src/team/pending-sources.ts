/* oxlint-disable no-redeclare -- a schema and its type share a name, as the modules this file stands for name them. */
// TEMPORARY: the gateway's team pool, before the module that owns it exists. `TeamPool`,
// `TeamPoolState`, `Reason` and `notConfigured` are replaced by imports from `team-pool.ts` beside
// contracts.ts, which managed-mode startup provides (`Reason` there comes from
// `managed-contract/status`), and this file is deleted then. Nothing in it answers anything.
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

// The reasons managed-mode startup gives for a pool that is not ready.
export const Reason = Schema.Literals([
  "starting",
  "access_unavailable",
  "ledger_unavailable",
  "draining",
  "stopped",
]);
export type Reason = typeof Reason.Type;

export type TeamPoolState =
  | { readonly configured: false }
  | {
      readonly configured: true;
      readonly ready: boolean;
      readonly reason?: Reason;
    };

export class TeamPool extends Context.Service<
  TeamPool,
  { readonly current: Effect.Effect<TeamPoolState> }
>()("gateway/TeamPool") {}

export const notConfigured: Layer.Layer<TeamPool> = Layer.succeed(TeamPool, {
  current: Effect.succeed<TeamPoolState>({ configured: false }),
});
