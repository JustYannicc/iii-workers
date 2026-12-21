// Rows 11 and 12: an administrator reads and changes which models the pool
// offers. router.catalog checks expiry but not admin, so the session gate in
// managed-admin.ts is the only gate for row 12. router.setEnabled checks the
// administrator again before and after reading inventory and records an
// effective change in gateway_policy_audit; every other answer of row 11,
// and every answer of row 12, gets a pool_admin_audit row.
import {
  isAccessDenied,
  isAccessForbidden,
  isAccessRateLimited,
} from "access/client";
import type { Principal as AccessPrincipal } from "access/client";
import { Effect, Exit } from "effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type { SqlClient } from "effect/sql";

import type { Router } from "../routing/router.ts";
import { anyProvider, refusal, RoutingError } from "../routing/types.ts";
import type { Principal } from "../routing/types.ts";
import type { AdminAccess, AdminStep, StepResult } from "./managed-admin.ts";
import { unavailable, unknown } from "./managed-framing.ts";
import type { Answer } from "./managed-framing.ts";

// Runs a task under the pool runtime; it rejects when the task fails or
// cannot run.
export type RunTask = <A>(
  task: Effect.Effect<A, never, SqlClient.SqlClient>,
  signal: AbortSignal
) => Promise<A>;

export interface PolicyDeps {
  readonly access: AdminAccess;
  readonly router: Pick<Router, "catalog" | "setEnabled">;
  readonly run: RunTask;
  readonly now: () => number;
  readonly maxReplyBytes: number;
}

const strict = { onExcessProperty: "error" } as const;
// The exact catalog spelling; length in UTF-16 code units.
const name = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(256),
  Schema.makeFilter((value) => !/[\s\p{Cc}]/u.test(value))
);
const ChangeInput = Schema.Struct({
  provider: name.check(Schema.makeFilter((value) => value !== anyProvider)),
  model: name,
  enabled: Schema.Boolean,
  revision: Schema.Int.check(
    Schema.isBetween({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER })
  ),
});

const routing = (principal: AccessPrincipal): Principal => ({
  caller: principal.caller,
  credential: principal.credential,
  team: principal.team,
  maxConcurrent: principal.maxConcurrent,
  admin: principal.admin,
  expiresAt: principal.expiresAt,
  entitlements: principal.entitlements,
});

// Every routing refusal, by reason, as the fixed answer the row gives.
const answers: Record<RoutingError["reason"], Answer> = {
  denied: { status: 401, code: "access_denied" },
  forbidden: { status: 403, code: "access_denied" },
  rate_limited: { status: 429, code: "rate_limited", retryAfter: 1 },
  conflict: { status: 409, code: "conflict" },
  model_unavailable: { status: 400, code: "model_unavailable" },
  capacity: unavailable,
  queue_full: unavailable,
  unavailable,
};
const answerOf = (error: RoutingError): Answer => answers[error.reason];

const refused = (answer: Answer): StepResult => ({ answer, journal: true });

// The same administrator, checked afresh: setEnabled runs it before and
// after reading inventory.
const sameAdmin = (
  deps: Pick<PolicyDeps, "access" | "now">,
  session: string,
  first: AccessPrincipal,
  signal: AbortSignal
) =>
  Effect.tryPromise({
    try: async (active) =>
      await deps.access.verifySession(
        session,
        AbortSignal.any([signal, active])
      ),
    catch: (error) => {
      if (isAccessDenied(error)) {
        return refusal("denied");
      }
      if (isAccessForbidden(error)) {
        return refusal("forbidden");
      }
      return refusal(
        isAccessRateLimited(error) ? "rate_limited" : "unavailable"
      );
    },
  }).pipe(
    Effect.flatMap((current) =>
      current.admin &&
      current.expiresAt > deps.now() &&
      current.caller === first.caller &&
      current.team === first.team &&
      current.credential === first.credential
        ? Effect.succeed(routing(current))
        : Effect.fail(refusal("forbidden"))
    )
  );

export const setEnabledStep = (
  deps: PolicyDeps
): AdminStep<typeof ChangeInput.Type> => ({
  action: "models.set-enabled",
  decode: (value) =>
    Option.getOrUndefined(
      Schema.decodeUnknownOption(ChangeInput)(value, strict)
    ),
  run: async (principal, session, change, signal, remainingMs) => {
    let pending = false;
    let committed: number | undefined;
    const success = (revision: number): StepResult => ({
      data: Buffer.from(JSON.stringify({ revision })),
      // An effective change is already in gateway_policy_audit.
      journal: revision === change.revision,
    });
    const interrupted = () =>
      committed === undefined
        ? refused(pending ? unknown : unavailable)
        : success(committed);
    let exit: Exit.Exit<number, unknown>;
    try {
      exit = await deps.run(
        Effect.exit(
          deps.router.setEnabled(
            sameAdmin(deps, session, principal, signal),
            change,
            {
              // Leave 2 s of the operation for the transaction or refusal and reply.
              remainingMs: () => Math.max(0, remainingMs() - 2000),
              pending: (revision) => {
                pending =
                  revision !== undefined && revision !== change.revision;
              },
              committed: (revision) => {
                committed = revision;
              },
            }
          )
        ),
        signal
      );
    } catch {
      return interrupted();
    }
    if (Exit.isSuccess(exit)) {
      return success(exit.value);
    }
    const failure = Option.getOrUndefined(Exit.findErrorOption(exit));
    return failure instanceof RoutingError && failure.reason !== "unavailable"
      ? refused(answerOf(failure))
      : interrupted();
  },
});

export const policyStep = (deps: PolicyDeps): AdminStep<true> => ({
  action: "models.read",
  // Exactly {}: an empty struct schema would let extra keys through.
  decode: (value) => (Object.keys(value).length === 0 ? true : undefined),
  run: async (principal, _session, _input, signal) => {
    let exit: Exit.Exit<
      Effect.Success<ReturnType<PolicyDeps["router"]["catalog"]>>,
      unknown
    >;
    try {
      exit = await deps.run(
        Effect.exit(deps.router.catalog(routing(principal))),
        signal
      );
    } catch {
      return refused(unavailable);
    }
    if (Exit.isFailure(exit)) {
      const failure = Option.getOrUndefined(Exit.findErrorOption(exit));
      return refused(
        failure instanceof RoutingError ? answerOf(failure) : unavailable
      );
    }
    const { revision, models, validUntil } = exit.value;
    if (!(validUntil > deps.now())) {
      return refused(unavailable);
    }
    const data = Buffer.from(
      JSON.stringify({
        revision,
        models: models.map(({ provider, model, enabled }) => ({
          provider,
          model,
          enabled,
        })),
      })
    );
    // A read over the row's cap is withheld; it changed nothing.
    return data.byteLength > deps.maxReplyBytes
      ? refused(unavailable)
      : { data, journal: true };
  },
});
