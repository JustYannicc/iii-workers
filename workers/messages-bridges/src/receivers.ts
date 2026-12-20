// Which portal rooms name no receiver. A bridge with split portals names the login holding each
// room in the room's bridge info (`m.bridge`, `channel["fi.mau.receiver"]`; mautrix-go v0.33.0
// event/state.go L253, written by bridgev2/portal.go L4638-4650 from the portal's Receiver, left
// out when it is empty). Into a room that names none, bridgev2 sends from the first logged-in login
// of the user it finds in that room (bridgev2/portal.go L672-702), so while a network has more than
// one login at its bridge, such a room is no account's, and a second sign-in would let a message
// go out from the wrong number. The worker learns it from the homeserver, as the bridge writes it:
// one sync of every joined room's bridge info, nothing else.
import { Duration, Effect } from "effect";

import { loginsOf } from "./bridges.ts";
import type { Bridge } from "./environment.ts";
import { Machine } from "./machine.ts";
import { sync } from "./matrix.ts";
import { BRIDGE_INFO, portalInfo } from "./portals.ts";
import { settings } from "./settings.ts";

/** A sync that reads each joined room's bridge info and nothing else. */
const infoOnly = {
  account_data: { types: [] },
  presence: { types: [] },
  room: {
    account_data: { types: [] },
    ephemeral: { types: [] },
    state: { types: [...BRIDGE_INFO] },
    timeline: { limit: 0, types: [] },
  },
};

/** How many portal rooms of each network name no receiver, by network. */
export const withoutReceiver = sync({
  filter: infoOnly,
  fullState: true,
  seconds: 0,
  since: undefined,
}).pipe(
  Effect.map((answer) => {
    const counted = new Map<string, number>();
    for (const joined of Object.values(answer.rooms?.join ?? {})) {
      const info = portalInfo(joined.state?.events ?? []);
      if (info !== undefined && info.receiver === undefined) {
        counted.set(info.network, (counted.get(info.network) ?? 0) + 1);
      }
    }
    return counted;
  })
);

/**
 * Whether another login at the bridge would share rooms with one signed in now: the bridge lists
 * a login other than those `mine` names (the name's own, the one being kept), and a portal of the
 * network names no receiver.
 */
export const wouldShareRooms = (bridge: Bridge, mine: readonly string[]) =>
  Effect.gen(function* sharing() {
    const others = (yield* loginsOf(bridge)).filter(
      (each) => !mine.includes(each.id)
    );
    if (others.length === 0) {
      return false;
    }
    const counted = yield* withoutReceiver;
    return (counted.get(bridge.network) ?? 0) > 0;
  });

/**
 * For the account check: each network whose bridge lists more than one login while some of its
 * portals name no receiver, with how many of each; `unchecked` names a network whose bridge, or the
 * homeserver, did not answer within `foundSeconds`. Counts only: no room or login is named.
 */
export const sharedRooms = Effect.gen(function* checking() {
  const { bridges } = yield* Machine;
  const { foundSeconds } = yield* settings.get;
  const within = Duration.seconds(foundSeconds);
  const counted = yield* withoutReceiver.pipe(
    Effect.timeout(within),
    Effect.option
  );
  const networks: {
    readonly network: string;
    readonly logins: number;
    readonly rooms: number;
  }[] = [];
  const unchecked: string[] = [];
  for (const bridge of bridges) {
    const logins = yield* loginsOf(bridge).pipe(
      Effect.timeout(within),
      Effect.option
    );
    if (logins._tag === "None" || counted._tag === "None") {
      unchecked.push(bridge.network);
    } else {
      const rooms = counted.value.get(bridge.network) ?? 0;
      if (logins.value.length > 1 && rooms > 0) {
        networks.push({
          logins: logins.value.length,
          network: bridge.network,
          rooms,
        });
      }
    }
  }
  return { networks, unchecked };
});
