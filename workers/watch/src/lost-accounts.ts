import { compactCapture, patternOf, relaid } from "./capture-format.ts";
import { accountKey } from "./capture-layout.ts";
import { minute } from "./page-quarters.ts";
import type { Reading } from "./readings.ts";

type Pattern = NonNullable<ReturnType<typeof patternOf>>;

const week = 10_080 * minute;
// An account may have worked while it could not be read. For no longer than
// the plan estimates the rest of any cycle.
const longestBlind = 3;

/** Minutes in a row without a usable reading of one account. */
interface Spell {
  readonly key: string;
  readonly provider: string;
  readonly account: string;
  readonly from: number;
  after: Reading | undefined;
  to: number;
  /** At least one of them says that it is signed out or held. */
  lost: boolean;
  /** How many in a row only say that it could not be read. */
  blind: number;
  longest: number;
}

const readIn = (row: Reading, key: string) =>
  patternOf(row)?.entries.some(
    ({ s }) => s.windows.length > 0 && accountKey(s) === key
  ) === true;

// The accounts without a usable reading, and whether they are signed out.
const missingIn = ({ entries }: Pattern) =>
  [...Map.groupBy(entries, ({ s }) => accountKey(s))].flatMap(
    ([key, slots]) => {
      const [slot] = slots;
      return slot && slots.every(({ s }) => s.windows.length === 0)
        ? [
            {
              account: slot.s.account,
              key,
              lost: slots.every(({ s }) => !s.connected && !s.unavailable),
              provider: slot.s.provider,
            },
          ]
        : [];
    }
  );

const spellsIn = (history: readonly Reading[]) => {
  const known = new Map<Pattern, ReturnType<typeof missingIn>>();
  const open = new Map<string, Spell>();
  const spells: Spell[] = [];
  for (const [index, row] of history.entries()) {
    const pattern = patternOf(row);
    // A failed capture says nothing about any account.
    if (!pattern || row.unavailable === true) {
      continue;
    }
    const missing = known.get(pattern) ?? missingIn(pattern);
    known.set(pattern, missing);
    for (const [key, spell] of open) {
      if (!missing.some((own) => own.key === key)) {
        open.delete(key);
        spell.after = readIn(row, key) ? row : undefined;
      }
    }
    for (const { lost, ...names } of missing) {
      const { key } = names;
      const spell = open.get(key) ?? {
        ...names,
        after: undefined,
        blind: 0,
        from: index,
        longest: 0,
        lost,
        to: index,
      };
      if (!open.has(key)) {
        open.set(key, spell);
        spells.push(spell);
      }
      spell.to = index + 1;
      spell.lost ||= lost;
      spell.blind = lost ? 0 : spell.blind + 1;
      spell.longest = Math.max(spell.longest, spell.blind);
    }
  }
  return spells.flatMap((spell) => {
    const { from, key, lost } = spell;
    const before = history.slice(0, from).findLast((row) => readIn(row, key));
    return lost ? [{ ...spell, before }] : [];
  });
};

type LostSpell = ReturnType<typeof spellsIn>[number];

// Reads one limit of an account from any minute that has it.
const meter = (bucket: string) => {
  const places = new Map<Pattern, number | undefined>();
  return (row: Reading | undefined) => {
    const source = row && compactCapture(row);
    if (!source) {
      return;
    }
    const { pattern, values } = source;
    if (!places.has(pattern)) {
      const [place] = pattern.entries.flatMap(({ s, offset }) =>
        s.windows.flatMap((w, i) =>
          w.bucket === bucket ? [offset + 2 + 4 * i] : []
        )
      );
      places.set(pattern, place);
    }
    const at = places.get(pattern);
    const [observedAt, remaining, , resetAt] =
      at === undefined ? [] : values.slice(at, at + 4);
    return observedAt === undefined ||
      remaining === undefined ||
      resetAt === undefined
      ? undefined
      : { observedAt, remaining, resetAt };
  };
};

interface Balance {
  readonly limit: number;
  /** Unset for a limit whose clock only runs with use. */
  readonly periodMs: number | undefined;
  observedAt: number;
  remaining: number;
  /** -1 without a date, as in a capture. */
  resetAt: number;
}

// Nothing is used, so a limit that refills stays whole.
const passTime = (w: Balance, at: number) => {
  if (w.resetAt !== -1 && w.resetAt <= at) {
    const { periodMs, resetAt } = w;
    w.observedAt = resetAt;
    w.remaining = w.limit;
    w.resetAt =
      periodMs === undefined
        ? -1
        : resetAt + periodMs * (1 + Math.floor((at - resetAt) / periodMs));
  }
};

// The time since the last reading, at the account's heaviest draw in a week.
// An average would miss an account that is lost in its busiest hour.
const unseen = (
  history: readonly Reading[],
  from: number,
  read: ReturnType<typeof meter>
) => {
  const at = history[from]?.at ?? 0;
  let heaviest = 0;
  let last: number | undefined;
  let later: ReturnType<typeof read>;
  for (let i = from - 1; i >= 0; i -= 1) {
    const row = history[i];
    const own = read(row);
    if (!row || row.at < at - week) {
      break;
    }
    if (own && later && later.observedAt > own.observedAt) {
      const drawn = own.remaining - later.remaining;
      heaviest = Math.max(
        heaviest,
        drawn / (later.observedAt - own.observedAt)
      );
    }
    last ??= own?.observedAt;
    later = own ?? later;
  }
  return Math.ceil(heaviest * (at - (last ?? at)));
};

type Term = Pattern["entries"][number]["s"]["windows"][number];

// The last known balance of one limit. Undefined where it does not lead to
// what the account shows on its return.
const balanceOf = (
  history: readonly Reading[],
  { provider, before, after, from }: LostSpell,
  { bucket, cadence, limit, periodMs, shared }: Term
): Balance | undefined => {
  const read = meter(bucket);
  const last = read(before);
  if (!last || shared || cadence !== "fixed" || limit === null) {
    return;
  }
  const clock = provider === "claude" ? undefined : (periodMs ?? undefined);
  const balance = { ...last, limit, periodMs: clock };
  const { remaining, resetAt } = last;
  let most = remaining;
  if (after) {
    const next = read(after);
    const end = { ...balance };
    passTime(end, after.at);
    const follows = end.resetAt === -1 || next?.resetAt === end.resetAt;
    if (!next || !follows || next.remaining > end.remaining) {
      return;
    }
    // In the same cycle, the return shows all that was used.
    most = next.resetAt === resetAt ? remaining - next.remaining : remaining;
  }
  // Without a date there is no cycle to charge. The week's limit has one.
  if (resetAt !== -1) {
    balance.remaining -= Math.min(most, unseen(history, from, read));
  }
  return balance;
};

const balancesOf = (history: readonly Reading[], spell: LostSpell) => {
  const { before, key, longest } = spell;
  if (!before || longest > longestBlind) {
    return;
  }
  const slots: Balance[][] = [];
  for (const { s } of patternOf(before)?.entries ?? []) {
    if (accountKey(s) === key) {
      const slot = s.windows.flatMap(
        (term) => balanceOf(history, spell, term) ?? []
      );
      if (slot.length < s.windows.length) {
        return;
      }
      slots.push(slot);
    }
  }
  return slots;
};

const unreadable = (row: Reading | undefined): Pattern | undefined => {
  const pattern = row && patternOf(row);
  return (
    pattern && {
      ...pattern,
      entries: pattern.entries.map(({ s, offset }) => ({
        offset,
        s: { ...s, unavailable: true },
      })),
    }
  );
};

// What stands in for an account during one spell.
const standIn = (history: readonly Reading[], spell: LostSpell) => {
  const { before, from } = spell;
  const slots = balancesOf(history, spell);
  // As old as the last answer was, or a cycle would end with a smaller
  // estimate than for an idle account. A bridged answer is older still.
  const seen = slots?.[0]?.[0]?.observedAt ?? 0;
  const age = Math.min(minute, (before?.at ?? 0) - seen);
  return {
    ...spell,
    followed: slots !== undefined,
    pattern: before && (slots ? patternOf(before) : unreadable(history[from])),
    values: (at: number) => {
      const values: number[] = [];
      for (const slot of slots ?? [[]]) {
        values.push(at - age, 0);
        for (const w of slot) {
          passTime(w, at);
          const observedAt = Math.max(at - age, w.observedAt);
          values.push(observedAt, w.remaining, 0, w.resetAt);
        }
      }
      return values;
    },
  };
};

/** An account that is signed out or held does nothing until it is back, so its
 * missing minutes are known. Plan with its last balance, unused. One whose
 * balances cannot be followed counts as not read, which gives a minimum. One
 * without any earlier reading has not joined the pool yet. */
export const restoreLost = (history: readonly Reading[]) => {
  const spells = spellsIn(history).map((spell) => standIn(history, spell));
  const out = (provider: string, joined: boolean) =>
    new Set(
      spells.flatMap((s) =>
        s.provider === provider &&
        s.to === history.length &&
        (joined ? s.followed : s.before === undefined)
          ? [s.account]
          : []
      )
    );
  const edges = new Set(spells.flatMap(({ from, to }) => [from, to]));
  let change: ReturnType<typeof relaid> | undefined;
  const restored = history.map((row, i) => {
    if (edges.has(i)) {
      const now = spells.filter(({ from, to }) => from <= i && i < to);
      change = now.length
        ? relaid(new Map(now.map((s) => [s.key, s.pattern])), (at) =>
            now.flatMap((s) => (s.pattern ? s.values(at) : []))
          )
        : undefined;
    }
    return change ? change(row) : row;
  });
  return {
    history: restored,
    /** Accounts that are out now, though the plan counts them. */
    lost: (provider: string) => out(provider, true),
    /** Accounts that were never signed in, which it leaves out. */
    waiting: (provider: string) => out(provider, false),
  };
};
