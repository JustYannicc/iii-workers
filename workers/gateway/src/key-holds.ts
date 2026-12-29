// The Gateway keeps a key to the wait it was given. Without that, a program that
// asks again at once fills its places the moment one is refused, and the writer
// never catches up. Only the writer's word starts this, and only its word that
// the key's owner asked for too much: a full pool is not that person's doing.
const mostMs = 5000;
// How many get in at first after a wait. Each one that is served makes room for
// one more, so that somebody who stopped asking too much soon notices nothing.
const few = 8;
// The number of refusals waits for the key's next request, but not for ever.
const keptMs = 60_000;

interface Hold {
  readonly until: number;
  room: number;
  refused: number;
}

/** By a key's digest, as the share knows it. */
export const keyHolds = () => {
  const holds = new Map<string, Hold>();
  return {
    /** Whether this key has to wait, with so many of its requests on their way. */
    refuses: (id: string, open: number) => {
      const hold = holds.get(id);
      if (!hold || (performance.now() >= hold.until && open < hold.room)) {
        return false;
      }
      hold.refused += 1;
      return true;
    },
    /** How many it refused since it last let this key in. */
    taken: (id: string) => {
      const hold = holds.get(id);
      const refused = hold?.refused ?? 0;
      if (hold) {
        hold.refused = 0;
      }
      return refused;
    },
    /** From the writer's answer on. What comes meanwhile prolongs nothing. */
    begin: (id: string, seconds: number) => {
      const now = performance.now();
      const before = holds.get(id);
      if (before && now < before.until) {
        return;
      }
      const ms = Math.min(mostMs, Math.max(0, seconds * 1000));
      const hold: Hold = {
        until: now + ms,
        room: few,
        refused: before?.refused ?? 0,
      };
      holds.set(id, hold);
      setTimeout(() => {
        if (holds.get(id) === hold) {
          holds.delete(id);
        }
      }, ms + keptMs).unref();
    },
    served: (id: string) => {
      const hold = holds.get(id);
      if (hold && performance.now() >= hold.until) {
        hold.room += 1;
      }
    },
  };
};
