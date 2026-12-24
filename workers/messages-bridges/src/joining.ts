// The look's poll, with the bridges' invitations it brings accepted before its answer is used.
import { Effect, Option } from "effect";

import {
  acceptDue,
  anyDue,
  readEarlier,
  takeEvery,
  takeIn,
} from "./invitations.ts";
import { poll, pollRooms } from "./look-batch.ts";
import type { Joined, Synced } from "./matrix.ts";
import { readRecord } from "./raising.ts";
import type { FollowedRecord } from "./record.ts";
import { forgetPassed, loadRooms, roomsNoted } from "./rooms-noted.ts";
import type { Rooms } from "./rooms-noted.ts";

/** The sync tokens a record may still ask from, its main one first. */
const tokensOf = (record: FollowedRecord) => [
  record.since,
  ...(record.held ?? []).map((each) => each.since),
];

/** The networks held back, whose news a held look takes from a token of their own. */
const heldOf = (record: FollowedRecord) =>
  new Set((record.held ?? []).map((each) => each.network));

/** The new chats still to be asked for, but those of a held network: no look could record them. */
const readyLate = (kept: Rooms, held: ReadonlySet<string>) =>
  [...kept.late].filter(
    ([, { network }]) => network === undefined || !held.has(network)
  );

/** What came in new chats joined after their first look, each since the token its news starts at. */
const readLate = (kept: Rooms, late: ReturnType<typeof readyLate>) =>
  Effect.gen(function* reading() {
    const found: Record<string, Joined> = {};
    for (const from of new Set(late.map(([, each]) => each.from))) {
      const asked = late.filter(([, each]) => each.from === from);
      const answer = yield* pollRooms(
        from,
        asked.map(([room]) => room)
      );
      for (const [room, each] of asked) {
        const joined = answer.rooms?.join?.[room];
        if (joined !== undefined) {
          found[room] = joined;
        }
        if (answer.rooms?.leave?.[room] === undefined) {
          kept.late.set(room, { ...each, asked: true });
        } else {
          kept.late.delete(room);
        }
      }
    }
    return found;
  });

/**
 * What is new since the record's token, waiting up to `seconds` for it. A new chat is an invitation
 * first and its first message is already in the room, but a homeserver may answer a later sync with
 * only what came after that sync's token (Tuwunel v2.1.0 src/api/client/sync/v3/joined/mod.rs
 * L454-480). So once an invitation was tried, the same token is asked again, which now gives those
 * rooms from the token on, and a new chat accepted only on a later look, or while its network is
 * held, is asked for since the token its invitation came after. `late` names those: each stays to be
 * asked for until its look recorded it (takeBatch). The first answer's `next_batch` stays the look's: an invitation that came between
 * the two is then new to the next look too, and a message both give is known by its id.
 *
 * Nothing to accept costs no request; the invitations from before the process started are read once.
 */
export const pollAccepting = (record: FollowedRecord, seconds: number) =>
  Effect.gen(function* polling() {
    const kept = yield* roomsNoted;
    const { since } = record;
    const held = heldOf(record);
    forgetPassed(kept, tokensOf(record));
    // Swallowed on purpose: the poll below reports a homeserver that does not answer, and the next
    // look reads them again.
    const unknown = kept.read
      ? Option.none()
      : yield* readEarlier(kept).pipe(Effect.option);
    const hurry =
      (yield* anyDue(kept)) ||
      readyLate(kept, held).some(([, { asked }]) => !asked);
    const first = yield* poll(since, hurry ? 0 : seconds);
    yield* takeIn(
      kept,
      first,
      { held, since },
      Option.getOrElse(unknown, () => new Set<string>())
    );
    const tried = yield* acceptDue(kept, {
      held,
      tokens: [...tokensOf(record), first.next_batch],
    });
    const now = tried ? yield* poll(since, 0) : first;
    const late = yield* readLate(kept, readyLate(kept, held));
    return {
      answer: {
        next_batch: first.next_batch,
        rooms: { ...now.rooms, join: { ...now.rooms?.join, ...late } },
      } satisfies Synced,
      late: new Set(Object.keys(late)),
    };
  });

/** Accepts what waits as the look starts following: its answer is of everything there is now. */
export const acceptAtStart = (answer: Synced) =>
  Effect.gen(function* accepting() {
    const kept = yield* roomsNoted;
    yield* takeEvery(kept, answer);
    yield* acceptDue(kept, { held: new Set(), tokens: [answer.next_batch] });
  });

/** Reads and accepts every invitation that waits, for when new messages are not passed on. */
export const acceptEvery = Effect.gen(function* accepting() {
  const kept = yield* loadRooms;
  const read = yield* readRecord;
  const record = read.found === "record" ? read.current.record : undefined;
  yield* readEarlier(kept);
  yield* acceptDue(kept, {
    held: record === undefined ? new Set() : heldOf(record),
    most: Number.POSITIVE_INFINITY,
    tokens: record === undefined ? [] : tokensOf(record),
  });
});
