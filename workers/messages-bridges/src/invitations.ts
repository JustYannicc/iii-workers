// The invitations into the bridges' rooms, which this worker accepts by itself. A bridge makes a room
// for each chat and invites the worker's account; until that is accepted the homeserver gives the
// account neither the room's messages nor its bridge info, so the chat cannot be read. What is known
// of the rooms is in rooms-noted.ts.
//
// Only an invitation whose sender is the bot or a ghost of a bridge this worker is configured with,
// on its own homeserver, is accepted; it is the bot that invites, or a ghost for a change of the
// chat's members (mautrix-go v0.34.0 bridgev2/portal.go L4604 and L5304-5342). The homeserver writes the sender from the token the request
// came with, and each bridge's registration reserves those names for the bridge alone (mautrix-go
// v0.34.0 bridgev2/bridgeconfig/appservice.go L96-100, exclusive), so no other account can have one.
import { Clock, Duration, Effect, Option, Schema } from "effect";
import { EvlogLogger } from "iii-effect";

import type { MachineEnvironment } from "./environment.ts";
import { Machine } from "./machine.ts";
import { acceptInvitation, sync } from "./matrix.ts";
import type { Synced } from "./matrix.ts";
import { networkOf } from "./networks/index.ts";
import { botOf } from "./portals.ts";
import { storeRooms } from "./rooms-noted.ts";
import type { Invitation, Rooms, Waiting } from "./rooms-noted.ts";

/** How many invitations are accepted at the same time. */
const AT_ONCE = 4;
/** How many that waited from before are accepted in one look, so many of them are spread out. */
const EARLIER_PER_LOOK = 25;
/** How long accepting may hold a look up in all; the rest wait for the next one. */
const MOST_SECONDS = 10;
/** The wait after a first refusal, doubled after each further one up to the longest. */
const FIRST_WAIT_MS = 30_000;
const LONGEST_WAIT_MS = 3_600_000;

const OwnProfile = Schema.Struct({
  avatar_url: Schema.optionalKey(Schema.String),
  displayname: Schema.optionalKey(Schema.String),
});

const Invite = Schema.Struct({
  invite_state: Schema.Struct({ events: Schema.Array(Schema.Unknown) }),
});
const Stripped = Schema.Struct({
  content: Schema.Record(Schema.String, Schema.Unknown),
  sender: Schema.String,
  state_key: Schema.String,
  type: Schema.String,
});

const serverOf = (id: string) => id.slice(id.indexOf(":") + 1);

/** The network whose bridge an account belongs to (its bot or a ghost, on this homeserver), if any. */
const bridgeOfSender = (sender: string, machine: MachineEnvironment) =>
  serverOf(sender) === serverOf(machine.user)
    ? machine.bridges.find(
        ({ network }) =>
          botOf(network)(sender) ||
          sender.startsWith(`@${networkOf(network).ghost("")}`)
      )?.network
    : undefined;

/**
 * An invitation as a sync gives it, when it is one to accept: of one of the bridges, and into a room
 * that can hold messages. A space only groups rooms, so it is left alone. The bot's management room
 * cannot be told from a chat before it is joined, so it is accepted; it has no bridge info and is no
 * chat.
 */
const readInvitation = (
  events: readonly (typeof Stripped.Type)[],
  machine: MachineEnvironment
): Invitation | undefined => {
  const own = events.findLast(
    (each) =>
      each.type === "m.room.member" &&
      each.state_key === machine.user &&
      each.content.membership === "invite"
  );
  const network =
    own === undefined ? undefined : bridgeOfSender(own.sender, machine);
  const space = events.some(
    (each) => each.type === "m.room.create" && each.content.type === "m.space"
  );
  if (own === undefined || network === undefined || space) {
    return undefined;
  }
  return {
    network,
    profile: Option.getOrElse(
      Schema.decodeUnknownOption(OwnProfile)(own.content),
      () => ({})
    ),
  };
};

/** The bridges' invitations in a sync's answer, by room. */
export const invitationsIn = (answer: Synced, machine: MachineEnvironment) =>
  new Map(
    Object.entries(answer.rooms?.invite ?? {}).flatMap(([room, raw]) => {
      const events = Option.match(Schema.decodeUnknownOption(Invite)(raw), {
        onNone: () => [],
        onSome: ({ invite_state }) =>
          invite_state.events.flatMap((each) =>
            Option.toArray(Schema.decodeUnknownOption(Stripped)(each))
          ),
      });
      const found = readInvitation(events, machine);
      return found === undefined ? [] : [[room, found] as const];
    })
  );

/** A sync of every room with nothing of what is in them: what is left is the invitations. */
const nothingOfRooms = {
  account_data: { types: [] },
  presence: { types: [] },
  room: {
    account_data: { types: [] },
    ephemeral: { types: [] },
    state: { types: [] },
    timeline: { limit: 0, types: [] },
  },
};

/**
 * Takes in every invitation that waits now, however old, from a sync since no token. Which of them
 * nothing was known of.
 */
export const takeEvery = (kept: Rooms, answer: Synced) =>
  Effect.gen(function* taking() {
    const now = invitationsIn(answer, yield* Machine);
    const unknown = new Set<string>();
    for (const room of kept.waiting.keys()) {
      if (!now.has(room)) {
        kept.waiting.delete(room);
      }
    }
    for (const [room, each] of now) {
      if (!kept.waiting.has(room)) {
        if (!kept.noted.has(room)) {
          unknown.add(room);
        }
        kept.waiting.set(room, {
          ...each,
          from: kept.noted.get(room),
          refusals: 0,
          retryAt: 0,
        });
        kept.noted.delete(room);
      }
    }
    // Noted as waiting and not invited any more: a new chat that was joined just before the worker
    // stopped, or one taken back, which asking for it tells.
    for (const [room, from] of kept.noted) {
      if (from !== undefined) {
        kept.late.set(room, { asked: false, from, network: undefined });
      }
    }
    kept.noted.clear();
    kept.read = true;
    return unknown;
  });

/** Reads every invitation that waits now: a sync since a token gives only newer ones. */
export const readEarlier = (kept: Rooms) =>
  sync({ filter: nothingOfRooms, seconds: 0, since: undefined }).pipe(
    Effect.flatMap((answer) => takeEvery(kept, answer))
  );

/** Where a look is: its own token, and the networks held back, which it takes nothing of. */
interface Position {
  readonly held: ReadonlySet<string>;
  readonly since: string | undefined;
}

/**
 * Whether a new chat joined now has to be asked for by itself. A look from the token its invitation
 * came after gives all of it, unless its network is held: a held look that runs beside this one may
 * have its answer already, without the room and with a token past the first message.
 */
const isLate = (from: string, network: string | undefined, look: Position) =>
  from !== look.since || (network !== undefined && look.held.has(network));

/** Takes in the rooms that wait no longer: joined, taken back, or the account was removed. */
const settle = (kept: Rooms, answer: Synced, look: Position) => {
  for (const room of Object.keys(answer.rooms?.join ?? {})) {
    // Joined by a request whose answer was lost.
    const invited = kept.waiting.get(room);
    const from = invited?.from ?? kept.noted.get(room);
    if (from !== undefined && isLate(from, invited?.network, look)) {
      kept.late.set(room, { asked: false, from, network: invited?.network });
    }
    kept.waiting.delete(room);
    kept.noted.delete(room);
  }
  for (const room of Object.keys(answer.rooms?.leave ?? {})) {
    for (const known of [kept.waiting, kept.noted, kept.accepted, kept.late]) {
      known.delete(room);
    }
  }
};

/**
 * Takes in what a sync since the look's token says: the rooms that wait no longer, and the ones
 * invited into since then, which are new chats. One that already waited from before stays that, since
 * a bridge may invite again; `unknown` are those only just read, beside this very sync.
 */
export const takeIn = (
  kept: Rooms,
  answer: Synced,
  look: Position & { readonly since: string },
  unknown: ReadonlySet<string>
) =>
  Effect.gen(function* taking() {
    settle(kept, answer, look);
    for (const [room, each] of invitationsIn(answer, yield* Machine)) {
      const known = unknown.has(room) ? undefined : kept.waiting.get(room);
      kept.waiting.set(room, {
        ...each,
        from: known === undefined ? look.since : known.from,
        // The same token asked again gives the same invitation: a refused one keeps its wait.
        refusals: known?.refusals ?? 0,
        retryAt: known?.retryAt ?? 0,
      });
    }
  });

/** The rooms whose invitation may be tried now. */
const due = (kept: Rooms, now: number) =>
  now < kept.pausedUntil
    ? []
    : [...kept.waiting].filter(([, each]) => each.retryAt <= now);

/** Whether an invitation may be tried now, so a look has something to do besides waiting. */
export const anyDue = (kept: Rooms) =>
  Clock.currentTimeMillis.pipe(Effect.map((now) => due(kept, now).length > 0));

/** What a join that failed says: http.ts keeps the status, and the wait a server asked for. */
interface NotAccepted {
  readonly _tag: string;
  readonly retryAfterMs?: number | undefined;
  readonly status?: number | undefined;
}

/**
 * How long a refusal asks to leave the homeserver alone, for every invitation: what it said, or the
 * first wait when it limits requests without saying or did not answer at all. A refusal of the one
 * room asks for none.
 */
const pauseOf = ({ retryAfterMs, status }: NotAccepted) => {
  if (retryAfterMs !== undefined) {
    return Math.min(Math.max(retryAfterMs, 0), LONGEST_WAIT_MS);
  }
  return status === undefined || status === 429 ? FIRST_WAIT_MS : 0;
};

const accept = (kept: Rooms, room: string, invited: Waiting, look: Position) =>
  Effect.gen(function* accepting() {
    const { user } = yield* Machine;
    const now = yield* Clock.currentTimeMillis;
    if (now < kept.pausedUntil) {
      return "left" as const;
    }
    return yield* acceptInvitation(
      room,
      user,
      invited.network,
      invited.profile
    ).pipe(
      Effect.match({
        onFailure: (failure) => {
          const asked = pauseOf(failure);
          const wait = Math.min(
            FIRST_WAIT_MS * 2 ** invited.refusals,
            LONGEST_WAIT_MS
          );
          kept.pausedUntil = Math.max(kept.pausedUntil, now + asked);
          kept.waiting.set(room, {
            ...invited,
            refusals: invited.refusals + 1,
            retryAt: now + Math.max(asked, wait),
          });
          return "refused" as const;
        },
        onSuccess: () => {
          kept.waiting.delete(room);
          if (
            invited.from !== undefined &&
            isLate(invited.from, invited.network, look)
          ) {
            kept.late.set(room, {
              asked: false,
              from: invited.from,
              network: invited.network,
            });
          }
          return "accepted" as const;
        },
      })
    );
  });

/**
 * Accepts the invitations that are due, a few at a time: every new chat's first, then up to `most`
 * that waited from before. One that is refused waits longer each time and holds up no other.
 * `tokens` are the sync tokens in use, the record's first, all from before, and `held` the networks
 * held back. What is known of the rooms is noted in iii's state first; while that fails, nothing is
 * joined. Whether any was tried, since one whose answer was lost may have been accepted; the look's
 * wide event carries the counts, never a room.
 */
export const acceptDue = (
  kept: Rooms,
  given: {
    readonly held: ReadonlySet<string>;
    readonly most?: number;
    readonly tokens: readonly string[];
  }
) =>
  Effect.gen(function* accepting() {
    const now = yield* Clock.currentTimeMillis;
    const every = due(kept, now);
    const chosen = [
      ...every.filter(([, { from }]) => from !== undefined),
      ...every
        .filter(([, { from }]) => from === undefined)
        .slice(0, given.most ?? EARLIER_PER_LOOK),
    ];
    for (const [room, { from }] of chosen) {
      kept.accepted.set(room, {
        before: new Set(given.tokens),
        line: from === undefined ? now : undefined,
      });
    }
    yield* storeRooms(kept);
    if (chosen.length === 0 && kept.waiting.size === 0) {
      return false;
    }
    const counts = { accepted: 0, left: 0, refused: 0 };
    const look = { held: given.held, since: given.tokens[0] };
    yield* Effect.forEach(
      chosen,
      ([room, invited]) =>
        accept(kept, room, invited, look).pipe(
          Effect.map((ended) => {
            counts[ended] += 1;
            return ended;
          })
        ),
      { concurrency: AT_ONCE, discard: true }
    ).pipe(Effect.timeoutOption(Duration.seconds(MOST_SECONDS)));
    if (counts.refused > 0) {
      yield* Effect.logWarning(
        `${counts.refused} chats cannot be read yet: the homeserver did not let this worker accept the bridge's invitation. It is tried again.`
      );
    }
    const log = yield* EvlogLogger;
    log.set({
      bridges: {
        invitations_accepted: counts.accepted,
        invitations_refused: counts.refused,
        invitations_waiting: kept.waiting.size,
      },
    });
    return chosen.length > 0;
  });
