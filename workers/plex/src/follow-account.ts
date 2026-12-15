// Following the person's plays on a server shared with them: such a server gives the account
// neither its plays now nor its history, so the plays come from the account's own watch history
// at plex.tv (account-history.ts). Finished plays only, and no plex::on-play.
import { Effect } from "effect";

import { accountPlaysSince } from "./account-history.ts";
import { keep } from "./keep.ts";

/** One follower of the account's history: how far back it was read, kept between looks. */
export const makeAccountLook = (historyPages: number) => {
  let accountFrom: string | undefined;
  /**
   * A server shared with the account gives it neither the plays now nor its history: the
   * person's plays come from the account's own watch history at plex.tv, finished plays only,
   * from the newest one read (less a minute), at start catch_up_hours back.
   */
  return (
    who: string | undefined,
    named: string | undefined,
    catchUpHours: number
  ) =>
    Effect.gen(function* fromAccount() {
      const since =
        accountFrom ??
        new Date(Date.now() - catchUpHours * 3_600_000).toISOString();
      const { more, plays } = yield* accountPlaysSince(
        who,
        since,
        historyPages
      );
      let recorded = 0;
      let lost = 0;
      let newest = Number.NEGATIVE_INFINITY;
      let oldestLost = Number.POSITIVE_INFINITY;
      for (const play of plays) {
        const at = Date.parse(play.at);
        newest = Math.max(newest, at);
        const kept = yield* keep(play, named, "import");
        recorded += kept.changed;
        if (!kept.ok) {
          lost += 1;
          oldestLost = Math.min(oldestLost, at);
        }
      }
      if (more) {
        yield* Effect.logWarning(
          `the account's watch history since ${since} holds more than ${historyPages * 100} plays; the oldest were not read. watching::history::import reads them.`
        );
      }
      if (lost > 0) {
        accountFrom = new Date(oldestLost - 1000).toISOString();
      } else if (Number.isFinite(newest)) {
        accountFrom = new Date(newest - 60_000).toISOString();
      } else {
        accountFrom = since;
      }
      return {
        finished: plays.length,
        joined: false,
        lost,
        playing: 0,
        recorded,
      };
    });
};
