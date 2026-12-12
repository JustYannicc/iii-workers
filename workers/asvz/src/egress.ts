// Where ASVZ traffic leaves: a named egress route of iii's `tailscale` worker, a userspace
// tailscaled whose exit node is fixed, so traffic through it leaves at that node or not at all.
// The route is named in the worker's environment, `ASVZ_EGRESS_ROUTE`: where ASVZ sees the member
// is the machine operator's choice, never a setting any caller of configuration::set could change.
// The worker asks the route for its proxy when each request's turn comes, and has it prove where
// traffic leaves whenever the last proof is stale.
import { Clock, Context, Effect, Layer, Schema } from "effect";
import { call } from "iii-effect";
import { defineFunction } from "iii-effect/contract";

import { ExitNodeDown, ExitNodeRequired } from "./failures.ts";
import { EgressRoute } from "./route.ts";

// The route's two functions, as the `tailscale` worker offers them. It is not a worker of this
// repository, so its contracts are written here; fields this worker does not read are left out.

const Route = Schema.Struct({
  route: Schema.String.annotate({
    description: "The route's name, such as home.",
  }),
});

const maybe = <S extends Schema.Top>(schema: S) =>
  Schema.optionalKey(Schema.NullOr(schema));

export const egressStatus = defineFunction({
  description:
    "Whether an egress route is up: its daemon runs, its exit node is the route's, and that node is online. Its proxy when it is.",
  id: "tailscale::egress::status",
  input: Route,
  output: Schema.Struct({
    proxy: maybe(Schema.String),
    reason: maybe(Schema.String),
    up: Schema.Boolean,
  }),
  readOnly: true,
});

export const egressVerify = defineFunction({
  description:
    "Fetches a check page through an egress route and says whether the traffic left at the route's exit node.",
  id: "tailscale::egress::verify",
  input: Route,
  output: Schema.Struct({
    ok: Schema.Boolean,
    reason: maybe(Schema.String),
  }),
  readOnly: true,
});

/** How long the route may take to answer before it counts as down. */
export const ROUTE_ASK_MS = 3000;

// A route's name as the tailscale worker takes it; anything else names no route.
const ROUTE_NAME = /^[a-z0-9][a-z0-9-]{0,62}$/u;

export const routeName = Effect.gen(function* naming() {
  const { name } = yield* EgressRoute;
  if (!ROUTE_NAME.test(name)) {
    return yield* new ExitNodeRequired({ variable: "ASVZ_EGRESS_ROUTE" });
  }
  return name;
});

/** Fails with ExitNodeRequired unless a route is named; for a check before queueing. */
export const routeNamed = Effect.asVoid(routeName);

/** How long a proof of where the route's traffic leaves is trusted before it is asked again. */
export const PROOF_MS = 60_000;

/** How long the route may take to prove where its traffic leaves before it counts as down. */
const PROOF_ASK_MS = 8000;

/** When each route last proved its traffic leaves at its exit node, in this worker. */
export class Proofs extends Context.Service<
  Proofs,
  { readonly at: Map<string, number>; readonly trustMs: number }
>()("asvz/Proofs") {}

/** The proofs; tests pass a shorter trust so they need not wait a minute. */
export const proofsLayer = (trustMs: number = PROOF_MS) =>
  Layer.sync(Proofs, () => ({ at: new Map(), trustMs }));

/** The route's proof that traffic leaves at its exit node, asked now and kept. */
const prove = (route: string) =>
  Effect.gen(function* proving() {
    const proofs = yield* Proofs;
    // The proof counts from when it was asked for, so it is never older than PROOF_MS.
    const asked = yield* Clock.currentTimeMillis;
    const verified = yield* call(
      egressVerify,
      { route },
      { timeout: PROOF_ASK_MS }
    ).pipe(
      Effect.mapError((failed) => {
        // A proof that could not be asked for is no proof: the last one goes too.
        proofs.at.delete(route);
        return new ExitNodeDown({
          reason: `the tailscale worker could not verify it: ${failed.message}`,
          route,
        });
      })
    );
    if (!verified.ok) {
      proofs.at.delete(route);
      return yield* new ExitNodeDown({
        reason:
          verified.reason ?? "traffic did not leave at the route's exit node",
        route,
      });
    }
    proofs.at.set(route, asked);
    return asked;
  });

/**
 * The route's proxy now, or why there is none: before every request the route must be up, and
 * must have proved within PROOF_MS that its traffic leaves at its exit node. Nothing is sent
 * without both.
 */
export const routeProxy = Effect.gen(function* resolving() {
  const route = yield* routeName;
  const proofs = yield* Proofs;
  const status = yield* call(
    egressStatus,
    { route },
    { timeout: ROUTE_ASK_MS }
  ).pipe(
    // A route that cannot say how it is proves itself again when it can.
    Effect.tapError(() => Effect.sync(() => proofs.at.delete(route))),
    Effect.mapError(
      (failed) =>
        new ExitNodeDown({
          reason: `the tailscale worker could not say: ${failed.message}`,
          route,
        })
    )
  );
  if (
    !status.up ||
    status.proxy === undefined ||
    status.proxy === null ||
    status.proxy === ""
  ) {
    // A route that went down proves itself again when it is back.
    proofs.at.delete(route);
    return yield* new ExitNodeDown({
      reason: status.reason ?? "the route is not up",
      route,
    });
  }
  const proved = proofs.at.get(route) ?? Number.NEGATIVE_INFINITY;
  if ((yield* Clock.currentTimeMillis) - proved > proofs.trustMs) {
    yield* prove(route);
  }
  return status.proxy;
});
