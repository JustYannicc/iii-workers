import { RESET_LEAD_MS } from "pool-routing/claude-windows";

import { patternOf, relaid } from "./capture-format.ts";
import { accountKey } from "./capture-layout.ts";
import {
  balanceOf,
  heaviestDraws,
  lastLead,
  valuesAt,
  week,
} from "./lost-balance.ts";
import type { Balance } from "./lost-balance.ts";
import { minute } from "./page-quarters.ts";
import type { Reading, RouteReading, WindowReading } from "./readings.ts";

type Pattern = NonNullable<ReturnType<typeof patternOf>>;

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
  /** The first minute that says so. Unread ones before it may hide use. */
  said: number;
  /** At least one of them says that it is signed out or held. */
  lost: boolean;
  /** How many in a row only say that it could not be read. */
  blind: number;
  longest: number;
}

const slotsOf = (row: Reading | undefined, key: string) =>
  (row && patternOf(row)?.entries.filter(({ s }) => accountKey(s) === key)) ??
  [];
const readIn = (row: Reading, key: string) =>
  slotsOf(row, key).some(({ s }) => s.windows.length > 0);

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

// Nobody may see from the page that somebody had just started when an account
// was lost. Its last minutes count as unseen, whatever they show.
const hidden = 3 * minute;
// Use before a refill needs as many minutes before it, since all of it in one
// could be more than an account takes. And planning cannot date Codex use in a
// minute in which any other account refills.
const refillsBy = (row: Reading, { key, provider }: Spell, at: number) =>
  row.routes.some((r) => {
    const own = accountKey(r) === key;
    return (
      (own || (r.provider === provider && provider !== "claude")) &&
      r.windows.some(
        ({ resetAt }) =>
          resetAt !== null &&
          (own
            ? resetAt <= row.at + hidden + lastLead
            : resetAt <= at && resetAt > row.at)
      )
    );
  });
const lastReadings = (history: readonly Reading[], spell: Spell) => {
  const { from, key, said } = spell;
  const lostAt = history[said]?.at ?? 0;
  // A start just before unread minutes stays hidden as well.
  const shownUntil = (history[from]?.at ?? 0) - hidden;
  let start = from;
  let before: Reading | undefined;
  for (let i = from - 1; i >= 0; i -= 1) {
    const row = history[i];
    if (
      before &&
      before.at <= shownUntil &&
      !refillsBy(before, spell, history[start]?.at ?? 0)
    ) {
      break;
    }
    if (row && readIn(row, key)) {
      start = i + 1;
      before = row;
    } else if (before && row?.unavailable !== true) {
      break;
    }
  }
  return { before, lostAt, start };
};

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
    for (const { lost, ...account } of missing) {
      const { key } = account;
      const spell = open.get(key) ?? {
        ...account,
        after: undefined,
        blind: 0,
        from: index,
        longest: 0,
        lost,
        said: index,
        to: index,
      };
      if (!open.has(key)) {
        open.set(key, spell);
        spells.push(spell);
      }
      spell.to = index + 1;
      spell.said = spell.lost ? spell.said : index;
      spell.lost ||= lost;
      spell.blind = lost ? 0 : spell.blind + 1;
      spell.longest = Math.max(spell.longest, spell.blind);
    }
  }
  return spells.flatMap((spell) => {
    const { key, lost } = spell;
    const last = lost ? lastReadings(history, spell) : undefined;
    const earlier = history.slice(0, last?.start);
    // It does nothing now, so a refusal in its last minute says nothing.
    const well = earlier.findLast(
      (row) => readIn(row, key) && slotsOf(row, key).every(({ s }) => s.healthy)
    );
    return last ? [{ ...spell, ...last, donor: well ?? last.before }] : [];
  });
};

type LostSpell = ReturnType<typeof spellsIn>[number];

/** What a plan assumes about the minutes before a loss that count as unseen. */
interface Assumed {
  /** Somebody had just begun on each account without a running limit. */
  readonly begun?: boolean;
  /** It was used at the pool's heaviest rate. */
  readonly estimated?: boolean;
}

/** Use that the plan cannot date to one week, or that may never have been. */
export interface Doubt {
  readonly provider: string;
  readonly from: number;
  readonly to: number;
  readonly used: number;
  /** No reading of the plan holds it. */
  readonly missing?: boolean;
  /** The account's return shows that it was used. */
  readonly certain: boolean;
}

// The clock of a Claude week runs from its first use, and the plan places work
// by it. After a refill just before the loss, that use may be unseen. Where the
// last minutes show it, the page must not tell.
const weekUnclear = (
  windows: Iterable<WindowReading>,
  { lostAt, provider }: LostSpell
) =>
  provider === "claude" &&
  [...windows].some(
    (w) =>
      w.periodMs === week &&
      w.resetAt !== null &&
      w.resetAt - RESET_LEAD_MS <= lostAt
  );

const balancesOf = (
  history: readonly Reading[],
  spell: LostSpell,
  spells: readonly LostSpell[],
  { begun = true, estimated = true }: Assumed
) => {
  const { account, after, before, donor, key, longest, provider } = spell;
  if (!before || longest > longestBlind) {
    return;
  }
  const last = new Map(
    before.routes.flatMap((r) =>
      r.account === account ? r.windows.map((w) => [w.bucket, w] as const) : []
    )
  );
  if (weekUnclear(last.values(), spell)) {
    return;
  }
  const drawOf = estimated ? heaviestDraws(history, spell, spells) : undefined;
  const doubts: Doubt[] = [];
  const slots: Balance[][] = [];
  for (const { s } of slotsOf(donor, key)) {
    const slot: Balance[] = [];
    for (const { bucket, claudeWindow = "seven_day", periodMs } of s.windows) {
      const w = last.get(bucket);
      const own = w && balanceOf(history, spell, w, drawOf?.(w), begun);
      if (!own) {
        return;
      }
      slot.push(own.balance);
      const { balance, beyond, certain, shown, used } = own;
      if (claudeWindow === "seven_day" && periodMs === week) {
        const { lostAt } = spell;
        const back = after?.at ?? lostAt;
        const to = certain ? back : lostAt;
        const old = { certain, from: before.at, provider, to, used };
        const late = {
          certain: shown,
          from: balance.resetAt ?? lostAt,
          missing: !shown,
          provider,
          to: shown ? back : lostAt,
          used: beyond,
        };
        doubts.push(...[old, late].filter((doubt) => doubt.used > 0));
      }
    }
    slots.push(slot);
  }
  return { doubts, slots };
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

type Kind = "lost" | "unread" | "waiting";

// What stands in for an account during one spell.
const standIn = (
  history: readonly Reading[],
  spell: LostSpell,
  spells: readonly LostSpell[],
  assumed: Assumed
) => {
  const { before, donor, from, key, provider, start } = spell;
  const waits = (route: RouteReading) =>
    spells.some(
      (own) =>
        !own.before &&
        own.to === history.length &&
        own.key === accountKey(route)
    );
  // With nobody left in the plan, the page would not name the provider at all.
  const others = history
    .at(-1)
    ?.routes.some((r) => r.provider === provider && !waits(r));
  const joins = !before && others === true;
  const known = balancesOf(history, spell, spells, assumed);
  const slots = known?.slots ?? slotsOf(history[from], key).map(() => []);
  // As old as the last answer was, or a cycle would end with a smaller
  // estimate than for an idle account. A bridged answer is older still.
  const seen = known?.slots[0]?.[0]?.observedAt ?? 0;
  const age = Math.min(minute, (before?.at ?? 0) - seen);
  const found: Kind = known ? "lost" : "unread";
  const layout = known && donor ? patternOf(donor) : unreadable(history[from]);
  return {
    ...spell,
    doubts: known?.doubts ?? [],
    from: start,
    /** Whether the plan counts it, or leaves it out until it signs in. */
    kind: joins ? ("waiting" as const) : found,
    pattern: joins ? undefined : layout,
    values: (at: number) => {
      const values: number[] = [];
      for (const slot of slots) {
        values.push(at - age, 0);
        for (const w of slot) {
          values.push(...valuesAt(w, at, at - age));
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
export const restoreLost = (
  history: readonly Reading[],
  assumed: Assumed = {}
) => {
  const spells = spellsIn(history).map((spell, _i, all) =>
    standIn(history, spell, all, assumed)
  );
  /** The accounts of a provider that somebody has to sign in now. */
  const out = (provider: string, kind?: Kind) =>
    new Set(
      spells.flatMap((s) =>
        s.provider === provider &&
        s.to === history.length &&
        (kind ?? s.kind) === s.kind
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
    doubts: spells.flatMap((s) => s.doubts),
    history: restored,
    /** Whether the plan follows a lost account of a provider until then. */
    follows: (provider: string, until: number) =>
      spells.some(
        (s) =>
          s.kind === "lost" &&
          s.provider === provider &&
          (s.before?.at ?? until) < until
      ),
    out,
  };
};
