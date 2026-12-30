// The sweep, when the worker starts and every `sweepMinutes`. It logs nothing out. It finds the
// logins at the bridges that no account keeps and no sign-in in this worker's memory holds: logins
// made some other way, a kept name's login whose record was lost from iii's state, one a sign-in's
// logout could not end, or one left by a worker that stopped mid-sign-in. Each is reported, with
// its network and identity, in `messages-bridges::account::check` (`found`), and by count in the
// sweep's log; removing one is for the person. Nothing that cannot be read is guessed at: a failure
// is said once per change, by its kind alone, never in the bridge's own words.
import { Duration, Effect, Option } from "effect";
import { saidOnce } from "iii-effect";

import { loginsOf } from "./bridges.ts";
import type { Bridge } from "./environment.ts";
import { Machine } from "./machine.ts";
import { networkOf } from "./networks/index.ts";
import { settings } from "./settings.ts";
import { keptLogins } from "./sign-in-state.ts";
import { allUnconfirmed } from "./sign-in-unconfirmed.ts";

/** What the sign-ins in this worker's memory hold, which is not found. */
export interface InMemory {
  /** Whether a sign-in in memory holds that login of that bridge, or is keeping it. */
  readonly holds: (bridge: Bridge, login: string) => boolean;
}

/** A login at a bridge that no name keeps and nothing in memory holds. */
export interface Found {
  readonly network: string;
  readonly login: string;
  /** Who it is, as the bridge names the login: its remote name, else its id. */
  readonly identity: string;
}

/**
 * The logins found at the bridges that no name keeps and nothing in memory holds, and the networks
 * whose bridge (or iii's state, for all of them) could not be read, so they were not looked at.
 */
export const foundLogins = (held: InMemory) =>
  Effect.gen(function* finding() {
    const { bridges } = yield* Machine;
    const { foundSeconds } = yield* settings.get;
    // One that waits for the person's yes has a row of its own, so it is not found either.
    const kept = yield* Effect.all([keptLogins, allUnconfirmed]).pipe(
      Effect.map(
        ([logins, waiting]) =>
          new Set([
            ...logins,
            ...waiting.map((each) => `${each.network}/${each.login}`),
          ])
      ),
      saidOnce("messages-bridges found", { say: "kind" })
    );
    if (Option.isNone(kept)) {
      const none: Found[] = [];
      return {
        count: 0,
        logins: none,
        unchecked: bridges.map((each) => each.network),
      };
    }
    const logins: Found[] = [];
    const unchecked: string[] = [];
    for (const bridge of bridges) {
      // A bridge that does not answer within foundSeconds is not looked at, and named so.
      const listed = yield* loginsOf(bridge).pipe(
        Effect.timeout(Duration.seconds(foundSeconds)),
        saidOnce(`messages-bridges ${bridge.network} found`, { say: "kind" })
      );
      if (Option.isNone(listed)) {
        unchecked.push(bridge.network);
      } else {
        for (const each of listed.value) {
          const ours =
            kept.value.has(`${bridge.network}/${each.id}`) ||
            held.holds(bridge, each.id);
          if (!ours) {
            logins.push({
              identity: networkOf(bridge.network).nameOf(each) ?? each.id,
              login: each.id,
              network: bridge.network,
            });
          }
        }
      }
    }
    return { count: logins.length, logins, unchecked };
  });

/** One sweep: how many logins were found, by count alone. */
export const sweepOnce = (held: InMemory) =>
  Effect.gen(function* sweeping() {
    const found = yield* foundLogins(held);
    if (found.count > 0) {
      yield* Effect.logWarning(
        `${found.count} logins at the bridges are kept by no account and held by no sign-in here; they are left as they are, and messages-bridges::account::check lists them`
      );
    }
  });
