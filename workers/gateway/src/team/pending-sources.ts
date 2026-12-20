/* oxlint-disable no-redeclare -- a schema and its type share a name, as the modules this file stands for name them. */
// TEMPORARY: what the team panels call, before the modules that own it exist. Each part is
// replaced by an import when its owner lands, and this file is deleted then:
// - `watchStatus` by `status` from `watch/contracts`, its view by `StatusView` from `watch/report`
//   (mirrored in panels-contract.ts, which the page imports, so this file never reaches the page);
// - `TeamPool`, `TeamPoolState`, `Reason` and `notConfigured` by `team-pool.ts` beside
//   contracts.ts, which managed-mode startup provides (`Reason` there comes from
//   `managed-contract/status`).
// Every shape here mirrors its owner's; nothing in it answers anything.
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { defineFunction } from "iii-effect/contract";

import { StatusView } from "./panels-contract.ts";

export { StatusView } from "./panels-contract.ts";

export const watchStatus = defineFunction({
  description:
    "The pool's health: per provider its level, account counts and next reset, exact capacity figures always null in v1; incidents without times.",
  id: "watch::status",
  input: Schema.Struct({}),
  output: StatusView,
  readOnly: true,
});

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
