// Following plays on the person's server into the watch history, in place of a scrobbler: every
// poll_seconds (and at once when the server's webhook calls), what plays now is recorded with its
// position, what the server's history says was finished is recorded as finished, and each play
// that starts, pauses, resumes or stops is raised as plex::on-play. The watching layer merges a
// play reported both ways into one.
import { Duration, Effect, Layer, Schedule } from "effect";
import { call, EvlogLogger, implement, raise as raiseEvent } from "iii-effect";
import type { Play } from "watching/backend";
import { record } from "watching/contracts";

import { checkPlays, onPlay, webhook } from "./contracts.ts";
import type { PlayEvent, Session } from "./contracts.ts";
import { sessionsNow } from "./functions.ts";
import { followedIds, historyPage, viewerOf } from "./history.ts";
import { accountUsed } from "./paging.ts";
import { machineId } from "./plex.ts";
import { server } from "./service.ts";
import { settings } from "./settings.ts";

interface Seen {
  readonly key: string;
  readonly last: Session;
  readonly started: string;
}

/** At most this many pages of 100 of the server's history are read in one check. */
const HISTORY_PAGES = 50;

/** Records a play; whether the history took it, and whether that changed anything. */
const keep = (play: Play, account: string | undefined) =>
  call(record, {
    ...play,
    ...(account === undefined ? {} : { account }),
    source: "live",
  }).pipe(
    Effect.map(({ change }) => ({
      changed: change === "unchanged" ? 0 : 1,
      ok: true,
    })),
    Effect.catch(({ message }) =>
      Effect.as(Effect.logWarning(`a Plex play was not recorded: ${message}`), {
        changed: 0,
        ok: false,
      })
    )
  );

/** Tells observers; a raise that fails is said on the look's wide event with the engine's code. */
const raise = (event: PlayEvent) =>
  raiseEvent(onPlay, event).pipe(
    Effect.asVoid,
    Effect.catchTag("CallFailed", ({ code, message }) =>
      Effect.gen(function* notRaised() {
        (yield* EvlogLogger).set({ not_raised: { [onPlay.id]: code } });
        yield* Effect.logWarning(
          `${onPlay.id} was not raised (${code}): ${message}`
        );
      })
    )
  );

const stateOf = (session: Session) =>
  (["playing", "paused", "buffering"] as const).find(
    (each) => each === session.state
  ) ?? "playing";

const eventOf = (
  session: Session,
  at: string,
  state: PlayEvent["state"]
): PlayEvent => ({
  at,
  device: session.device,
  item: session.item,
  position_seconds: session.position_seconds,
  session: session.session,
  state,
  user: session.user,
});

/** One follower per worker: the plays it has seen and how far back the history was read. */
export const makeFollower = () => {
  // Per server session and item: Plex keeps a session's id when it plays on to the next episode.
  const seen = new Map<string, Seen>();
  let historyFrom: string | undefined;
  let busy = false;
  let again = false;

  const look = Effect.gen(function* lookOnce() {
    const { account, catch_up_hours, users } = yield* settings.get;
    const who = account === "" ? undefined : account;
    // Plays are kept under the account's name, the default's included, as an import keeps them.
    const named = yield* accountUsed(who, server);
    const viewers = yield* followedIds(who, users);
    const now = new Date().toISOString();
    let recorded = 0;
    let lost = 0;

    const machine = yield* machineId(who);
    const sessions = (yield* sessionsNow(who, machine)).filter(({ user_id }) =>
      viewers.includes(user_id)
    );
    const live = new Set<string>();
    for (const session of sessions) {
      const id = `${session.session}:${session.item.id}`;
      live.add(id);
      const before = seen.get(id);
      // A play first seen part way in began no later than now less its position.
      const started =
        before?.started ??
        new Date(
          Date.parse(now) - session.position_seconds * 1000
        ).toISOString();
      // Plex's session id outlives a restart of this worker, so the same play keeps its key;
      // a server that gives only its reused session number gets the time the play was first seen.
      const stable = !session.session.startsWith("key-");
      const key =
        before?.key ??
        (stable ? `session:${id}` : `session:${id}:${Date.parse(now)}`);
      const kept = yield* keep(
        {
          at: now,
          device: session.device,
          item: session.item,
          key,
          position_seconds: session.position_seconds,
          started_at: started,
          viewer: viewerOf(machine, session.user_id),
        },
        named
      );
      recorded += kept.changed;
      if (before?.last.state !== session.state) {
        yield* raise(eventOf(session, now, stateOf(session)));
      }
      seen.set(id, { key, last: session, started });
    }
    for (const [id, gone] of seen) {
      if (!live.has(id)) {
        seen.delete(id);
        yield* raise(eventOf(gone.last, now, "stopped"));
      }
    }

    // Finished plays, from the server's own history: new ones since the mark, which follows the
    // server's own clock (the newest viewedAt read, less a minute); at start, catch_up_hours
    // back. A play the history could not take holds the mark just before it, so it is read again.
    const since =
      historyFrom ??
      new Date(Date.parse(now) - catch_up_hours * 3_600_000).toISOString();
    let finished = 0;
    let start = 0;
    let more = false;
    let newest = Number.NEGATIVE_INFINITY;
    let oldestLost = Number.POSITIVE_INFINITY;
    for (let page = 0; page < HISTORY_PAGES; page += 1) {
      const { next_cursor, plays } = yield* historyPage(
        who,
        start,
        100,
        since,
        { machine, viewers }
      );
      for (const play of plays) {
        finished += 1;
        const at = Date.parse(play.at);
        newest = Math.max(newest, at);
        const kept = yield* keep(play, named);
        recorded += kept.changed;
        if (!kept.ok) {
          lost += 1;
          oldestLost = Math.min(oldestLost, at);
        }
      }
      more = next_cursor !== null;
      if (!more) {
        break;
      }
      start = Number(next_cursor);
    }
    if (more) {
      yield* Effect.logWarning(
        `the Plex server's history since ${since} holds more than ${HISTORY_PAGES * 100} plays; the oldest were not read. watching::history::import reads them.`
      );
    }
    if (lost > 0) {
      historyFrom = new Date(oldestLost - 1000).toISOString();
    } else if (Number.isFinite(newest)) {
      historyFrom = new Date(newest - 60_000).toISOString();
    } else {
      historyFrom = since;
    }
    return {
      finished,
      joined: false,
      lost,
      playing: sessions.length,
      recorded,
    };
  });

  // One look at a time. A check asked for while one runs (the webhook, the poll) joins it, and
  // one more look follows, so a burst of webhooks costs at most two.
  const checkLive = implement(checkPlays, () =>
    Effect.gen(function* check() {
      const log = yield* EvlogLogger;
      if (busy) {
        again = true;
        log.set({ plex: { joined: true } });
        return { finished: 0, joined: true, lost: 0, playing: 0, recorded: 0 };
      }
      busy = true;
      const result = yield* Effect.gen(function* looking() {
        let last = yield* look;
        while (again) {
          again = false;
          last = yield* look;
        }
        return last;
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            busy = false;
          })
        )
      );
      log.set({ plex: result });
      return result;
    })
  );

  const webhookLive = implement(webhook, () =>
    Effect.gen(function* hook() {
      const log = yield* EvlogLogger;
      // What the webhook says is not trusted: the server is asked instead.
      const outcome = yield* call(
        checkPlays,
        {},
        { timeout: "5 minutes" }
      ).pipe(Effect.result);
      log.set({
        plex: {
          webhook: outcome._tag === "Success" ? "checked" : "check failed",
        },
      });
      return { body: "", headers: [], status_code: 204 };
    })
  );

  return { checkLive, webhookLive };
};

/** Looks every poll_seconds for as long as the worker runs; 0 waits for the setting to change. */
export const polling = Layer.effectDiscard(
  Effect.forkScoped(
    Effect.gen(function* poll() {
      const { poll_seconds } = yield* settings.get;
      if (poll_seconds > 0) {
        yield* call(checkPlays, {}, { timeout: "5 minutes" }).pipe(
          Effect.catch(({ message }) =>
            Effect.logWarning(
              `the Plex server could not be checked: ${message}`
            )
          )
        );
      }
      yield* Effect.sleep(
        Duration.seconds(poll_seconds > 0 ? poll_seconds : 60)
      );
    }).pipe(Effect.repeat(Schedule.forever))
  )
);

export const onPlayLive = implement(onPlay, (event) =>
  Effect.gen(function* onPlayHandler() {
    const log = yield* EvlogLogger;
    log.set({ plex: { item: event.item.id, state: event.state } });
    return event;
  })
);
