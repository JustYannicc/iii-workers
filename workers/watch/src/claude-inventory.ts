import { quotaReasons } from "health-contract/forecast-view";
import { RESET_LEAD_MS } from "pool-routing/claude-windows";

import { compactCapture } from "./capture-format.ts";
import { accountKey } from "./capture-layout.ts";
import type { ClaudeWindow } from "./contracts.ts";
import { DEFAULT_MAX_SAMPLE_GAP_MS, LONGEST_CARRIED_MS } from "./readings.ts";
import type { Reading, WindowReading } from "./readings.ts";

export const session = 18_000_000;
export const week = 604_800_000;
export const limit = 10_000;
// Compact captures already use -1 to preserve an absent reset without
// creating a timestamp that could look like a provider observation.
export const noReset = -1;
export const refusal = {
  duplicate: { reason: quotaReasons.duplicate },
  unknown: { reason: quotaReasons.unknown },
  model: { reason: quotaReasons.model },
  terms: { reason: quotaReasons.terms },
  plans: { reason: quotaReasons.plans },
  reset: { reason: quotaReasons.reset },
  stale: { reason: quotaReasons.stale },
  enrollment: { reason: quotaReasons.enrollment },
  weekless: { reason: quotaReasons.weekless },
} as const;
export type Refusal = (typeof refusal)[keyof typeof refusal];

type Capture = NonNullable<ReturnType<typeof compactCapture>>;
type Pattern = Capture["pattern"];
export interface Counter {
  readonly name: typeof ClaudeWindow.Type;
  readonly bucket: string;
  readonly period: number;
  readonly offset: number;
}

export interface Slot {
  readonly start: number;
  readonly account: string;
  readonly models: readonly string[];
  readonly links: readonly number[];
  readonly counters: readonly Counter[];
  readonly offset: number;
  readonly maxStreams: number;
}

/** Which limit this is. A stored Codex limit has no name, only its length. */
export const limitName = (
  provider: string,
  { claudeWindow, periodMs }: Pick<WindowReading, "claudeWindow" | "periodMs">
) => {
  if (provider === "claude") {
    return claudeWindow;
  }
  return periodMs === session ? "five_hour" : "seven_day";
};

const countersFor = (
  { s, offset }: Pattern["entries"][number],
  aliases: Set<string>
) => {
  const counters: Counter[] = [];
  const names = new Set<string>();
  for (const [i, w] of s.windows.entries()) {
    const name = limitName(s.provider, w);
    const period = name === "five_hour" ? session : week;
    if (
      !name ||
      w.unit !== "basis_points" ||
      w.kind !== "quota" ||
      w.limit !== limit ||
      w.shared ||
      w.cadence !== "fixed" ||
      w.timeZone !== undefined ||
      w.periodMs !== period
    ) {
      return refusal.unknown;
    }
    if (names.has(name) || aliases.has(w.bucket)) {
      return refusal.duplicate;
    }
    names.add(name);
    aliases.add(w.bucket);
    counters.push({
      name,
      bucket: w.bucket,
      period,
      offset: offset + 2 + 4 * i,
    });
  }
  if (!names.has("seven_day")) {
    return refusal.unknown;
  }
  return counters;
};

const modelsFor = (pattern: Pattern, at: number, count: number) => {
  const seen = new Set<string>();
  const models = new Map<string, number>();
  let active: Pattern["entries"][number] | undefined;
  for (const [i, link] of pattern.links.entries()) {
    if (link.windowsAt !== at) {
      continue;
    }
    if (seen.has(link.model) || new Set(link.ids).size !== link.ids.length) {
      return refusal.duplicate;
    }
    // The managed proxy tests the entire slot at final admission. If it ever
    // reports subsets, a shared drop no longer proves equivalent routing.
    if (link.ids.length !== count) {
      return refusal.model;
    }
    seen.add(link.model);
    const route = pattern.entries[link.at];
    if (
      !route ||
      !route.s.connected ||
      route.s.unavailable ||
      route.s.billing !== "quota"
    ) {
      return refusal.unknown;
    }
    if (route.s.healthy) {
      // Two distinct live states cannot establish a common stream count.
      if (active && active !== route) {
        return refusal.model;
      }
      active = route;
      models.set(link.model, i);
    }
  }
  if (!active) {
    return refusal.model;
  }
  return { models, active };
};

export const hasSession = ({ counters }: Pick<Slot, "counters">) =>
  counters.some((w) => w.name === "five_hour");

const weeks = ({ counters }: Slot) =>
  counters.flatMap((w) => (w.name === "five_hour" ? [] : [w.name])).join(" ");

const layout = (pattern: Pattern, provider: string) => {
  const slots: Slot[] = [];
  const aliases = new Set<string>();
  const accounts = new Set<string>();
  for (const [at, { s, offset }] of pattern.entries.entries()) {
    if (s.provider !== provider) {
      continue;
    }
    // Only the first entry owns counters. A later model can have a
    // different route state while drawing from that same account.
    if (!s.windows.length && accounts.has(s.account)) {
      continue;
    }
    if (accounts.has(s.account)) {
      return refusal.duplicate;
    }
    accounts.add(s.account);
    const counters = countersFor({ s, offset }, aliases);
    if ("reason" in counters) {
      return counters;
    }
    const routes = modelsFor(pattern, at, counters.length);
    if ("reason" in routes) {
      return routes;
    }
    const { models, active } = routes;
    slots.push({
      start: aliases.size - counters.length,
      account: s.account,
      models: [...models.keys()].toSorted(),
      links: [...models.values()],
      counters: counters.toSorted((a, b) => a.name.localeCompare(b.name)),
      offset: active.offset,
      maxStreams: active.s.maxStreams,
    });
  }
  if (!slots.length) {
    return refusal.unknown;
  }
  for (const slot of slots) {
    for (const peer of slots) {
      if (peer === slot || !slot.models.some((m) => peer.models.includes(m))) {
        continue;
      }
      if (
        slot.models.length !== peer.models.length ||
        !slot.models.every((m, i) => m === peer.models[i])
      ) {
        return refusal.model;
      }
      // An absent ceiling cannot supply a conversion for routing a debit
      // to a different plan that enforces it. Replay keeps such work off
      // accounts with a session, the only ceiling that may be missing.
      if (weeks(slot) !== weeks(peer)) {
        return refusal.plans;
      }
    }
  }
  const signature = JSON.stringify(
    slots.map((s) => [
      s.account,
      s.models,
      s.maxStreams,
      s.counters.map((w) => [w.name, w.bucket]),
    ])
  );
  return { slots, signature };
};

export interface Frame {
  readonly at: number;
  readonly slots: readonly Slot[];
  readonly values: readonly number[];
  readonly order: readonly number[];
  readonly enrolled: number;
  /** Which slots took no new request, if any. */
  readonly waits?: readonly boolean[] | undefined;
}

export const valueAt = (values: ArrayLike<number>, index: number) => {
  const value = values[index];
  if (value === undefined) {
    throw new RangeError("Missing quota observation");
  }
  return value;
};

const waitsIn = (
  slots: readonly Slot[],
  provider: string,
  waits: Capture["waits"]
) => {
  const own =
    waits &&
    slots.map(({ account }) => waits.has(accountKey({ account, provider })));
  return own?.includes(true) === true ? own : undefined;
};

// Verify the layout once per distinct capture pattern. A new layout for a
// different provider may move the columns without changing these accounts.
export const inventory = (latest: Reading, provider = "claude") => {
  const current = compactCapture(latest);
  if (!current) {
    return refusal.unknown;
  }
  const expected = layout(current.pattern, provider);
  if ("reason" in expected) {
    return expected;
  }
  const cache = new WeakMap([[current.pattern, expected]]);
  return (row: Reading, enrolled: number): Frame | Refusal => {
    const capture = compactCapture(row);
    if (!capture || row.unavailable === true) {
      return refusal.unknown;
    }
    const { pattern, values, order } = capture;
    let plan = cache.get(pattern);
    if (!plan) {
      const candidate = layout(pattern, provider);
      if ("reason" in candidate) {
        return candidate;
      }
      if (candidate.signature !== expected.signature) {
        return refusal.terms;
      }
      plan = candidate;
      cache.set(pattern, plan);
    }
    for (const s of plan.slots) {
      const [first] = s.links;
      if (
        first === undefined ||
        s.links.some((i) => order[i] !== order[first])
      ) {
        return refusal.model;
      }
      const observed = valueAt(values, s.offset);
      if (observed > row.at || row.at - observed >= DEFAULT_MAX_SAMPLE_GAP_MS) {
        return refusal.stale;
      }
      for (const w of s.counters) {
        const time = valueAt(values, w.offset);
        const reset = valueAt(values, w.offset + 3);
        const remaining = valueAt(values, w.offset + 1);
        if (time > row.at || row.at - time >= LONGEST_CARRIED_MS) {
          return refusal.stale;
        }
        if (
          reset !== noReset &&
          (reset <= row.at || reset - time > w.period + RESET_LEAD_MS)
        ) {
          return refusal.reset;
        }
        if (remaining > limit || valueAt(values, w.offset + 2) > remaining) {
          return refusal.unknown;
        }
      }
    }
    const { slots } = plan;
    return {
      at: row.at,
      slots,
      values,
      order,
      enrolled,
      waits: waitsIn(slots, provider, capture.waits),
    };
  };
};
