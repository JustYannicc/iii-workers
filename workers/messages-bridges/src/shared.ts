// What the handlers share: the wide event, the portal a room is, and refusals in the model's words.
import type { Schema } from "effect";
import { Effect } from "effect";
import { EvlogLogger } from "iii-effect";
import { BackendUnavailable, notSupported, Refused } from "messages/backend";
import type { ROUTE_LEAD } from "messages/backend";

import type { BridgeLogin } from "./bridges.ts";
import { BACKEND } from "./http.ts";
import { Machine } from "./machine.ts";
import { sync } from "./matrix.ts";
import type { Joined } from "./matrix.ts";
import {
  accountId,
  accountOfPortal,
  accountParts,
  botOf,
  everyLogin,
  isCutOff,
  networkName,
  portalInfo,
  selfOf,
} from "./portals.ts";
import type { PortalInfo } from "./portals.ts";
import { keptLogins, keptSince } from "./sign-in-state.ts";
import { matchesOwner } from "./unbound.ts";

/** Counts, networks and flags only: message text, names and numbers never go on a wide event. */
type Noted = Readonly<
  Record<string, string | number | boolean | readonly string[] | undefined>
>;

/** A contract's input, as its handler takes it. */
export type In<S extends { readonly input: { readonly Type: unknown } }> =
  S["input"]["Type"];

export const note = (fields: Noted) =>
  Effect.gen(function* noting() {
    const log = yield* EvlogLogger;
    log.set({ bridges: fields });
  });

/** Refuses an operation: the route that does it, or why the network cannot. */
export const refuse = (
  operation: string,
  route: keyof typeof ROUTE_LEAD,
  why: string,
  network?: string
) =>
  Effect.fail(
    notSupported({ backend: BACKEND, network, operation, route, why })
  );

/** What a snapshot sync reads of each room: its name, members, bridge info, and newest message. */
export const snapshotFilter = (rooms?: readonly string[]): Schema.Json => {
  const only = rooms === undefined ? {} : { rooms: [...rooms] };
  const room = {
    ...only,
    account_data: { types: [] },
    ephemeral: { types: [] },
    state: {
      lazy_load_members: true,
      types: [
        "m.room.name",
        "m.room.member",
        "m.bridge",
        "uk.half-shot.bridge",
      ],
    },
    // The newest message, and room for what may come after it: a homeserver may cut to the newest
    // events of any type first, and in a room just joined the newest is the join itself.
    timeline: { limit: 20, types: ["m.room.message", "m.sticker"] },
  };
  return { account_data: { types: [] }, presence: { types: [] }, room };
};

/** Every joined room as the homeserver has it now, or only those named. */
export const snapshot = (rooms?: readonly string[]) =>
  sync({
    filter: snapshotFilter(rooms),
    fullState: true,
    seconds: 0,
    since: undefined,
  }).pipe(Effect.map((answer) => answer.rooms?.join ?? {}));

/** Every joined room, with the homeserver's token of that moment. */
export const snapshotNow = sync({
  filter: snapshotFilter(),
  fullState: true,
  seconds: 0,
  since: undefined,
}).pipe(
  Effect.map(({ next_batch, rooms }) => ({
    rooms: rooms?.join ?? {},
    token: next_batch,
  }))
);

/** The joined rooms something came to after a token of the homeserver's. */
export const changedSince = (token: string) =>
  sync({ filter: snapshotFilter(), seconds: 0, since: token }).pipe(
    Effect.map(({ rooms }) => new Set(Object.keys(rooms?.join ?? {})))
  );

const keptHere = keptLogins.pipe(
  Effect.mapError(
    () =>
      new BackendUnavailable({
        backend: BACKEND,
        reason: "iii's state did not say which accounts are kept here",
      })
  )
);

/**
 * The bridges' logins that an account here keeps, by bridge: all the hub is ever offered. A login
 * no account keeps (made some other way, or whose record was lost) is found, listed only by
 * messages-bridges::account::check, and nothing of it reaches the hub. When iii's state cannot say
 * which are kept, none is offered. `all` is every login each bridge answered, for status reads.
 * `silent` are the networks an account here is on whose bridge did not answer: a bridge nobody
 * signed in to, or one left out on this machine, has nothing that could be missing. `unconnected`
 * are the kept logins whose bridge answered that they get nothing now, `<network>/<login>`: only
 * those kept before the bridges were asked, since one signed in meanwhile is not in their answer.
 */
export const everyKeptLogin = Effect.gen(function* keptOnly() {
  const before = yield* keptHere;
  const every = yield* everyLogin;
  const kept = yield* keptHere;
  const unconnected = new Set(
    every.answered.flatMap(({ bridge: { network }, logins }) =>
      [...kept]
        .filter((key) => before.has(key) && key.startsWith(`${network}/`))
        .filter((key) =>
          isCutOff(
            network,
            logins.find(({ id }) => key === `${network}/${id}`)
          )
        )
    )
  );
  return {
    kept,
    unconnected,
    all: every.answered,
    answered: every.answered.map(({ bridge, logins }) => ({
      bridge,
      logins: logins.filter((login) =>
        kept.has(`${bridge.network}/${login.id}`)
      ),
    })),
    silent: new Set(
      every.unanswered.filter((network) =>
        [...kept].some((key) => key.startsWith(`${network}/`))
      )
    ),
    unanswered: every.unanswered,
  };
});

/** The silent networks as the hub hands them on, by the names accounts have; none when all answered. */
export const silentNetworks = (silent: ReadonlySet<string>) =>
  silent.size === 0
    ? {}
    : { silent_networks: [...silent].map(networkName).toSorted() };

/**
 * The networks on which a kept login, or the one `account` names, gets nothing new just now, as the
 * hub hands them on: their chats are as they were when it was last connected.
 */
export const unconnectedNetworks = (
  unconnected: ReadonlySet<string>,
  account?: string
) => {
  const networks = new Set(
    [...unconnected].flatMap((key) => {
      const cut = key.indexOf("/");
      const network = key.slice(0, cut);
      return account === undefined ||
        account === accountId(network, key.slice(cut + 1))
        ? [networkName(network)]
        : [];
    })
  );
  return networks.size === 0
    ? {}
    : { unconnected_networks: [...networks].toSorted() };
};

/** Of an account or chat that is there, while its bridge does not answer. */
const notAnswering = (network: string) =>
  new BackendUnavailable({
    backend: BACKEND,
    reason: `${networkName(network)} did not answer just now`,
  });

/** Of an account kept here that its bridge no longer has, and of its chats: no waiting helps. */
const signedOut = (network: string) =>
  new Refused({
    backend: BACKEND,
    reason: `${networkName(network)} is signed out here: it needs a new sign-in`,
  });

/**
 * The kept logins of each network, by network, from iii's state alone: no bridge is asked. What
 * the look needs to tell a kept login's portal from a found one's, so a bridge that is slow or
 * away for a pass never costs its network's messages. `since` gives, by account id, when each was
 * kept (none for a record from before that was kept).
 */
export const keptLoginsByNetwork = keptSince.pipe(
  Effect.map((kept) => {
    const byNetwork = new Map<string, BridgeLogin[]>();
    const since = new Map<string, number | undefined>();
    for (const [each, at] of kept) {
      const cut = each.indexOf("/");
      const network = each.slice(0, cut);
      const login = each.slice(cut + 1);
      byNetwork.set(network, [
        ...(byNetwork.get(network) ?? []),
        { id: login },
      ]);
      since.set(accountId(network, login), at);
    }
    return { byNetwork, since, keys: new Set(kept.keys()) };
  })
);

/**
 * What a portal is judged by: the kept logins listed at the bridge (`kept`) and the only
 * login eligible for an unbound room, if any (`atBridge`). A network
 * whose bridge did not answer is in neither.
 */
export interface Logins {
  readonly kept: ReadonlyMap<string, readonly BridgeLogin[]>;
  readonly atBridge: ReadonlyMap<string, readonly BridgeLogin[]>;
}

/** The same, as a read asks the bridges now: with every kept login, and the networks that are silent. */
export interface LoginsNow extends Logins {
  /** Every kept login as iii's state has it, `<network>/<login>`, whether its bridge answered or not. */
  readonly here: ReadonlySet<string>;
  readonly silent: ReadonlySet<string>;
  /** The kept logins that get nothing now, `<network>/<login>`, those gone from their bridge too. */
  readonly unconnected: ReadonlySet<string>;
}

/** Only the sole kept login may use an unbound room, even if the bridge stopped listing the others. */
export const eligibleOwner = (
  network: string,
  login: string,
  kept: ReadonlySet<string>
) =>
  Effect.gen(function* eligible() {
    const wanted = `${network}/${login}`;
    if (
      !kept.has(wanted) ||
      [...kept].some((key) => key.startsWith(`${network}/`) && key !== wanted)
    ) {
      return false;
    }
    return yield* matchesOwner(network, login);
  });

/** Reads and the look also require exactly one login at the bridge. */
export const fallbackLogins = (
  network: string,
  logins: readonly BridgeLogin[],
  kept: ReadonlySet<string>
) =>
  Effect.gen(function* eligible() {
    const [only] = logins;
    if (only === undefined || logins.length !== 1) {
      return [];
    }
    return (yield* eligibleOwner(network, only.id, kept)) ? logins : [];
  });

const ownerUnchecked = () =>
  new BackendUnavailable({
    backend: BACKEND,
    reason: "The account for these chats could not be checked.",
  });

export const loginsByNetwork = Effect.gen(function* reading() {
  const { all, answered, kept, silent, unconnected } = yield* everyKeptLogin;
  const atBridge = new Map<string, readonly BridgeLogin[]>();
  for (const { bridge, logins } of all) {
    const eligible = yield* fallbackLogins(bridge.network, logins, kept).pipe(
      Effect.mapError(ownerUnchecked)
    );
    atBridge.set(bridge.network, eligible);
  }
  return {
    atBridge,
    kept: new Map(
      answered.map(({ bridge, logins }) => [bridge.network, logins])
    ),
    here: kept,
    silent,
    unconnected,
  } satisfies LoginsNow;
});

export interface Portal {
  readonly id: string;
  readonly info: PortalInfo;
  readonly account: string;
  readonly joined: Joined;
  readonly self: (sender: string) => boolean;
  readonly bot: (id: string) => boolean;
}

/**
 * Whether an account id is a login an account here keeps: a portal of a found login is none of
 * the hub's.
 */
export const isKept = (
  kept: ReadonlyMap<string, readonly BridgeLogin[]>,
  account: string
) => {
  const parts = accountParts(account);
  return (
    parts !== undefined &&
    kept.get(parts.network)?.some((login) => login.id === parts.login) === true
  );
};

/** A joined room as a portal, or none when no bridge says it is one. */
export const portalOf = (
  id: string,
  joined: Joined,
  logins: Logins,
  user: string
): Portal | undefined => {
  const info = portalInfo(joined.state?.events ?? []);
  if (info === undefined) {
    return undefined;
  }
  const account = accountOfPortal(info, logins.atBridge);
  if (account === undefined || !isKept(logins.kept, account)) {
    return undefined;
  }
  return {
    account,
    bot: botOf(info.network),
    id,
    info,
    joined,
    self: selfOf(user, account),
  };
};

/**
 * Why nothing can be said of a room that is a kept login's: its bridge, which alone could say, does
 * not answer, or no longer has the login. None for any other room.
 */
const awayAt = (joined: Joined, { here, silent, unconnected }: LoginsNow) =>
  Effect.gen(function* finding() {
    const info = portalInfo(joined.state?.events ?? []);
    if (info === undefined) {
      return;
    }
    const there = `${info.network}/`;
    if (!silent.has(info.network)) {
      return info.receiver !== undefined &&
        unconnected.has(`${there}${info.receiver}`)
        ? signedOut(info.network)
        : undefined;
    }
    if (info.receiver !== undefined) {
      return here.has(`${there}${info.receiver}`)
        ? notAnswering(info.network)
        : undefined;
    }
    // A room that names no receiver can only be the sole kept login's, as when its bridge answers.
    const sole = [...here].find((key) => key.startsWith(there));
    const canBe =
      sole !== undefined &&
      (yield* eligibleOwner(info.network, sole.slice(there.length), here).pipe(
        Effect.mapError(ownerUnchecked)
      ));
    return canBe ? notAnswering(info.network) : undefined;
  });

/**
 * One room as a portal, judged against `logins`; a room the account
 * is not in, no bridge's, or a portal of a login no account keeps, is `Refused`. One whose bridge
 * does not answer is `BackendUnavailable`: it is there, and nothing can be said of it now. One whose
 * login its bridge no longer has is `Refused` with that reason.
 */
export const onePortalWith = (id: string, logins: LoginsNow) =>
  Effect.gen(function* finding() {
    const { user } = yield* Machine;
    const rooms = yield* snapshot([id]);
    const joined = rooms[id];
    const portal =
      joined === undefined ? undefined : portalOf(id, joined, logins, user);
    if (portal !== undefined) {
      return portal;
    }
    const away =
      joined === undefined ? undefined : yield* awayAt(joined, logins);
    return yield* (
      away ??
      new Refused({
        backend: BACKEND,
        reason: "no chat of a bridge here has that id",
        status: 404,
      })
    );
  });

/** One room as a portal; a room the account is not in, no bridge's, or a found login's, is `Refused`. */
export const onePortal = (id: string) =>
  loginsByNetwork.pipe(Effect.flatMap((logins) => onePortalWith(id, logins)));

/**
 * An account id the hub named, as its network and login, when an account here keeps it; else
 * `Refused` as an account this backend never gave out, as a found login's is. One that is kept and
 * whose bridge does not answer is `BackendUnavailable`; one its bridge no longer has is `Refused`
 * as signed out.
 */
export const keptAccountIn = (
  account: string,
  { here, kept, silent, unconnected }: LoginsNow
) =>
  Effect.gen(function* keptOnly() {
    const parts = accountParts(account);
    if (
      parts !== undefined &&
      here.has(`${parts.network}/${parts.login}`) &&
      !isKept(kept, account)
    ) {
      // In neither: signed in after its bridge was asked.
      return yield* !silent.has(parts.network) &&
      unconnected.has(`${parts.network}/${parts.login}`)
        ? signedOut(parts.network)
        : notAnswering(parts.network);
    }
    if (parts === undefined || !isKept(kept, account)) {
      return yield* new Refused({
        backend: BACKEND,
        reason: "that is not an account this backend gave out",
        status: 404,
      });
    }
    return parts;
  });

/** The same, for a read that needs nothing else of the bridges. */
export const keptAccount = (account: string) =>
  loginsByNetwork.pipe(
    Effect.flatMap((logins) => keptAccountIn(account, logins))
  );
