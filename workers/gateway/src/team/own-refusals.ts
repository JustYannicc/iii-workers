// Refusals because one person asked for too much at once. They say nothing about
// a provider or the pool, so they are no usage: they are only counted, and a
// restart forgets them. Which key it was is for the operator's private report
// alone, under the name that lists and revokes a key. Everything else gets `total`.
const keptMs = 3_600_000;
const most = 64;

export interface OwnRefusal {
  readonly credential: string;
  readonly count: number;
  /** When this began, and the last one. */
  readonly since: number;
  readonly at: number;
}

export const ownRefusals = () => {
  const rows = new Map<string, OwnRefusal>();
  let total = 0;
  const prune = (now: number) => {
    for (const [credential, { at }] of rows) {
      if (now - at > keptMs) {
        rows.delete(credential);
      }
    }
  };
  return {
    /** Without a key if Access has not said yet whose it is. */
    record: (credential?: string, times = 1) => {
      total += times;
      if (credential === undefined) {
        return;
      }
      const at = Date.now();
      prune(at);
      const before = rows.get(credential);
      // The one refused last stands last, so the first is the one to drop.
      rows.delete(credential);
      rows.set(credential, {
        credential,
        count: (before?.count ?? 0) + times,
        since: before?.since ?? at,
        at,
      });
      const [oldest] = rows.keys();
      if (rows.size > most && oldest !== undefined) {
        rows.delete(oldest);
      }
    },
    total: () => total,
    /** For the private report on the host only. The most refused comes first. */
    rows: (): readonly OwnRefusal[] => {
      prune(Date.now());
      return [...rows.values()].toSorted((x, y) => y.count - x.count);
    },
  };
};
export type OwnRefusals = ReturnType<typeof ownRefusals>;
