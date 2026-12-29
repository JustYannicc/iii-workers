// The Gateway keeps a key out for a moment when it floods the writer. A program
// that asks again at once fills its places the moment one is refused, and the
// writer never catches up. Only the writer's word counts, and only its word that
// the key's owner asked for too much: a full pool is not that person's doing.
//
// Somebody who runs a few agents more than they may is refused now and then too,
// and gets the next free place. That is no flood, and nothing here may cost them
// any of their places.
const holdMs = 5000;
const windowMs = 5000;
// A pool promises to bear ten new requests a second. Here the refusals of one
// key alone reach that.
const flood = 50;
// After a flood this many get in at first. Each one that is served makes room
// for one more, and so many refusals start the next wait: this key just did it.
const few = 8;
// After that the key has everything back, and its last refusals are forgotten.
const keptMs = 60_000;

interface Key {
  /** When the writer refused it lately, the oldest first. */
  times: number[];
  /** Its last wait ended or ends here. */
  until?: number;
  room: number;
  refused: number;
  ends?: NodeJS.Timeout;
}

/** By a key's digest, as the share knows it. */
export const keyHolds = () => {
  const keys = new Map<string, Key>();
  const forget = (id: string, key: Key) => {
    clearTimeout(key.ends);
    key.ends = setTimeout(() => {
      keys.delete(id);
    }, keptMs).unref();
  };
  return {
    /** Whether this key has to wait, with so many of its requests on their way. */
    refuses: (id: string, open: number) => {
      const key = keys.get(id);
      if (
        key?.until === undefined ||
        (performance.now() >= key.until && open < key.room)
      ) {
        return false;
      }
      key.refused += 1;
      return true;
    },
    /** How many it refused since it last let this key in. */
    taken: (id: string) => {
      const key = keys.get(id);
      const refused = key?.refused ?? 0;
      if (key) {
        key.refused = 0;
      }
      return refused;
    },
    /** The writer refused one because the key's owner asked for too much. What
     * was on its way when a wait began prolongs nothing. */
    refused: (id: string) => {
      const now = performance.now();
      const key = keys.get(id) ?? { refused: 0, room: few, times: [] };
      if (key.until !== undefined && now < key.until) {
        return;
      }
      keys.set(id, key);
      key.times = key.times.filter((at) => now - at < windowMs);
      key.times.push(now);
      if (key.times.length >= (key.until === undefined ? flood : few)) {
        key.until = now + holdMs;
        key.room = few;
        key.times = [];
      }
      forget(id, key);
    },
    served: (id: string) => {
      const key = keys.get(id);
      if (key?.until !== undefined && performance.now() >= key.until) {
        key.room += 1;
      }
    },
  };
};
