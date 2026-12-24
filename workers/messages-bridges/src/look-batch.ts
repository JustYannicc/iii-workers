// A normal sync covers every network. A network that could not take its batch
// has its own older cursor and retry time in the same compare-and-set record.
import { Clock, Duration, Effect, Option } from "effect";

import { loginsOf } from "./bridges.ts";
import type { LookCode } from "./contracts.ts";
import { isEdit } from "./history-map.ts";
import { Machine } from "./machine.ts";
import { MESSAGE_TYPES, sync } from "./matrix.ts";
import type { Joined, RoomEvent, Synced } from "./matrix.ts";
import {
  accountId,
  botOf,
  networkName,
  portalInfo,
  selfOf,
} from "./portals.ts";
import { accept, eventIdOf, newsOf } from "./record.ts";
import type { FollowedRecord, Found } from "./record.ts";
import { roomsNoted } from "./rooms-noted.ts";
import { settings } from "./settings.ts";
import {
  fallbackLogins,
  isKept,
  keptLoginsByNetwork,
  snapshot,
} from "./shared.ts";

export const lookFilter = (limit: number) => ({
  account_data: { types: [] },
  presence: { types: [] },
  room: {
    account_data: { types: [] },
    ephemeral: { types: [] },
    state: { types: [] },
    timeline: { limit, types: [...MESSAGE_TYPES] },
  },
});

/** The most events of one room a look asks for. */
const PER_ROOM = 100;
const MESSAGES: ReadonlySet<string> = new Set(MESSAGE_TYPES);

/**
 * What is new since a token in the rooms named, for rooms joined since then. A homeserver calls the
 * timeline of every such room limited, however few events it has (Tuwunel v2.1.0
 * src/api/client/sync/v3/joined/mod.rs L745), and may cut it to the newest events of any type before
 * it leaves out the types not asked for (L462-479, L767-774), so messages can be missing from a short
 * answer. So every type is asked for, and `limited` is said here: the events fill the answer and
 * do not reach back to where raising the room's messages starts.
 */
export const pollRooms = (since: string, rooms: readonly string[]) =>
  Effect.gen(function* polling() {
    const { accepted } = yield* roomsNoted;
    const { room, ...rest } = lookFilter(PER_ROOM);
    const answer = yield* sync({
      filter: {
        ...rest,
        room: { ...room, rooms: [...rooms], timeline: { limit: PER_ROOM } },
      },
      seconds: 0,
      since,
    });
    const join: Record<string, Joined> = {};
    for (const [id, each] of joined(answer)) {
      const events = each.timeline?.events ?? [];
      const line = accepted.get(id)?.line ?? 0;
      join[id] = {
        ...each,
        timeline: {
          events: events.filter(({ type }) => MESSAGES.has(type)),
          limited:
            events.length >= PER_ROOM &&
            (events[0]?.origin_server_ts ?? 0) >= line,
        },
      };
    }
    return { ...answer, rooms: { ...answer.rooms, join } } satisfies Synced;
  });

/** What is new since a token in every room, those joined since then in full (pollRooms). */
export const poll = (since: string, seconds: number) =>
  Effect.gen(function* polling() {
    const answer = yield* sync({
      filter: lookFilter(PER_ROOM),
      seconds,
      since,
    });
    const { accepted } = yield* roomsNoted;
    const joinedSince = joined(answer).flatMap(([id]) =>
      accepted.get(id)?.before.has(since) === true ? [id] : []
    );
    if (joinedSince.length === 0) {
      return answer;
    }
    const whole = yield* pollRooms(since, joinedSince);
    return {
      ...answer,
      rooms: {
        ...answer.rooms,
        join: { ...answer.rooms?.join, ...whole.rooms.join },
      },
    } satisfies Synced;
  });

const joined = (answer: Synced) => Object.entries(answer.rooms?.join ?? {});

/** Read fresh room state once per look, including on retries. A failed snapshot
 * must never be treated as evidence that the rooms are unrelated. */
const batches = (
  current: FollowedRecord,
  main: Synced | undefined,
  retry: boolean
) =>
  Effect.gen(function* collecting() {
    const now = yield* Clock.currentTimeMillis;
    const held = new Map(
      current.held?.map((each) => [each.network, each.since])
    );
    const due = (current.held ?? []).filter(
      (each) => retry && (each.retry_at ?? 0) <= now
    );
    const deferred = (current.held ?? []).filter((each) => !due.includes(each));
    const answers = new Map<string, Synced>();
    if (main !== undefined) {
      answers.set(current.since, main);
    }
    for (const since of new Set(due.map((each) => each.since))) {
      if (!answers.has(since)) {
        const answer = yield* poll(since, 0).pipe(Effect.option);
        if (Option.isSome(answer)) {
          answers.set(since, answer.value);
        }
      }
    }
    const ids = new Set(
      [...answers.values()].flatMap((answer) =>
        joined(answer).map(([id]) => id)
      )
    );
    const rooms = ids.size === 0 ? {} : yield* snapshot([...ids]);
    const retries = due.filter((each) => !answers.has(each.since));
    return {
      ...groupRooms(
        main === undefined ? undefined : current.since,
        held,
        answers,
        rooms,
        deferred
      ),
      rooms,
      next: main?.next_batch ?? current.since,
      deferred,
      retries,
      answers,
    };
  });

const groupRooms = (
  latest: string | undefined,
  held: ReadonlyMap<string, string>,
  answers: ReadonlyMap<string, Synced>,
  rooms: Readonly<Record<string, Joined>>,
  deferred: NonNullable<FollowedRecord["held"]>
) => {
  const byNetwork = new Map<string, { since: string; rooms: Room[] }>();
  const limited = new Set<string>();
  for (const [since, answer] of answers) {
    for (const [id, room] of joined(answer)) {
      const info = portalInfo(rooms[id]?.state?.events ?? []);
      if (
        info === undefined ||
        deferred.some((each) => each.network === info.network) ||
        (held.get(info.network) ?? latest) !== since
      ) {
        continue;
      }
      if (room.timeline?.limited === true) {
        limited.add(info.network);
      }
      const events = (room.timeline?.events ?? []).filter(
        (each) =>
          !isEdit(each) &&
          each.unsigned?.redacted_because === undefined &&
          !botOf(info.network)(each.sender)
      );
      if (events.length === 0) {
        continue;
      }
      const batch = byNetwork.get(info.network) ?? { since, rooms: [] };
      batch.rooms.push({ events, id, receiver: info.receiver });
      byNetwork.set(info.network, batch);
    }
  }
  return { byNetwork, limited };
};

interface Room {
  readonly id: string;
  readonly receiver: string | undefined;
  readonly events: readonly RoomEvent[];
}

type Accounts = Effect.Success<typeof keptLoginsByNetwork>;

/** Undefined means ownership is still unknown, including a temporarily empty list. */
const soleLogin = (network: string, accounts: Accounts) =>
  Effect.gen(function* resolving() {
    const { bridges } = yield* Machine;
    const bridge = bridges.find((each) => each.network === network);
    if (bridge === undefined) {
      return;
    }
    const { foundSeconds } = yield* settings.get;
    const listed = yield* loginsOf(bridge).pipe(
      Effect.timeout(Duration.seconds(foundSeconds))
    );
    const [only] = yield* fallbackLogins(network, listed, accounts.keys);
    return only?.id;
  }).pipe(
    // Swallowed on purpose: logins_unread reports the hold and retries this network from its own token.
    Effect.option,
    Effect.map(Option.getOrUndefined)
  );

const identify = (
  network: string,
  rooms: readonly Room[],
  accounts: Accounts,
  lineOf: (id: string) => number | undefined
) =>
  Effect.gen(function* identifying() {
    const { user } = yield* Machine;
    const { accepted } = yield* roomsNoted;
    const found: Found[] = [];
    let older = 0;
    if (!accounts.byNetwork.has(network)) {
      return { found, older };
    }
    const unbound = rooms.some((room) => room.receiver === undefined);
    const only = unbound ? yield* soleLogin(network, accounts) : undefined;
    if (unbound && only === undefined) {
      return;
    }
    for (const room of rooms) {
      const receiver = room.receiver ?? only;
      if (receiver === undefined) {
        continue;
      }
      const account = accountId(network, receiver);
      if (!isKept(accounts.byNetwork, account)) {
        continue;
      }
      const self = selfOf(user, account);
      // From when the account was kept, and for a chat whose invitation waited, from when it was
      // accepted: what came while nobody could read it is history, not news.
      const line = Math.max(
        accounts.since.get(account) ?? lineOf(account) ?? 0,
        accepted.get(room.id)?.line ?? 0
      );
      for (const each of room.events) {
        if (each.origin_server_ts < line) {
          older += 1;
          continue;
        }
        found.push({
          account,
          chat: room.id,
          event_id: eventIdOf(room.id, each.event_id),
          from_me: self(each.sender),
          message_id: each.event_id,
          network: networkName(network),
          sent_at: new Date(each.origin_server_ts).toISOString(),
        });
      }
    }
    return { found, older };
  });

/**
 * Which new chats asked for beside the main answer (`late`) this look takes: not one whose network
 * was held, so its rooms were skipped, or is held now, since its next retry starts at a token past
 * the chat's beginning. Those stay to be asked for once the hold is over; asking twice is safe, since
 * a message is known by its id.
 */
const lateTaken = (
  late: ReadonlySet<string>,
  rooms: Readonly<Record<string, Joined>>,
  held: NonNullable<FollowedRecord["held"]>
) =>
  Effect.gen(function* sorting() {
    const kept = yield* roomsNoted;
    const taken: string[] = [];
    for (const id of late) {
      const network = portalInfo(rooms[id]?.state?.events ?? [])?.network;
      const each = kept.late.get(id);
      if (!held.some((one) => one.network === network)) {
        taken.push(id);
      } else if (each !== undefined) {
        kept.late.set(id, { ...each, asked: false, network });
      }
    }
    return taken;
  });

export const takeBatch = (
  current: FollowedRecord,
  room: number,
  main:
    | { readonly answer: Synced; readonly late: ReadonlySet<string> }
    | undefined,
  retry: boolean,
  lineOf: (id: string) => number | undefined
) =>
  Effect.gen(function* taking() {
    const codes = new Set<typeof LookCode.Type>();
    const unchanged = {
      next: current,
      older: 0,
      taken: 0,
      retryAt: undefined,
      answers: new Map<string, Synced>(),
      late: [],
    };
    const read = yield* batches(current, main?.answer, retry).pipe(
      Effect.option
    );
    if (Option.isNone(read)) {
      codes.add("homeserver_unavailable");
      return { ...unchanged, codes };
    }
    // A long poll can outlive a forget or a new sign-in.
    // Swallowed on purpose: accounts_unread reports the failed read and none of the tokens move.
    const accounts = yield* keptLoginsByNetwork.pipe(Effect.option);
    if (Option.isNone(accounts)) {
      codes.add("accounts_unread");
      return { ...unchanged, codes };
    }
    const { byNetwork, limited, next } = read.value;
    if (limited.size > 0) {
      codes.add("cut_short");
      for (const network of limited) {
        if (accounts.value.byNetwork.has(network)) {
          yield* Effect.logWarning(
            `A ${networkName(network)} chat timeline was cut short. Older message events may have been lost. Check the chat history.`
          );
        }
      }
    }
    const held = [...read.value.retries];
    if (held.length > 0) {
      codes.add("homeserver_unavailable");
    }
    const chosen: Found[] = [];
    let older = 0;
    for (const [network, batch] of byNetwork) {
      const seen = yield* identify(
        network,
        batch.rooms,
        accounts.value,
        lineOf
      );
      if (seen === undefined) {
        codes.add("logins_unread");
        held.push({ network, since: batch.since });
        continue;
      }
      older += seen.older;
      const news = newsOf(current, seen.found);
      const space = room - chosen.length;
      if (news.length > space) {
        codes.add("full");
        held.push({ network, since: batch.since });
      }
      chosen.push(...news.slice(0, space));
    }
    const { retrySeconds } = yield* settings.get;
    const retryAt = (yield* Clock.currentTimeMillis) + retrySeconds * 1000;
    return {
      codes,
      retryAt,
      answers: read.value.answers,
      next: accept(current, chosen, next, [
        ...read.value.deferred,
        ...held.map((each) => ({ ...each, retry_at: retryAt })),
      ]),
      older,
      taken: chosen.length,
      late: yield* lateTaken(main?.late ?? new Set(), read.value.rooms, [
        ...(current.held ?? []),
        ...held,
      ]),
    };
  });
