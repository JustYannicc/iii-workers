// What the worker knows of the rooms its bridges invite it into, held in memory and noted in iii's
// state before a room is joined. A restart, at whatever moment, then still knows from when a room
// that was joined late raises its messages, and since when a new chat whose invitation was refused
// at first has news. Room ids, sync tokens and times only.
import { Effect, Option, Schema } from "effect";
import { call } from "iii-effect";
import { stateGet, stateSet } from "iii-effect/state";

import type { Building } from "./building.ts";
import type { MachineEnvironment } from "./environment.ts";
import { Machine } from "./machine.ts";
import { SCOPE } from "./raising.ts";

export const ROOMS_KEY = "rooms";

const Noted = Schema.Struct({
  accepted: Schema.Record(
    Schema.String,
    Schema.Struct({
      before: Schema.Array(Schema.String),
      line: Schema.optionalKey(Schema.Finite),
    })
  ),
  /** The invitations not accepted yet; `from`: the token since which a new chat has news. */
  waiting: Schema.Record(
    Schema.String,
    Schema.Struct({ from: Schema.optionalKey(Schema.String) })
  ),
});

type AcceptedNote = (typeof Noted.Type)["accepted"][string];
type WaitingNote = (typeof Noted.Type)["waiting"][string];

export interface Profile {
  readonly avatar_url?: string;
  readonly displayname?: string;
}

/** An invitation into a room of one of the bridges. */
export interface Invitation {
  readonly network: string;
  /** The name and picture the bridge wrote for this account, kept in the answer to it. */
  readonly profile: Profile;
}

export interface Waiting extends Invitation {
  /**
   * The token since which everything in the room is new, for an invitation that came while the
   * worker was following; none for one that waited from before.
   */
  readonly from: string | undefined;
  readonly refusals: number;
  readonly retryAt: number;
}

/** A room this worker accepted. */
export interface Accepted {
  /** The sync tokens from before it was: in a sync since one of them, the whole room is new. */
  readonly before: ReadonlySet<string>;
  /** Messages sent earlier are not raised; none for a new chat. */
  readonly line: number | undefined;
}

/**
 * A new chat joined after its first look: what came since `from` is asked for until a look recorded
 * it, which one whose network is held cannot.
 */
export interface Late {
  /** Asked for already, by a look that found nothing of it or could not record what it found. */
  readonly asked: boolean;
  readonly from: string;
  /** Its network, where that is known: after a restart it is not, until the room is read. */
  readonly network: string | undefined;
}

export interface Rooms {
  readonly accepted: Map<string, Accepted>;
  readonly late: Map<string, Late>;
  /** Whether iii's state was read. */
  loaded: boolean;
  /** What a run before this one noted of invitations, until the homeserver says how they are. */
  readonly noted: Map<string, string | undefined>;
  /** The homeserver asked for a pause: nothing is accepted before then. */
  pausedUntil: number;
  /** Whether the invitations from before this process started were read. */
  read: boolean;
  stored: string;
  readonly waiting: Map<string, Waiting>;
}

/** Each machine's own, so two in one process never mix. */
const byMachine = new WeakMap<MachineEnvironment, Rooms>();

export const roomsNoted = Machine.pipe(
  Effect.map((machine) => {
    const kept: Rooms = byMachine.get(machine) ?? {
      accepted: new Map(),
      late: new Map(),
      loaded: false,
      noted: new Map(),
      pausedUntil: 0,
      read: false,
      stored: "",
      waiting: new Map(),
    };
    byMachine.set(machine, kept);
    return kept;
  })
);

/** Reads what an earlier run noted, once. While that fails, nothing is joined, taken or raised. */
export const loadRooms = Effect.gen(function* loading() {
  const kept = yield* roomsNoted;
  if (kept.loaded) {
    return kept;
  }
  const raw = yield* call(stateGet, { key: ROOMS_KEY, scope: SCOPE });
  const noted = Option.getOrUndefined(Schema.decodeUnknownOption(Noted)(raw));
  for (const [room, { before, line }] of Object.entries(
    noted?.accepted ?? {}
  )) {
    kept.accepted.set(room, { before: new Set(before), line });
  }
  for (const [room, { from }] of Object.entries(noted?.waiting ?? {})) {
    kept.noted.set(room, from);
  }
  kept.loaded = true;
  return kept;
});

/** Notes what is known now, when it changed. */
export const storeRooms = (kept: Rooms) =>
  Effect.gen(function* storing() {
    const waiting = new Map([
      ...kept.noted,
      ...[...kept.waiting].map(([room, { from }]) => [room, from] as const),
      ...[...kept.late].map(([room, { from }]) => [room, from] as const),
    ]);
    const value: typeof Noted.Type = {
      accepted: Object.fromEntries(
        [...kept.accepted].map(([room, { before, line }]) => {
          const each: Building<AcceptedNote> = { before: [...before] };
          if (line !== undefined) {
            each.line = line;
          }
          return [room, each];
        })
      ),
      waiting: Object.fromEntries(
        [...waiting].map(([room, from]) => {
          const each: Building<WaitingNote> = {};
          if (from !== undefined) {
            each.from = from;
          }
          return [room, each];
        })
      ),
    };
    const next = JSON.stringify(value);
    if (next === kept.stored || (kept.stored === "" && next === EMPTY)) {
      return;
    }
    yield* call(stateSet, { key: ROOMS_KEY, scope: SCOPE, value });
    kept.stored = next;
  });
const EMPTY = JSON.stringify({ accepted: {}, waiting: {} });

/**
 * Forgets the tokens a room was joined after once none of them is in use. The line of a room joined late stays, for history a bridge copies in later.
 */
export const forgetPassed = (kept: Rooms, tokens: readonly string[]) => {
  for (const [room, { before, line }] of kept.accepted) {
    const inUse = new Set(tokens.filter((token) => before.has(token)));
    if (inUse.size === 0 && line === undefined) {
      kept.accepted.delete(room);
    } else if (inUse.size < before.size) {
      kept.accepted.set(room, { before: inUse, line });
    }
  }
};
