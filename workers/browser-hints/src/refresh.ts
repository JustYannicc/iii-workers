import { functions } from "agent-guard/contracts";
import { Effect, Schema } from "effect";
import { call, defineFunction, sayingChanges } from "iii-effect";
import { siteHosts } from "web-sessions/contracts";

import type { Catalog } from "./catalog.ts";
import { buildCatalog } from "./catalog.ts";

// Decode only the fields used here. No names of accounts survive the refresh.
export const services = defineFunction({
  id: "connect::services::list",
  description: "Services currently offered on Connections.",
  input: Schema.Struct({}),
  output: Schema.Struct({
    services: Schema.Array(
      Schema.Struct({
        id: Schema.String,
        owner: Schema.optionalKey(Schema.String),
        accounts: Schema.Array(Schema.String),
        vendor_host: Schema.optionalKey(Schema.String),
      })
    ),
  }),
  readOnly: true,
});
export const expired = defineFunction({
  id: "connect::accounts::list",
  description: "Accounts waiting for the person to sign in again.",
  input: Schema.Struct({ needs_person: Schema.Literal(true) }),
  output: Schema.Struct({
    accounts: Schema.Array(
      Schema.Struct({
        account: Schema.String,
        service: Schema.String,
        services: Schema.optionalKey(Schema.Array(Schema.String)),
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
  const [guard, visible, connected, web, pending] = yield* Effect.all(
    [
      call(functions, { only: "all" }),
      call(installed, { include_internal: false }),
      call(services, {}).pipe(
        Effect.timeout("2 seconds"),
        // Swallowed on purpose: Connect is optional. Only the site registry and function descriptions remain.
        Effect.orElseSucceed(() => ({ services: [] }))
      ),
      call(siteHosts, {}).pipe(
        Effect.timeout("2 seconds"),
        // Swallowed on purpose: web-sessions is optional. Never retain its old hosts on failure.
        Effect.orElseSucceed(() => ({ sites: [] }))
      ),
      call(expired, { needs_person: true }).pipe(
        Effect.timeout("2 seconds"),
        // Swallowed on purpose: without freshness evidence, never say an account is connected.
        Effect.orElseSucceed(() => null)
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
  return buildCatalog(
    rows,
    connected.services.map((service) => ({
      ...service,
      accounts:
        pending === null
          ? []
          : service.accounts.filter(
              (label) =>
                !pending.accounts.some(
                  (account) =>
                    account.account === label &&
                    (account.services ?? [account.service]).includes(service.id)
                )
            ),
    })),
    web.sites,
    "default",
    guard.mode
  );
}).pipe(
  Effect.timeout("8 seconds"),
  sayingChanges("browser-hints reading public functions and guard decisions", {
    say: "kind",
  }),
  Effect.orElseSucceed((): Catalog => new Map())
);
