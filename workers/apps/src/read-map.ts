// apps::map: what connect, web-sessions and iii's tailscale worker say, put together. Each is
// asked only where it is on the engine, and one that does not answer is named, never left out in
// silence.
import { listAccounts, listServices } from "connect/contracts";
import { Effect } from "effect";
import { call, EvlogLogger, failureName, implement } from "iii-effect";
import { egressRoutes } from "iii-effect-adapters/egress-contracts";
import type { CallFailed } from "iii-effect/contract";
import { listRoutes } from "web-sessions/contracts";

import { map } from "./contracts.ts";
import { mapOf } from "./map.ts";
import type { MapAccount, MapRoute, MapService, MapSite } from "./map.ts";
import { appTitle } from "./words.ts";

/** How long one worker may take: the page draws the rest without it. */
const PATIENCE = { timeout: "5 seconds" } as const;

/** A call's own failure, or one the worker answers with. */
type Failed = CallFailed | { readonly _tag: "NotAllowed" | "SiteUnavailable" };

const isAbsent = (failed: Failed) =>
  failed._tag === "CallFailed" && failed.code === "function_not_found";

/** Read; or no answer, where a worker that is not there, or an older one, differs from a silent one. */
type Part<A> =
  | { readonly is: "read"; readonly value: A }
  | { readonly is: "absent" | "silent" };

const readPart = <A, R>(
  what: string,
  read: Effect.Effect<A, Failed, R>
): Effect.Effect<Part<A>, never, R> =>
  read.pipe(
    Effect.map((value) => ({ is: "read", value }) as const),
    Effect.catchIf(isAbsent, () => Effect.succeed({ is: "absent" } as const)),
    Effect.tapError((failed) =>
      Effect.logWarning(`${what} are not on the map: ${failureName(failed)}`)
    ),
    Effect.orElseSucceed(() => ({ is: "silent" }) as const)
  );

const readAccounts = Effect.gen(function* accountsOfConnect() {
  const [{ accounts }, { services }] = yield* Effect.all(
    [call(listAccounts, {}, PATIENCE), call(listServices, {}, PATIENCE)],
    { concurrency: "unbounded" }
  );
  return {
    accounts: accounts.map(
      ({
        account,
        display_name,
        service,
        services: on,
        status,
        title,
      }): MapAccount => ({
        account,
        hasOwnSteps: on === undefined,
        needsPerson: status === "needs_sign_in",
        service,
        services: on ?? [service],
        title: title ?? display_name ?? `${appTitle(service)} ${account}`,
      })
    ),
    services: new Map(
      services.map(({ id, owner, takes }): [string, MapService] => [
        id,
        { isSite: takes === "web", owner },
      ])
    ),
  };
});

/**
 * Why a route is down, in tailscale's words, but for what it says of its key: that may name where the
 * key is kept, in more ways than one, and is no business of a map.
 */
const reasonOf = (said: string) =>
  /secret_unavailable|invalid_reference|(?:env|secret):\/\//iu.test(said)
    ? "the key it signs in with could not be read"
    : said;

const readRoutes = call(egressRoutes, {}, PATIENCE).pipe(
  Effect.map(({ routes }) =>
    routes.map(({ exit_nodes, on_down, route, state }): MapRoute => ({
      exitNodes: exit_nodes,
      movesOn: on_down === "fail-over",
      name: route,
      state:
        state === undefined || state === null
          ? undefined
          : {
              exitNode: state.exit_node.name,
              reason:
                state.reason === undefined || state.reason === null
                  ? undefined
                  : reasonOf(state.reason),
              up: state.up,
            },
    }))
  )
);

const readSites = call(listRoutes, {}, PATIENCE).pipe(
  Effect.map(({ sites }): readonly MapSite[] => sites)
);

const valueOf = <A>(part: Part<A>) =>
  part.is === "read" ? part.value : undefined;

/** Whether a part is missing: a worker that is not there only is where something needs it. */
const lacks = (part: Part<unknown>, isNeeded: boolean) =>
  part.is === "silent" || (part.is === "absent" && isNeeded);

export const mapLive = implement(map, () =>
  Effect.gen(function* drawMap() {
    const log = yield* EvlogLogger;
    const [connected, routes, sites] = yield* Effect.all(
      [
        readPart("the accounts", readAccounts),
        readPart("the routes", readRoutes),
        readPart("the sites", readSites),
      ],
      { concurrency: "unbounded" }
    );
    const drawn = mapOf({
      accounts: valueOf(connected)?.accounts,
      // Where tailscale is not there, a route that is set has no state anybody could tell.
      routes: valueOf(routes),
      services: valueOf(connected)?.services ?? new Map(),
      sites: valueOf(sites),
    });
    const unread = [
      ...(lacks(connected, false) ? (["accounts"] as const) : []),
      ...(lacks(routes, drawn.routes.length > 0) ? (["routes"] as const) : []),
      ...(lacks(sites, drawn.unknown.length > 0) ? (["sites"] as const) : []),
    ];
    log.set({
      map: { direct: drawn.direct.length, routes: drawn.routes.length, unread },
    });
    return { ...drawn, unread };
  })
);
