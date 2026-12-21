// Assembles the identity and administration routes from the managed
// runtime's own Access client, router and lease. Tool uploads stay unlogged.
import type { boundAccessClient } from "access/client";
import { Effect, References } from "effect";
import type { Generation } from "iii-effect-adapters/generation";
import { handoverRoute } from "managed-contract/routes";

import type { AccountControl } from "../pool-sign-in.ts";
import type { ExpectedSlot } from "../proxy/client.ts";
import type { Router } from "../routing/router.ts";
import { adminJournal } from "./managed-admin-audit.ts";
import { serveAdmin } from "./managed-admin.ts";
import type { AdminDeps, AdminStep } from "./managed-admin.ts";
import { disconnectStep } from "./managed-disconnect.ts";
import type { Disconnect } from "./managed-disconnect.ts";
import type {
  AdminRoute,
  Observed,
  ManagedRoutesOptions,
} from "./managed-http.ts";
import { managedRoutes } from "./managed-http.ts";
import { listKeysStep, revokeKeyStep } from "./managed-keys.ts";
import { policyStep, setEnabledStep } from "./managed-models.ts";
import type { RunTask } from "./managed-models.ts";
import { journalReader, signInStatusStep } from "./managed-sign-in-status.ts";
import type { Journal, StatusProxy } from "./managed-sign-in-status.ts";
import { signInSteps } from "./managed-sign-in.ts";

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
export interface AdminSources {
  readonly keys: Pick<
    ReturnType<typeof boundAccessClient>,
    "listKeys" | "revokeKey"
  >;
  readonly router: Pick<Router, "catalog" | "setEnabled">;
  readonly proxy: AccountControl & StatusProxy;
  readonly disconnect: Disconnect;
  readonly slots: readonly ExpectedSlot[];
  readonly journal: (account: string, signal: AbortSignal) => Promise<Journal>;
  readonly run: RunTask;
}

// The administrator rows this worker serves, by exact path.
export const adminRoutes = (
  deps: AdminDeps,
  sources: AdminSources
): ReadonlyMap<string, AdminRoute> => {
  const policy = {
    access: deps.access,
    router: sources.router,
    run: sources.run,
    now: deps.now,
    maxReplyBytes: replyCap("/pool/v1/models/policy"),
  };
  const signIn = signInSteps(sources.proxy, sources.slots);
  return new Map<string, AdminRoute>([
    ["/access/v1/keys/list", route(deps, listKeysStep(sources.keys))],
    ["/access/v1/keys/revoke", route(deps, revokeKeyStep(sources.keys))],
    ["/pool/v1/accounts/disconnect", route(deps, disconnectStep(sources))],
    ["/pool/v1/sign-in/start", route(deps, signIn.start)],
    ["/pool/v1/sign-in/complete", route(deps, signIn.complete)],
    ["/pool/v1/models/set-enabled", route(deps, setEnabledStep(policy))],
    ["/pool/v1/models/policy", route(deps, policyStep(policy))],
    [
      "/pool/v1/sign-in/status",
      route(
        deps,
        signInStatusStep(sources.slots, sources.journal, sources.proxy)
      ),
    ],
  ]);
};

export interface ControlInputs {
  readonly tools?: ManagedRoutesOptions["tools"];
  readonly access: Pick<
    ReturnType<typeof boundAccessClient>,
    "exchange" | "verifySession" | "listKeys" | "revokeKey"
  >;
  readonly router: Pick<Router, "catalog" | "setEnabled">;
  readonly proxy: AccountControl & StatusProxy;
  readonly disconnect: Disconnect;
  readonly slots: readonly ExpectedSlot[];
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
    tools: inputs.tools,
    serving: inputs.serving,
    admin: adminRoutes(deps, {
      keys: inputs.access,
      router: inputs.router,
      proxy: inputs.proxy,
      slots: inputs.slots,
      disconnect: inputs.disconnect,
      journal: journalReader(inputs.token, inputs.run),
      run: inputs.run,
    }),
    observe: observeAccess(inputs.loggers),
  });
};
