import { functions } from "agent-guard/contracts";
import { Effect, Schema } from "effect";
import { call, defineFunction, sayingChanges } from "iii-effect";
import { siteHosts } from "web-sessions/contracts";

import { accounts, ordinaryOf, works } from "./accounts.ts";
import type { Catalog } from "./catalog.ts";
import { buildCatalog } from "./catalog.ts";
import { confirmedSites, declared } from "./configured.ts";
import { settings } from "./settings.ts";

// Decode only the fields used here.
export const services = defineFunction({
  id: "connect::services::list",
  description: "Services currently offered on Connections.",
  input: Schema.Struct({ delivery: Schema.Literal(false) }),
  output: Schema.Struct({
    services: Schema.Array(
      Schema.Struct({
        id: Schema.String,
        owner: Schema.optionalKey(Schema.String),
        declared: Schema.optionalKey(declared),
        accounts: Schema.Array(Schema.String),
        vendor_host: Schema.optionalKey(Schema.String),
        vendor_sites: Schema.optionalKey(Schema.Array(Schema.String)),
        vendor_reads: Schema.optionalKey(Schema.Array(Schema.String)),
      })
    ),
  }),
  readOnly: true,
});
export const installed = defineFunction({
  id: "engine::functions::list",
  description: "Public functions currently installed.",
  input: Schema.Struct({ include_internal: Schema.Boolean }),
  output: Schema.Struct({
    functions: Schema.Array(
      Schema.Struct({
        function_id: Schema.String,
        worker_name: Schema.optionalKey(Schema.NullOr(Schema.String)),
        namespace: Schema.optionalKey(Schema.NullOr(Schema.String)),
        private: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
      })
    ),
  }),
  readOnly: true,
});
export const refresh = Effect.gen(function* refreshCatalog() {
  const [guard, visible, connected, web, known] = yield* Effect.all(
    [
      call(functions, { only: "all" }),
      call(installed, { include_internal: false }),
      // Without delivery, Connect asks the secret store nothing for these two lists.
      call(services, { delivery: false }).pipe(
        Effect.timeout("2 seconds"),
        // Swallowed on purpose: Connect is optional. Only the site registry and function descriptions remain.
        Effect.orElseSucceed(() => ({ services: [] }))
      ),
      call(siteHosts, {}).pipe(
        Effect.timeout("2 seconds"),
        // Swallowed on purpose: web-sessions is optional. Never retain its old hosts on failure.
        Effect.orElseSucceed(() => ({ sites: [] }))
      ),
      call(accounts, { delivery: false }).pipe(
        Effect.timeout("2 seconds"),
        Effect.map(ordinaryOf),
        // Swallowed on purpose: without its evidence, never say an account is connected.
        Effect.orElseSucceed(() => [])
      ),
    ],
    { concurrency: "unbounded" }
  );
  // agent_call may expose an ID from another namespace under the same name.
  const remote = new Set(
    visible.functions
      .filter((fn) => (fn.namespace ?? "default") !== "default")
      .map((fn) => fn.function_id)
  );
  const publicIds = new Set(
    visible.functions
      .filter((fn) => fn.private !== true && !remote.has(fn.function_id))
      .map((fn) => JSON.stringify([fn.worker_name, fn.function_id]))
  );
  const rows = guard.registry_loaded
    ? guard.functions.filter((fn) =>
        publicIds.has(JSON.stringify([fn.worker, fn.function_id]))
      )
    : [];
  const fresh = connected.services.map((service) => ({
    ...service,
    accounts: service.accounts.filter((label) =>
      known.some(
        (account) => account.account === label && works(account, service.id)
      )
    ),
  }));
  const { extra_sites } = yield* settings.get;
  const extra = confirmedSites(extra_sites, fresh, known);
  return buildCatalog(rows, fresh, web.sites, "default", guard.mode, extra);
}).pipe(
  Effect.timeout("8 seconds"),
  sayingChanges("browser-hints reading public functions and guard decisions", {
    say: "kind",
  }),
  Effect.orElseSucceed((): Catalog => new Map())
);
