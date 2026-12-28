import { patternOf, statesIn, withWaiting } from "./capture-format.ts";
import type { RouteState } from "./capture-format.ts";
import type { WaitMark } from "./capture-layout.ts";
import type { Reading } from "./readings.ts";

const day = 86_400_000;

interface Account {
  readonly read: boolean;
  /** It takes no new request, although it is connected and was read. */
  readonly waits: boolean;
  /** The models it can't serve while it serves others. */
  readonly refused: ReadonlySet<string>;
}

const refuses = (state: RouteState) =>
  state.billing === "quota" &&
  state.connected &&
  !state.healthy &&
  state.unavailable !== true &&
  state.hold === undefined;

const accountsOf = (row: Reading, providers: readonly string[]) =>
  new Map(
    [
      ...Map.groupBy(
        statesIn(row).filter((s) => providers.includes(s.provider)),
        (s) => s.key
      ),
    ].map(([key, own]): [string, Account] => {
      const read = own.some((s) => s.read);
      const waits = read && own.every(refuses);
      const refused = waits ? [] : own.filter((s) => !s.healthy);
      return [
        key,
        { read, refused: new Set(refused.map((s) => s.model)), waits },
      ];
    })
  );

const hasRoom = (row: Reading, key: string) => {
  const own = statesIn(row).findIndex((s) => s.key === key);
  return (
    row.routes[own]?.windows.every(
      (w) => w.limit === null || w.remaining - w.reserved >= w.limit / 100
    ) === true
  );
};

/** After a refusal an account takes no new request for a while. The capture
 * stores that as not healthy, although its use and its limits are read as
 * always. The plan needs both, so here it counts as healthy and carries a mark.
 *
 * In the newest minute it only counts if that is a matter of hours. One that
 * took nothing for a whole day although every limit had room keeps `healthy:
 * false`, since the pool can't rely on it. A day is a guess. An empty limit
 * explains a wait of any length. */
export const markWaiting = (
  providers: readonly string[],
  rows: readonly Reading[]
): readonly Reading[] => {
  // A month of minutes repeats a few layouts, and they already say it.
  const known = new Map<object, ReadonlyMap<string, Account>>();
  const accountsIn = (row: Reading) => {
    const layout = patternOf(row) ?? row;
    const accounts = known.get(layout) ?? accountsOf(row, providers);
    known.set(layout, accounts);
    return accounts;
  };
  const newest = rows.at(-1);
  const tookNothing = (key: string) => {
    const since = rows.findLastIndex((row) => {
      const own = accountsIn(row).get(key);
      return own?.read === true && !(own.waits && hasRoom(row, key));
    });
    const first = rows[since + 1];
    return newest !== undefined && first && newest.at - first.at >= day;
  };
  // A provider can refuse one model for good. While the account waits nothing
  // shows that, so the last minute in which it served tells, or the next one.
  const refused = new Map<string, ReadonlySet<string>>();
  const refusedBy = (key: string, from: number) => {
    const before = refused.get(key);
    if (before) {
      return before;
    }
    const next = rows
      .slice(from)
      .map((row) => accountsIn(row).get(key))
      .find((own) => own?.read === true && !own.waits);
    const models = next?.refused ?? new Set<string>();
    refused.set(key, models);
    return models;
  };
  const mark = withWaiting();
  return rows.map((row, i) => {
    const marks = new Map<string, WaitMark>();
    for (const [key, own] of accountsIn(row)) {
      if (own.waits) {
        marks.set(key, {
          refused: refusedBy(key, i),
          serves: row !== newest || tookNothing(key) !== true,
        });
      } else if (own.read) {
        refused.set(key, own.refused);
      }
    }
    return marks.size === 0 ? row : mark(row, marks);
  });
};
