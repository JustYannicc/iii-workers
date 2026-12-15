// What the handlers share: the wide event, the portal a room is, and refusals in the model's words.
import type { Schema } from "effect";
import { Effect } from "effect";
import { EvlogLogger } from "iii-effect";
import { notSupported, Refused } from "messages/backend";
import type { ROUTE_LEAD } from "messages/backend";

import type { BridgeLogin } from "./bridges.ts";
import { BACKEND } from "./http.ts";
import { Machine } from "./machine.ts";
import { sync } from "./matrix.ts";
import type { Joined } from "./matrix.ts";
import { accountOfPortal, everyLogin, portalInfo, selfOf } from "./portals.ts";
import type { PortalInfo } from "./portals.ts";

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
    timeline: { limit: 1, types: ["m.room.message", "m.sticker"] },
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

/** What reads need of the bridges' logins: the logins of each network, by network. */
export const loginsByNetwork = everyLogin.pipe(
  Effect.map(
    ({ answered }) =>
      new Map(answered.map(({ bridge, logins }) => [bridge.network, logins]))
  )
);

export interface Portal {
  readonly id: string;
  readonly info: PortalInfo;
  readonly account: string;
  readonly joined: Joined;
  readonly self: (sender: string) => boolean;
  readonly bot: (id: string) => boolean;
}

/** The bridge bot of a network, which every portal of it holds. */
export const botOf = (network: string) => (id: string) =>
  id.startsWith(`@${network}bot:`);

/** A joined room as a portal, or none when no bridge says it is one. */
export const portalOf = (
  id: string,
  joined: Joined,
  logins: ReadonlyMap<string, readonly BridgeLogin[]>,
  user: string
): Portal | undefined => {
  const info = portalInfo(joined.state?.events ?? []);
  if (info === undefined) {
    return undefined;
  }
  const account = accountOfPortal(info, logins);
  return {
    account,
    bot: botOf(info.network),
    id,
    info,
    joined,
    self: selfOf(user, account),
  };
};

/** One room as a portal; a room the account is not in, or no bridge's, is `Refused`. */
export const onePortal = (id: string) =>
  Effect.gen(function* finding() {
    const { user } = yield* Machine;
    const rooms = yield* snapshot([id]);
    const joined = rooms[id];
    const portal =
      joined === undefined
        ? undefined
        : portalOf(id, joined, yield* loginsByNetwork, user);
    return (
      portal ??
      (yield* new Refused({
        backend: BACKEND,
        reason: "no chat of a bridge here has that id",
        status: 404,
      }))
    );
  });
