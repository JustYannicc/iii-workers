// Which Plex server the worker uses, and requests to it. plex.tv lists the servers the account
// reaches, its own and those shared with it; the server setting picks one by name or id (empty:
// the only one, or the one the account owns). Connect sends to it, at an address plex.tv gives,
// with that server's own token. A server shared with the account refuses what only its owner may
// do, and the refusal says so in those words.
import { ServiceRefused } from "connect/service";
import type { ServiceCall } from "connect/service";
import { Clock, Effect, Schema } from "effect";

import { plexTv } from "./service.ts";
import { settings } from "./settings.ts";

/** One server the account reaches, as the worker knows it. Its token stays in connect. */
export interface PlexServer {
  readonly id: string;
  readonly name: string;
  readonly owned: boolean;
}

const Resource = Schema.Struct({
  clientIdentifier: Schema.String,
  name: Schema.String,
  owned: Schema.Boolean,
  provides: Schema.String,
});
export const Resources = Schema.Array(Resource);

/** How long the list of servers is used before plex.tv is asked again. */
const KEPT_MS = 60_000;
const kept = new Map<
  string,
  { readonly at: number; readonly servers: readonly PlexServer[] }
>();

/** The servers the account reaches, as plex.tv lists them: devices that serve, not players. */
export const serversOf = (account: string | undefined) =>
  Effect.gen(function* servers() {
    const key = account ?? "";
    const now = yield* Clock.currentTimeMillis;
    const known = kept.get(key);
    if (known !== undefined && now - known.at < KEPT_MS) {
      return known.servers;
    }
    const listed = yield* plexTv
      .send({
        account,
        method: "GET",
        path: "/api/v2/resources",
        query: { includeHttps: 1 },
      })
      .pipe(plexTv.as(Resources));
    const found = listed
      .filter(({ provides }) => provides.split(",").includes("server"))
      .map(({ clientIdentifier, name, owned }) => ({
        id: clientIdentifier,
        name,
        owned,
      }));
    kept.set(key, { at: now, servers: found });
    return found;
  });

const names = (servers: readonly PlexServer[]) =>
  servers.map(({ name }) => `"${name}"`).join(", ");

/**
 * The server `wanted` names among `servers`, by id or by name, or for none the only server or
 * the only one owned; otherwise why there is no one server to use.
 */
export const choose = (
  servers: readonly PlexServer[],
  wanted: string
): PlexServer | { readonly none: string } => {
  const asked = wanted.trim().toLowerCase();
  if (asked !== "") {
    const named = servers.filter(
      ({ id, name }) =>
        id.toLowerCase() === asked || name.toLowerCase() === asked
    );
    const [one, other] = named;
    if (one !== undefined && other === undefined) {
      return one;
    }
    return {
      none:
        one === undefined
          ? `The Plex account reaches no server called "${wanted.trim()}". It reaches ${names(servers) || "none"}.`
          : `More than one server the Plex account reaches is called "${wanted.trim()}": name it by its id (plex::servers::list).`,
    };
  }
  const [only, second] = servers;
  if (only !== undefined && second === undefined) {
    return only;
  }
  const owned = servers.filter((server) => server.owned);
  const [mine, another] = owned;
  if (mine !== undefined && another === undefined) {
    return mine;
  }
  return {
    none:
      only === undefined
        ? "The Plex account reaches no server: one of its own, or one shared with it, has to be online at plex.tv."
        : `The Plex account reaches ${names(servers)}: say which one in the server setting.`,
  };
};

/** The server the worker uses for this account, or a refusal saying why there is none. */
export const serverFor = (account: string | undefined) =>
  Effect.gen(function* pick() {
    const { server: wanted } = yield* settings.get;
    const picked = choose(yield* serversOf(account), wanted);
    if ("none" in picked) {
      return yield* new ServiceRefused({
        reason: picked.none,
        service: plexTv.id,
        status: 404,
      });
    }
    return picked;
  });

/** A refusal from a server shared with the account, in the words a person can act on. */
const asShared = (at: PlexServer, failure: ServiceRefused) =>
  !at.owned && (failure.status === 401 || failure.status === 403)
    ? new ServiceRefused({
        reason: `"${at.name}" is shared with this Plex account, and Plex lets only the server's owner do this.`,
        service: failure.service,
        status: failure.status,
      })
    : failure;

/** The server's own id, which Plex's web app puts in every link to it. */
export const machineId = (account: string | undefined) =>
  serverFor(account).pipe(Effect.map(({ id }) => id));

/** Send to the chosen server, as connect's kit sends: plex.tv's, aimed at that server. */
export const toServer = (input: ServiceCall) =>
  serverFor(input.account).pipe(
    Effect.flatMap((at) =>
      plexTv
        .send({ ...input, target: at.id })
        .pipe(
          Effect.catchTag("ServiceRefused", (failure) =>
            Effect.fail(asShared(at, failure))
          )
        )
    )
  );

/** What the worker's functions read answers with, and the failures they declare: plex.tv's kit. */
export const server = {
  account: plexTv.account,
  as: plexTv.as,
  Failure: plexTv.Failure,
  find: plexTv.find,
  id: plexTv.id,
};
