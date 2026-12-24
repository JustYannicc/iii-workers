// Which weights in the proxy are the gateway's own, and which to write next. Pure: the record and the
// proxy's list in, a new record or a plan out. balance-apply.ts does the writing.
import type { RawEntry } from "./accounts.ts";
import type { AccountShare } from "./balance-contract.ts";
import { MIN_CHANGE } from "./balance-settings.ts";
import type { BalanceValues } from "./balance-settings.ts";
import type { AppliedRecord } from "./balance-store.ts";

export type Held = AppliedRecord["weights"][string];
export type HeldWeights = AppliedRecord["weights"];

/** What an account without a weight counts as in the proxy. */
export const DEFAULT_WEIGHT = 1;

export const weightOf = (entry: RawEntry) =>
  entry.weight === undefined ? null : Math.round(entry.weight);

export const entryOf = (entries: readonly RawEntry[], index: string) =>
  entries.find(({ auth_index }) => auth_index === index);

/** How long a write whose answer was lost can still arrive. */
const OPEN_MS = 60_000;

/** The weight the proxy had before the write under way. */
const priorOf = ({ before, written }: Held) => written ?? before;

/** Whether the weight the proxy has is the gateway's: its last, or either side of an open write. */
export const isOurs = (held: Held, current: number | null) =>
  held.next === undefined
    ? current === held.written
    : current === held.next || current === priorOf(held);

/** What became of a write under way; undefined when the gateway has written nothing after all. */
const settledOf = (
  held: Held,
  current: number | null,
  now: number
): Held | undefined => {
  const { before, kind, next, since = 0, written } = held;
  if (next === undefined) {
    return held;
  }
  if (current === next) {
    return { before, kind, written: next };
  }
  if (current !== priorOf(held)) {
    // Somebody else's by now, whichever of the two they changed.
    return { before, kind, written: next };
  }
  if (now - since < OPEN_MS) {
    return held;
  }
  return written === undefined ? undefined : { before, kind, written };
};

/** The record's weights with the writes closed that can be. An account not listed stays held. */
export const settled = (
  weights: HeldWeights,
  entries: readonly RawEntry[],
  now: number
) =>
  Object.fromEntries(
    Object.entries(weights).flatMap(([index, held]) => {
      const entry = entryOf(entries, index);
      const known =
        entry === undefined ? held : settledOf(held, weightOf(entry), now);
      return known === undefined ? [] : [[index, known] as const];
    })
  );

export interface WeightWrite {
  readonly entry: RawEntry;
  readonly from: number | null;
  readonly to: number;
}

/**
 * Which weights to write now, and whose the gateway leaves alone. Pure. 0 means never in the
 * proxy, so it is for the accounts a person set to skip and for no other, whatever a rule or a
 * reading says; and those keep it while they cool down.
 */
export const planWeights = (input: {
  readonly accounts: readonly AccountShare[];
  readonly entries: readonly RawEntry[];
  readonly held: HeldWeights;
  readonly settings: Pick<BalanceValues, "minChange" | "pins">;
}) => {
  const { minChange = MIN_CHANGE, pins } = input.settings;
  const writes: WeightWrite[] = [];
  const changedElsewhere: RawEntry[] = [];
  for (const { index, weight } of input.accounts) {
    const entry = entryOf(input.entries, index);
    if (entry === undefined || (entry.name ?? "") === "") {
      continue;
    }
    const from = weightOf(entry);
    const held = input.held[index];
    if (held !== undefined && !isOurs(held, from)) {
      changedElsewhere.push(entry);
      continue;
    }
    const to = pins[index] === "skip" ? 0 : Math.max(1, weight);
    const now = from ?? DEFAULT_WEIGHT;
    // Never and once in a while are different things, however close the numbers are.
    const crossesNever = (to === 0) !== (now === 0);
    if (crossesNever || Math.abs(to - now) >= minChange) {
      writes.push({ entry, from, to });
    }
  }
  return { changedElsewhere, writes };
};

/** The weights with these writes under way. */
export const reserved = (
  weights: HeldWeights,
  kind: string,
  writes: readonly WeightWrite[],
  now: number
): HeldWeights => ({
  ...weights,
  ...Object.fromEntries(
    writes.map(({ entry, from, to }) => {
      const held = weights[entry.auth_index];
      return [
        entry.auth_index,
        held === undefined
          ? { before: from, kind, next: to, since: now }
          : { ...held, next: to, since: now },
      ];
    })
  ),
});
