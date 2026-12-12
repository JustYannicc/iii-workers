// Where LinkedIn sees the person from. The machine's operator names an egress route in the
// worker's environment (`LINKEDIN_EGRESS_ROUTE`), never in a setting: where LinkedIn sees the
// member is the operator's choice, and no caller of configuration::set can move it. With one
// named, every run requires it (`require_egress`), and web-sessions refuses with RouteUnavailable,
// before anything is sent, unless the account is set to leave by exactly that route. With none
// named, every call fails with ExitNodeRequired and nothing is sent, unless the operator allows
// the engine's own address outright (`LINKEDIN_ALLOW_ENGINE_ADDRESS=1`).
import { Config, Context, Effect, Layer } from "effect";
import type { run } from "web-sessions/contracts";

import { ExitNodeRequired } from "./exit-node.ts";
import { linkedin } from "./site.ts";

/** Where LinkedIn traffic may leave, as the machine's operator set it. */
export interface Egress {
  /** The egress route's name; empty when none is named. */
  readonly route: string;
  /** Whether runs may leave from the engine's own address when no route is named. */
  readonly engineAddress: boolean;
}

/** The operator's choice; by default no route and no engine address, so nothing leaves. */
export const EgressRoute = Context.Reference<Egress>("linkedin/EgressRoute", {
  defaultValue: () => ({ engineAddress: false, route: "" }),
});

/** The choice in the worker's environment: `LINKEDIN_EGRESS_ROUTE`, `LINKEDIN_ALLOW_ENGINE_ADDRESS`. */
export const egressRouteFromEnvironment = Layer.effect(
  EgressRoute,
  Effect.gen(function* fromEnvironment() {
    const route = yield* Config.String("LINKEDIN_EGRESS_ROUTE").pipe(
      Config.withDefault("")
    );
    const allow = yield* Config.String("LINKEDIN_ALLOW_ENGINE_ADDRESS").pipe(
      Config.withDefault("")
    );
    return { engineAddress: allow.trim() === "1", route: route.trim() };
  }).pipe(Effect.orDie)
);

// A route's name as iii's tailscale worker takes it, as asvz checks it; anything else names none.
const ROUTE_NAME = /^[a-z0-9][a-z0-9-]{0,62}$/u;

/**
 * The route every run requires, or null when none is named and the operator allowed the engine's
 * own address. Otherwise, a name that is not a route's included, ExitNodeRequired.
 */
export const requiredRoute = Effect.gen(function* routeOf() {
  const { engineAddress, route } = yield* EgressRoute;
  if (ROUTE_NAME.test(route)) {
    return route;
  }
  if (route === "" && engineAddress) {
    return null;
  }
  return yield* new ExitNodeRequired({ variable: "LINKEDIN_EGRESS_ROUTE" });
});

/** A run as this worker asks for it: web-sessions' run without the site, built field by field. */
type Run = {
  -readonly [K in keyof Omit<typeof run.input.Type, "site">]: Omit<
    typeof run.input.Type,
    "site"
  >[K];
};

/** One run on LinkedIn, held to the machine's egress route, or refused when it names none. */
export const runOnLinkedIn = (input: Run) =>
  Effect.gen(function* routed() {
    const route = yield* requiredRoute;
    const held: Run = { ...input };
    if (route !== null) {
      held.require_egress = route;
    }
    return yield* linkedin.run(held);
  });
