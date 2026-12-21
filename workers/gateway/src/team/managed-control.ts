// Assembles the identity and administration routes from the managed
// runtime's own Access client, router and lease, and records each request.
import type { boundAccessClient } from "access/client";
import { Effect, References } from "effect";
import type { Generation } from "iii-effect-adapters/generation";
import { handoverRoute } from "managed-contract/routes";

import type { Router } from "../routing/router.ts";
import { adminJournal } from "./managed-admin-audit.ts";
import { serveAdmin } from "./managed-admin.ts";
import type { AdminDeps, AdminStep } from "./managed-admin.ts";
import type { AdminRoute, Observed } from "./managed-http.ts";
import { managedRoutes } from "./managed-http.ts";
import { listKeysStep, revokeKeyStep } from "./managed-keys.ts";
import { policyStep, setEnabledStep } from "./managed-models.ts";
import type { RunTask } from "./managed-models.ts";

type Loggers = (typeof References.CurrentLoggers)["Service"];

// One line per identity request: its row, status, duration and fixed phase.
// Annotations and spans are cleared so nothing of the caller's rides along.
export const observeAccess = (loggers: Loggers) => (event: Observed) => {
  Effect.runSync(
    Effect.logInfo("managed_access").pipe(
      Effect.provideService(References.CurrentLogAnnotations, {
        row: event.row,
        status: event.status,
        ms: event.ms,
        phase: event.phase,
      }),
      Effect.provideService(References.CurrentLogSpans, []),
      Effect.provideService(References.CurrentLoggers, loggers)
    )
  );
};

const route =
  <I>(deps: AdminDeps, step: AdminStep<I>): AdminRoute =>
  async (req, res, row) =>
    await serveAdmin(deps, step, req, res, row);

const replyCap = (path: string) => handoverRoute(path)?.maxReplyBytes ?? 0;

// The administrator rows this worker serves, by exact path.
export const adminRoutes = (
  deps: AdminDeps,
  keys: Pick<ReturnType<typeof boundAccessClient>, "listKeys" | "revokeKey">,
  router: Pick<Router, "catalog" | "setEnabled">,
  run: RunTask
): ReadonlyMap<string, AdminRoute> => {
  const policy = {
    access: deps.access,
    router,
    run,
    now: deps.now,
    maxReplyBytes: replyCap("/pool/v1/models/policy"),
  };
  return new Map<string, AdminRoute>([
    ["/access/v1/keys/list", route(deps, listKeysStep(keys))],
    ["/access/v1/keys/revoke", route(deps, revokeKeyStep(keys))],
    ["/pool/v1/models/set-enabled", route(deps, setEnabledStep(policy))],
    ["/pool/v1/models/policy", route(deps, policyStep(policy))],
  ]);
};

export interface ControlInputs {
  readonly access: Pick<
    ReturnType<typeof boundAccessClient>,
    "exchange" | "verifySession" | "listKeys" | "revokeKey"
  >;
  readonly router: Pick<Router, "catalog" | "setEnabled">;
  readonly run: RunTask;
  readonly token: Generation;
  readonly serving: () => boolean;
  readonly loggers: Loggers;
}

export const controlRoutes = (inputs: ControlInputs) => {
  const journal = adminJournal(inputs.token);
  const deps: AdminDeps = {
    access: inputs.access,
    record: async (entry, signal) => {
      await inputs.run(journal(entry).pipe(Effect.orDie), signal);
    },
    serving: inputs.serving,
    now: () => Date.now(),
  };
  return managedRoutes({
    exchange: inputs.access.exchange,
    serving: inputs.serving,
    admin: adminRoutes(deps, inputs.access, inputs.router, inputs.run),
    observe: observeAccess(inputs.loggers),
  });
};
