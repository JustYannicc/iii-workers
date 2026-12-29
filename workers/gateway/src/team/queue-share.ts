// The queue's turns are fair, its places are not: one program that sends
// hundreds of requests at once could take all of them, and everybody else would
// be refused. So a person may hold at most twice as many places as are free, and
// the last eighth is only for people who have nothing waiting yet. Alone that is
// more than half of the queue, and the more others wait the less it is. Somebody
// who has nothing waiting is never refused here.
import { createHmac, randomBytes } from "node:crypto";

import type { OwnRefusals } from "./own-refusals.ts";

const perFree = 2;

interface Person {
  readonly caller: string;
  open: number;
  queued: number;
}
interface Key {
  open: number;
  known?: { readonly credential: string; readonly person: Person };
}

/** One request on its way to its turn. */
export interface Visit {
  /** Whose key it is, as soon as Access has answered. */
  readonly known: (who: {
    readonly caller: string;
    readonly credential: string;
  }) => void;
  /** Takes a place in the queue, or false if this person has too many. */
  readonly wait: () => boolean;
  /** Its turn is over, or it never comes. Only the first call counts. */
  readonly leave: () => void;
}

export interface QueueShare {
  /** Undefined if whoever holds this key already has too many requests here.
   * Asks nobody, so a refusal costs next to nothing. */
  readonly arrive: (key: string) => Visit | undefined;
}

export const queueShare = (
  places: number,
  refusals: Pick<OwnRefusals, "record">
): QueueShare => {
  // Keys are kept only while their requests are here, and never readable.
  const secret = randomBytes(32);
  const keys = new Map<string, Key>();
  const persons = new Map<string, Person>();
  const shared = places - Math.floor(places / 8);
  let queued = 0;
  const tooMany = (own: number) =>
    own > 0 && own >= perFree * (shared - queued);
  return {
    arrive: (text) => {
      const id = createHmac("sha256", secret).update(text).digest("base64");
      const key: Key = keys.get(id) ?? { open: 0 };
      if (tooMany(key.known?.person.open ?? key.open)) {
        refusals.record(key.known?.credential);
        return;
      }
      keys.set(id, key);
      key.open += 1;
      if (key.known) {
        key.known.person.open += 1;
      }
      let waiting = false;
      let left = false;
      return {
        known: ({ caller, credential }) => {
          if (key.known || left) {
            return;
          }
          // One person can have several keys. Their requests count together.
          const person = persons.get(caller) ?? { caller, open: 0, queued: 0 };
          persons.set(caller, person);
          person.open += key.open;
          key.known = { credential, person };
        },
        wait: () => {
          const { known } = key;
          if (!known || left || waiting) {
            return true;
          }
          if (tooMany(known.person.queued)) {
            refusals.record(known.credential);
            return false;
          }
          waiting = true;
          known.person.queued += 1;
          queued += 1;
          return true;
        },
        leave: () => {
          if (left) {
            return;
          }
          left = true;
          key.open -= 1;
          if (key.known) {
            const { person } = key.known;
            person.open -= 1;
            if (waiting) {
              person.queued -= 1;
              queued -= 1;
            }
            if (person.open === 0) {
              persons.delete(person.caller);
            }
          }
          if (key.open === 0) {
            keys.delete(id);
          }
        },
      };
    },
  };
};
