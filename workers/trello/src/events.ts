/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What happens to cards on the person's boards, as the event `trello::on-card-changed`. Trello's
// webhooks need an address Trello can reach, so the worker asks instead, while something observes.
//
// Trello documents no request for what everybody did on all of a person's boards, so a look asks for
// the boards with when each was last active, one request, then for the actions of those active since
// they were last read (board-actions.ts). That every action moves a board's last activity is not
// documented, so each look also reads one quiet board, the one that waited longest.
import { createHash } from "node:crypto";

import { Clock, Effect, Layer, Option, Result, Schema } from "effect";
import { constUndefined } from "effect/Function";
import { EvlogLogger } from "iii-effect";
import { changes, refusedPoll } from "iii-effect-adapters/changes";
import type { Poll, RestartReason } from "iii-effect-adapters/changes";
import { forgetsRemoved, ownerOf } from "removed-accounts";

import {
  isBehind,
  OVERLAP_MS,
  PAGE,
  Place,
  readBoard,
  readList,
} from "./board-actions.ts";
import { eventOf, ifReadable, TrelloId } from "./card-actions.ts";
import type { Who } from "./card-actions.ts";
import { cardWatching } from "./card-watch.ts";
import { cardChanged, onAccountRemoved } from "./event-contracts.ts";
import type { CardChanged } from "./event-contracts.ts";
import { service } from "./service.ts";
import { settings } from "./settings.ts";
import { earlierBy, later, UtcTime } from "./trello-time.ts";

// Between two requests: 20 in ten seconds at most, a fifth of the 100 Trello gives a person's token
// (https://developer.atlassian.com/cloud/trello/guides/rest-api/rate-limits/).
const PAUSE = "500 millis";
// How long a look goes on asking, since one that ran out of its two minutes would ask the same again
// for ever: what begins just before can still take half a minute.
const ASKING_MS = 45_000;
// What one look raises: what is over would hold the cursor, and all of it be asked for again.
const MOST_FOUND = 100;
// A board gone from the list, archived or out of reach, is read on where it stood if back within this.
const KEPT_MS = 86_400_000;
const LIMIT = 429;
// How long an account waits after a 429 that does not say.
const WAIT_MS = 60_000;
// The longest wait that is kept: a clock set back, or an odd Retry-After, must not hold it for days.
const MOST_WAIT_MS = 3_600_000;

const Cursor = Schema.fromJsonString(
  Schema.Struct({
    boards: Schema.Record(Schema.String, Place),
    // Only while there is more to read at once: this machine's time when the round began. Each due
    // board is read once in it, or boards somebody works on would take turns without end.
    round: Schema.optionalKey(Schema.Int),
    // By board: since when it is missing from the list, by this machine's clock.
    gone: Schema.optionalKey(Schema.Record(Schema.String, Schema.Int)),
    // This machine's time before which nothing more is asked: Trello wanted a wait in the middle of
    // a look, which was kept for what it had read.
    resumes: Schema.optionalKey(Schema.Int),
    // When the boards were last listed, by Trello's clock and less the overlap: where a board that
    // is new to the list is read from.
    since: Schema.String,
    // Whose it is, as a hash of Trello's id of the person: a name given to somebody else's account
    // starts afresh.
    whose: Schema.String,
  })
);
type Cursor = typeof Cursor.Type;

const whoseOf = (identity: string) =>
  createHash("sha256").update(identity).digest("hex").slice(0, 16);

const boardIn = Schema.decodeUnknownOption(
  Schema.Struct({ dateLastActivity: ifReadable(UtcTime), id: TrelloId })
);
type Board = Option.Option.Value<ReturnType<typeof boardIn>>;

/** The account's open boards, and when Trello answered. */
const listBoards = (account: string) =>
  readList({
    account,
    method: "GET",
    path: "/1/members/me/boards",
    query: { fields: "dateLastActivity", filter: "open" },
  }).pipe(
    Effect.map(({ answered, items }) => {
      const boards = items.flatMap((raw) => Option.toArray(boardIn(raw)));
      return { answered, boards, odd: items.length - boards.length };
    }),
    Effect.mapError(refusedPoll)
  );

interface Failed {
  readonly _tag: string;
  readonly status?: number;
}
const isLimit = ({ status }: Failed) => status === LIMIT;

/** Whether a failure is one board's alone. Trello's limit and a sign-in that ended are not. */
const isOfOneBoard = (failure: Failed) =>
  !isLimit(failure) &&
  [
    "AnswerTooLarge",
    "ServiceRefused",
    "ServiceUnavailable",
    "UnexpectedAnswer",
  ].includes(failure._tag);

/**
 * The boards to read, who waited longest first. At a check: the active ones, and one quiet one. In a
 * round that goes on: those with more to read, but for one that failed in it, and the active ones
 * that had no turn in it yet.
 */
const chosenOf = (
  boards: readonly Board[],
  places: ReadonlyMap<string, Place>,
  round: number | undefined
) => {
  const waiting = boards
    .flatMap(({ dateLastActivity = "", id }) => {
      const place = places.get(id);
      return place === undefined
        ? []
        : [
            {
              id,
              isDue: isBehind(place) || dateLastActivity >= place.from,
              place,
            },
          ];
    })
    .toSorted((a, b) => a.place.asked - b.place.asked);
  if (round === undefined) {
    const quiet = waiting.find(({ isDue }) => !isDue);
    return waiting.filter((board) => board.isDue || board === quiet);
  }
  return waiting.filter(
    ({ isDue, place }) =>
      isDue &&
      (place.asked < round || (isBehind(place) && place.failed !== true))
  );
};

/** Where each board stands, one that is new to the list where the last look was. */
const placesOf = (at: Cursor, boards: readonly Board[]) =>
  new Map<string, Place>([
    ...boards.map(
      ({ id }) => [id, { asked: 0, from: at.since, seen: {} }] as const
    ),
    ...Object.entries(at.boards),
  ]);

/** When the round that goes on began. One from the future is from before the clock was set back. */
const roundOf = ({ round }: Cursor, now: number) =>
  round !== undefined && round <= now ? round : undefined;

/** What a look leaves for the next one: a wait, or a round that goes on. */
const goingOn = (
  { more, wait }: { readonly more: boolean; readonly wait: number },
  round: number,
  now: number
) => {
  if (wait > 0) {
    return { more: false, resumes: now + Math.min(wait, MOST_WAIT_MS) };
  }
  return more ? { more, round } : { more };
};

/** Since when each board that has a place is missing from the list. */
const goneOf = (at: Cursor, listed: ReadonlySet<string>, now: number) =>
  Object.fromEntries(
    Object.keys(at.boards)
      .filter((id) => !listed.has(id))
      .map((id) => [id, at.gone?.[id] ?? now] as const)
      .filter(([, since]) => since > now - KEPT_MS)
  );

/** One page of each chosen board, as far as the look's time and room go. */
const lookAtBoards = (who: Who, at: Cursor) =>
  Effect.gen(function* readBoards() {
    const { account } = who;
    const began = yield* Clock.currentTimeMillis;
    const until = began + ASKING_MS;
    const round = roundOf(at, began);
    const { answered, boards, odd } = yield* listBoards(account);
    const places = placesOf(at, boards);
    // By id: a card taken from one board to another may be told of by both with one action.
    const found = new Map<string, CardChanged>();
    const said = new Set<string>();
    const unreadable = Array.from({ length: odd }, () => "a board");
    let more = false;
    let read = 0;
    let wait = 0;
    for (const { id, place } of chosenOf(boards, places, round)) {
      if (found.size + PAGE > MOST_FOUND) {
        said.add("boards_left");
        more = true;
        break;
      }
      yield* Effect.sleep(PAUSE);
      const asked = yield* Clock.currentTimeMillis;
      if (asked >= until) {
        said.add("boards_left");
        break;
      }
      // Kept also when it fails, so a board that hangs lets the others go first next time.
      places.set(id, { ...place, asked, failed: true });
      const answer = yield* readBoard(
        account,
        id,
        { ...place, asked },
        MOST_FOUND - found.size
      ).pipe(Effect.result);
      if (Result.isFailure(answer)) {
        const refused = refusedPoll(answer.failure);
        if (isOfOneBoard(answer.failure)) {
          said.add("board_failed");
          wait = Math.max(wait, refused.retry_after_ms ?? 0);
          continue;
        }
        if (isLimit(answer.failure) && read > 0) {
          // What was read is kept, or an account with much to read would begin again each time, and
          // the wait with it: another account's reading on would have this one asked in a second.
          places.set(id, place);
          // Lost again only when the cursor is held for a change that could not be sent.
          wait = refused.retry_after_ms ?? WAIT_MS;
          said.add("limit_reached");
          more = false;
          break;
        }
        return yield* refused;
      }
      const look = answer.success;
      if (look === undefined) {
        said.add("board_failed");
        continue;
      }
      read += 1;
      places.set(id, look.place);
      more ||= isBehind(look.place);
      unreadable.push(...look.unreadable.map((action) => `${id}/${action}`));
      for (const code of look.said) {
        said.add(code);
      }
      for (const event of look.actions.flatMap((action) =>
        eventOf(action, id, who)
      )) {
        found.set(event.event_id, event);
      }
    }
    const listed = new Set(boards.map(({ id }) => id));
    const now = yield* Clock.currentTimeMillis;
    const gone = goneOf(at, listed, now);
    // A board's own wait counts when no board answered at a check: then it is Trello that asks for
    // it. In a round that goes on it can be the only one asked.
    const isLimited =
      (round === undefined && read === 0) || said.has("limit_reached");
    return {
      boards: Object.fromEntries(
        [...places].filter(([id]) => listed.has(id) || gone[id] !== undefined)
      ),
      found: [...found.values()].toSorted((a, b) => (a.at < b.at ? -1 : 1)),
      gone,
      listed: listed.size,
      goesOn: goingOn(
        { more, wait: isLimited ? wait : 0 },
        round ?? began,
        now
      ),
      said: [...said],
      since: later(at.since, earlierBy(answered, OVERLAP_MS)),
      unreadable,
    };
  });

const encode = (cursor: Cursor) =>
  Schema.encodeEffect(Cursor)(cursor).pipe(Effect.orDie);

const pollCards = (stored: string | undefined, account: string) =>
  Effect.gen(function* lookFromCursor() {
    const connected = yield* service
      .find(account)
      .pipe(Effect.mapError(refusedPoll));
    const user = connected.identity.id;
    const whose = whoseOf(user);
    const owner = ownerOf(connected);
    const at =
      stored === undefined
        ? undefined
        : yield* Schema.decodeEffect(Cursor)(stored).pipe(
            Effect.orElseSucceed(constUndefined)
          );
    if (at === undefined || at.whose !== whose) {
      // Where now is: every board is read from when Trello answered this.
      const { answered } = yield* listBoards(account);
      let restarted: RestartReason | undefined;
      if (stored !== undefined) {
        restarted = at === undefined ? "token_dropped" : "account_changed";
      }
      return {
        changes: [],
        cursor: yield* encode({ boards: {}, since: answered, whose }),
        owner,
        restarted,
      } satisfies Poll<CardChanged>;
    }
    const wait = (at.resumes ?? 0) - (yield* Clock.currentTimeMillis);
    if (wait > 0 && wait <= MOST_WAIT_MS) {
      return {
        changes: [],
        cursor: yield* encode(at),
        owner,
        said: ["still_waiting"],
      } satisfies Poll<CardChanged>;
    }
    const look = yield* lookAtBoards({ account, user }, at);
    const { more, ...goesOn } = look.goesOn;
    (yield* EvlogLogger).set({
      trello: { account, boards: look.listed, changed: look.found.length },
    });
    return {
      changes: look.found,
      cursor: yield* encode({
        boards: look.boards,
        gone: look.gone,
        since: look.since,
        whose,
        ...goesOn,
      }),
      more,
      owner,
      said: look.said,
      unreadable: look.unreadable,
    } satisfies Poll<CardChanged>;
  });

// Every connected Trello account, unless the person named some.
const watched = settings.get.pipe(
  Effect.flatMap(({ eventAccounts }) =>
    service.connected.pipe(
      Effect.map((accounts) =>
        eventAccounts.length === 0
          ? accounts
          : accounts.filter((account) => eventAccounts.includes(account))
      )
    )
  )
);

export const cardEvents = changes({
  attempts: settings.get.pipe(Effect.map(({ eventAttempts }) => eventAttempts)),
  dueLimit: settings.get.pipe(Effect.map(({ dueLimit }) => dueLimit)),
  event: cardChanged,
  every: settings.get.pipe(
    Effect.map(({ pollSeconds }) => `${pollSeconds} seconds` as const)
  ),
  keys: watched,
  poll: pollCards,
  raisesPerLook: Effect.succeed(MOST_FOUND),
});

/** What is kept about an account goes when the person removes it on Connections. */
const forgetting = forgetsRemoved({
  contract: onAccountRemoved,
  kept: [cardEvents.kept, cardWatching.kept],
  service: service.service,
});

/** The event, its poll and what clears up behind it. */
export const events = Layer.mergeAll(cardEvents.layer, forgetting);
