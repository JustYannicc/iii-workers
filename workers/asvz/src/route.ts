// The egress route every request to ASVZ leaves through, named in the worker's environment
// (`ASVZ_EGRESS_ROUTE`). Where ASVZ sees the member is the machine operator's choice: no setting,
// and no caller of configuration::set, can move it.
import { Config, Context, Effect, Layer } from "effect";

/** The egress route's name, as the machine's operator set it; empty when none is. */
export class EgressRoute extends Context.Service<
  EgressRoute,
  { readonly name: string }
>()("asvz/EgressRoute") {}

/** The route named in the worker's environment, `ASVZ_EGRESS_ROUTE`. */
export const egressRouteFromEnvironment = Layer.effect(
  EgressRoute,
  Config.String("ASVZ_EGRESS_ROUTE").pipe(
    Config.withDefault(""),
    Effect.map((name) => ({ name: name.trim() })),
    Effect.orDie
  )
);

/** A route by name, for tests. */
export const egressRouteNamed = (name: string) =>
  Layer.succeed(EgressRoute, { name });
