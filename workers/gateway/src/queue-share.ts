// The queue's turns are fair, its places are not: one program that sends
// hundreds of requests at once could take all of them, and everybody else would
// be refused. So a person may hold at most twice as many places as are free, and
// the last eighth is only for people who have nothing waiting yet. Alone that is
// more than half of the queue, and the more others wait the less it is. Somebody
// who has nothing waiting is never refused here.
//
// The Gateway asks this before it connects to the writer, since each connection
// costs both sides a check of who is there. It knows only keys. The writer asks
// it again and counts all keys of one person together.
import { createHmac, randomBytes } from "node:crypto";
import type { IncomingMessage } from "node:http";

import { keyHolds } from "./key-holds.ts";

/** How many requests wait for an account at most, all people together. */
export const queuePlaces = 128;

/** What both answer. The first places come free as the oldest requests get their
 * turn or give up, which takes five seconds. */
export const tooMany = {
  status: 429,
  code: "rate_limited",
  retryAfterSeconds: 5,
} as const;

/** How many requests with this key the Gateway refused since the last one it let
 * through. It drops every header of this kind that a caller sends. */
export const refusedHeader = "x-pool-refused";
/** On the writer's refusal: the key's owner asked for too much, and how many
 * seconds to wait. A full pool never says this. The Gateway does not pass it on. */
export const ownLimitHeader = "x-pool-own-limit";
const most = 100_000;
export const refusedBefore = ({ headers }: IncomingMessage) => {
  const count = Number(headers[refusedHeader] ?? 0);
  return Number.isSafeInteger(count) && count > 0 ? Math.min(count, most) : 0;
};

const perFree = 2;

interface Person {
  caller?: string;
  open: number;
  queued: number;
}
interface Key {
  open: number;
  refused: number;
  credential?: string;
  person: Person;
}

/** One request on its way to its turn. */
export interface Visit {
  /** How many of this key were refused here since the last one let in. */
  readonly refused: number;
  /** Whose key it is, once Access has answered. Without that each key counts as
   * a person of its own. */
  readonly known: (who: {
    readonly caller: string;
    readonly credential: string;
  }) => void;
  /** The writer refused this one because its owner asked for too much. */
  readonly hold: (seconds: number) => void;
  /** It was let through. */
  readonly served: () => void;
  /** Takes a place in the queue, or false if this person has too many. */
  readonly wait: () => boolean;
  /** Its turn is over, or it never comes. Only the first call counts. */
  readonly leave: () => void;
}

export interface QueueShare {
  /** Undefined if whoever holds this key already has too many requests here.
   * Asks nobody. */
  readonly arrive: (key: string) => Visit | undefined;
}

export const queueShare = (
  places: number,
  onRefusal?: (credential: string | undefined) => void
): QueueShare => {
  // Keys are kept only while their requests are here, and never readable.
  const secret = randomBytes(32);
  const keys = new Map<string, Key>();
  const persons = new Map<string, Person>();
  const holds = keyHolds();
  const shared = places - Math.floor(places / 8);
  let queued = 0;
  const tooManyOf = (own: number) =>
    own > 0 && own >= perFree * (shared - queued);
  return {
    arrive: (text) => {
      const id = createHmac("sha256", secret).update(text).digest("base64");
      const key: Key = keys.get(id) ?? {
        open: 0,
        refused: 0,
        person: { open: 0, queued: 0 },
      };
      if (holds.refuses(id, key.open)) {
        onRefusal?.(key.credential);
        return;
      }
      if (tooManyOf(key.person.open)) {
        key.refused += 1;
        onRefusal?.(key.credential);
        return;
      }
      keys.set(id, key);
      const refused = key.refused + holds.taken(id);
      key.refused = 0;
      key.open += 1;
      key.person.open += 1;
      let waiting = false;
      let left = false;
      return {
        refused,
        hold: (seconds) => {
          holds.begin(id, seconds);
        },
        served: () => {
          holds.served(id);
        },
        known: ({ caller, credential }) => {
          if (key.credential !== undefined || left) {
            return;
          }
          key.credential = credential;
          // One person can have several keys. Their requests count together. No
          // request of a key waits before the key is known.
          const person = persons.get(caller);
          if (person) {
            person.open += key.open;
            key.person = person;
          } else {
            key.person.caller = caller;
            persons.set(caller, key.person);
          }
        },
        wait: () => {
          if (left || waiting) {
            return true;
          }
          if (tooManyOf(key.person.queued)) {
            onRefusal?.(key.credential);
            return false;
          }
          waiting = true;
          key.person.queued += 1;
          queued += 1;
          return true;
        },
        leave: () => {
          if (left) {
            return;
          }
          left = true;
          const { person } = key;
          key.open -= 1;
          person.open -= 1;
          if (waiting) {
            person.queued -= 1;
            queued -= 1;
          }
          if (person.open === 0 && person.caller !== undefined) {
            persons.delete(person.caller);
          }
          if (key.open === 0) {
            keys.delete(id);
          }
        },
      };
    },
  };
};
