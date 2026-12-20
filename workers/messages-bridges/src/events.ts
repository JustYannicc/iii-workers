// New messages, found by a /sync long-poll from the homeserver's token where the last look got to,
// and handed to the messages hub one at a time, which raises messages::on-message for each. Edits
// and redactions are not passed on: messages::list shows them.
//
// It follows the events rule of workers/watching/README.md. What a look took, the token it got to
// and how often each event was raised live in iii's state (record.ts), so a restart neither
// repeats nor loses them. A look takes what is new into the record and raises at most
// raisesPerLook waiting events, oldest first, each try claimed by compare-and-set immediately
// before its raise (raising.ts). An event the engine refused gets its try back; one that may have
// landed keeps it, and after raiseAttempts it is given up and reported as gave_up. Events are
// recorded once and delivered at least once: an observer deduplicates on event_id.
import { Clock, Duration, Effect, Layer, Option } from "effect";
import { call, implement, saidOnce } from "iii-effect";

import type { BridgeLogin } from "./bridges.ts";
import * as c from "./contracts.ts";
import { isEdit } from "./history-map.ts";
import { Machine } from "./machine.ts";
import { MESSAGE_TYPES, sync } from "./matrix.ts";
import type { Synced } from "./matrix.ts";
import { accountId, networkName, selfOf } from "./portals.ts";
import { raiseInTurn, readRecord } from "./raising.ts";
import { accept, eventIdOf, giveUp, newsOf, startingPoint } from "./record.ts";
import type { FollowedRecord, Found } from "./record.ts";
import { settings } from "./settings.ts";
import { botOf, keptLoginsByNetwork, note, onePortalWith } from "./shared.ts";
import { drawMissingLines } from "./sign-in-state.ts";

type LookCode = typeof c.LookCode.Type;

/** The most of one room's new messages one sync answers. */
const TIMELINE = 100;

/** What a look's sync reads: each room's new messages, and nothing else. */
const lookFilter = (limit: number) => ({
  account_data: { types: [] },
  presence: { types: [] },
  room: {
    account_data: { types: [] },
    ephemeral: { types: [] },
    state: { types: [] },
    timeline: { limit, types: [...MESSAGE_TYPES] },
  },
});

/**
 * Each room's portal, asked of the homeserver once per room while the worker runs, and taken only
 * while an account here keeps its login (`logins`, the kept logins of this look): a found login's
 * room, or one whose account was removed since, is no portal of the hub's.
 */
const portals = () => {
  const known = new Map<string, { network: string; account: string } | null>();
  return (room: string, logins: ReadonlyMap<string, readonly BridgeLogin[]>) =>
    Effect.gen(function* finding() {
      const cached = known.get(room);
      if (cached !== undefined && cached !== null) {
        const kept = logins
          .get(cached.network)
          ?.some(
            (login) => accountId(cached.network, login.id) === cached.account
          );
        if (kept === true) {
          return cached;
        }
        // Its account is no longer kept (removed, or its name signed in as another login): the
        // room is asked again, since a room shared by the network's logins is the new one's now.
        known.delete(room);
      }
      const found = yield* onePortalWith(room, logins).pipe(Effect.option);
      const portal = Option.match(found, {
        onNone: () => null,
        onSome: (each) => ({
          account: each.account,
          network: each.info.network,
        }),
      });
      // A room that is not a portal yet may become one when its bridge sets it up: ask again.
      if (portal !== null) {
        known.set(room, portal);
      }
      return portal;
    });
};

/**
 * The new messages a sync answered, in order, ids only; whether a room's were cut short; and how
 * many were older than the line of the account they belong to (`lineOf`, in milliseconds; none
 * for an account without one): sent before it was signed in here, such as the history its bridge
 * copies in at a sign-in. Those are not taken: they never wait and are never given up, and the
 * sync token moves past them.
 */
const foundIn = (
  answer: Synced,
  portalOf: ReturnType<typeof portals>,
  logins: ReadonlyMap<string, readonly BridgeLogin[]>,
  lineOf: (account: string) => number | undefined
) =>
  Effect.gen(function* reading() {
    const { user } = yield* Machine;
    const found: Found[] = [];
    let cutShort = false;
    let older = 0;
    for (const [room, joined] of Object.entries(answer.rooms?.join ?? {})) {
      const events = (joined.timeline?.events ?? []).filter(
        (each) => !isEdit(each) && each.unsigned?.redacted_because === undefined
      );
      if (events.length === 0) {
        continue;
      }
      cutShort ||= joined.timeline?.limited === true;
      const portal = yield* portalOf(room, logins);
      if (portal === null) {
        continue;
      }
      const self = selfOf(user, portal.account);
      const line = lineOf(portal.account);
      for (const each of events) {
        if (line !== undefined && each.origin_server_ts < line) {
          older += 1;
        } else if (!botOf(portal.network)(each.sender)) {
          found.push({
            account: portal.account,
            chat: room,
            event_id: eventIdOf(room, each.event_id),
            from_me: self(each.sender),
            message_id: each.event_id,
            network: networkName(portal.network),
            sent_at: new Date(each.origin_server_ts).toISOString(),
          });
        }
      }
    }
    return { cutShort, found, older };
  });

/**
 * Each account's line for this look, by account id: when it was kept, a stored time. An account
 * kept before keep times were recorded gets its line now, taken before the sync so a message
 * arriving while it waits is raised, and written into its record so it holds from then on. Until
 * the write goes through, that time is kept in `undrawn` and used again by the next look.
 */
const linesFor = (
  since: ReadonlyMap<string, number | undefined>,
  undrawn: Map<string, number>
) =>
  Effect.gen(function* drawing() {
    const before = yield* Clock.currentTimeMillis;
    for (const [account, at] of since) {
      if (at === undefined) {
        undrawn.set(account, undrawn.get(account) ?? before);
      } else {
        undrawn.delete(account);
      }
    }
    // This pass's lines, before a written one leaves `undrawn`: `since` was read before the write.
    const drawnNow = new Map(undrawn);
    if (undrawn.size > 0) {
      const drawn = yield* drawMissingLines(
        (account) => undrawn.get(account) ?? before
      ).pipe(saidOnce("messages-bridges sign-in line", { say: "kind" }));
      for (const account of Option.getOrElse(drawn, () => new Set<string>())) {
        undrawn.delete(account);
      }
    }
    return (account: string) => since.get(account) ?? drawnNow.get(account);
  });

/**
 * One look, as a function of its own so each is one wide event: counts and codes, never what a
 * message said or whose it was. Looks that overlap are kept apart by the compare-and-set.
 */
export const lookLive = (() => {
  const portalOf = portals();
  /**
   * The line drawn for each account kept before keep times were recorded, by account id, while
   * its write into the record has not gone through: tried again on the next look with this time.
   */
  const undrawn = new Map<string, number>();
  return implement(c.look, () =>
    Effect.gen(function* looking() {
      const { mostWaiting, raiseAttempts, raisesPerLook, syncSeconds } =
        yield* settings.get;
      const codes: LookCode[] = [];
      const ended = (fields: {
        readonly first: boolean;
        readonly given_up: readonly string[];
        readonly new: number;
        readonly older: number;
        readonly raised: number;
        readonly waiting: number;
      }) =>
        Effect.as(
          note({ ...fields, codes, given_up: fields.given_up.length }),
          {
            ...fields,
            codes,
            given_up: [...fields.given_up],
          }
        );
      const nothing = {
        first: false,
        given_up: [],
        new: 0,
        older: 0,
        raised: 0,
        waiting: 0,
      };

      // Swallowed on purpose: a record that cannot be read ends the look as state_unavailable, on its wide event.
      const read = yield* Effect.option(readRecord);
      if (Option.isNone(read)) {
        codes.push("state_unavailable");
        return yield* ended(nothing);
      }
      if (read.value.found !== "record") {
        // Nothing yet, or nothing this worker can read: where the homeserver is now is the start.
        if (read.value.found === "unreadable") {
          codes.push("record_unreadable");
          yield* Effect.logWarning(
            "The record of new messages could not be read; looking again from now, and what waited in it is not passed on"
          );
        }
        const now = yield* sync({
          filter: lookFilter(0),
          seconds: 0,
          since: undefined,
        }).pipe(Effect.option);
        if (Option.isNone(now)) {
          codes.push("homeserver_unavailable");
          return yield* ended(nothing);
        }
        const started = yield* read.value.restart(
          startingPoint(now.value.next_batch)
        );
        if (started.code !== undefined) {
          codes.push(started.code);
        }
        return yield* ended({ ...nothing, first: true });
      }
      const { current } = read.value;

      // Give up what was raised often enough, then sync as far as there is room.
      const kept = giveUp(current.record, raiseAttempts);
      if (kept.given.length > 0) {
        codes.push("gave_up");
        yield* Effect.logWarning(
          `${kept.given.length} new messages were given up after ${raiseAttempts} attempts`
        );
      }
      let next: FollowedRecord = kept.record;
      let taken = 0;
      let older = 0;
      const room = mostWaiting - next.waiting.length;
      // Only portals of logins an account here keeps are the hub's, as iii's state says: no bridge
      // is asked, so one that is slow or away never costs its network's messages. When the state
      // cannot be read, nothing new is taken this look, and the sync token stays where it is.
      // Swallowed on purpose: it ends the look as accounts_unread, on its wide event.
      const logins = yield* keptLoginsByNetwork.pipe(Effect.option);
      if (room <= 0) {
        codes.push("full");
      } else if (Option.isNone(logins)) {
        codes.push("accounts_unread");
      } else {
        const lineOf = yield* linesFor(logins.value.since, undrawn);
        // While something waits, the sync does not wait for more: what waits goes out first.
        const answer = yield* sync({
          filter: lookFilter(TIMELINE),
          seconds: next.waiting.length > 0 ? 0 : syncSeconds,
          since: next.since,
        }).pipe(Effect.option);
        if (Option.isNone(answer)) {
          codes.push("homeserver_unavailable");
        } else {
          const seen = yield* foundIn(
            answer.value,
            portalOf,
            logins.value.byNetwork,
            // An account's line is when it was kept, a stored time (or the one drawn above, taken
            // before the sync): never when this look's answer came back.
            lineOf
          );
          const { cutShort, found } = seen;
          ({ older } = seen);
          if (cutShort) {
            codes.push("cut_short");
          }
          const news = newsOf(next, found);
          const chosen = news.slice(0, room);
          if (chosen.length < news.length) {
            codes.push("full");
          }
          next = accept(
            next,
            chosen,
            answer.value.next_batch,
            chosen.length === news.length
          );
          taken = chosen.length;
        }
      }

      // Raise in turn; the first write also records what was taken and given up.
      const run = yield* raiseInTurn({ current, most: raisesPerLook, next });
      if (run.notRaised) {
        codes.push("not_raised");
      }
      if (run.stopped !== undefined) {
        codes.push(run.stopped);
      }
      // A first write that lost its compare recorded nothing: what was given up is still waiting.
      const unwritten = run.stopped === "record_conflict" && run.writes === 0;
      return yield* ended({
        first: false,
        given_up: unwritten ? [] : kept.given,
        new: unwritten ? 0 : taken,
        older: unwritten ? 0 : older,
        raised: run.took,
        waiting: run.waiting,
      });
    })
  );
})();

/** Whether a look ended with nothing to wait for: the next one may start at once. */
const clean = (looked: Option.Option<typeof c.look.output.Type>) =>
  Option.isSome(looked) && looked.value.codes.length === 0;

/**
 * While events are switched on, one look after another. A clean look usually waited at the
 * homeserver already (its long-poll, `syncSeconds`), but one may answer at once (something
 * waiting, or a homeserver that does not hold the poll), so the next look starts no sooner than
 * `lookGapSeconds` after this one started; after any other look, the worker waits `retrySeconds`.
 * A failed look is said once each time what it fails with changes (`saidOnce`), never swallowed.
 */
export const events = Layer.effectDiscard(
  Effect.forkScoped(
    Effect.forever(
      Effect.gen(function* following() {
        const {
          events: on,
          lookGapSeconds,
          retrySeconds,
        } = yield* settings.get;
        const started = yield* Clock.currentTimeMillis;
        const looked = on
          ? yield* call(c.look, {}).pipe(saidOnce("messages-bridges look"))
          : Option.none();
        if (!clean(looked)) {
          yield* Effect.sleep(Duration.seconds(retrySeconds));
          return;
        }
        const took = (yield* Clock.currentTimeMillis) - started;
        const rest = lookGapSeconds * 1000 - took;
        if (rest > 0) {
          yield* Effect.sleep(Duration.millis(rest));
        }
      })
    )
  )
);
