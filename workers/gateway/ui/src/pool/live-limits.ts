import { allowanceOf, perAllowance } from "../../../src/limits-allowances.ts";
import type { Figure } from "../../../src/limits-allowances.ts";
import { isSpent } from "../../../src/limits-windows.ts";
import { isSameResetTime } from "../../../src/same-reset.ts";
import { isServing } from "../account-state.ts";
import { leftShare, limitsRead, restOf, windowKind } from "../limits.ts";
import type { Reading, Rest } from "../limits.ts";
import type { Account, Limits, LimitWindow } from "../types.ts";

const hour = 3_600_000;
const families = new Map([
  ["7d_fable", "Fable"],
  ["7d_opus", "Opus"],
  ["7d_sonnet", "Sonnet"],
  ["7d_haiku", "Haiku"],
]);
const order = ["Session", "Weekly", ...families.values()];

export interface LiveRow {
  readonly name: string;
  /** One model's own week. It is read only when that model answers, so it can be older. */
  readonly model: boolean;
  readonly segments: readonly (Segment | "reset" | "unknown")[];
  /** One per segment: when it was read and why it rests, if it does. */
  readonly readings: readonly Reading[];
  readonly measured: number;
  readonly balance: {
    readonly percent: number;
    readonly timePercent: number;
    readonly reset: number;
    readonly restored: number;
  } | null;
}

export interface LiveGroup {
  readonly provider: string;
  readonly rows: readonly LiveRow[];
  /** Each subscription's reading of its session and week, the older one if they differ. */
  readonly readings: readonly Reading[];
  /** The gateway reads this lab's limits; if not, it has no rows to come. */
  readonly read: boolean;
}

const familyWeek = (name: string, model?: string) => {
  // The extra week has no model name in the account-wide headers. Only
  // attribute it when the proxy kept it under a specific model.
  if (name === "7d_oi" || name === "7d_fable") {
    const family =
      /^claude-(?<family>fable|opus|sonnet|haiku)-\d+(?:-\d+)*$/u.exec(
        model ?? ""
      )?.groups?.family;
    if (name === "7d_fable" && family !== "fable") {
      return;
    }
    return families.get(`7d_${family}`);
  }
  return families.get(name);
};

const common = (window: LimitWindow) => {
  const kind = windowKind(window);
  if (kind === "five-hour") {
    return "Session";
  }
  return kind === "weekly" ? "Weekly" : undefined;
};

interface Segment {
  readonly at: number;
  readonly reset: number;
  readonly percent: number;
  readonly timePercent: number;
}

type Members = Map<string, [string, Figure][]>;
type Windows = Map<string, Members>;

const record = (
  rows: Windows,
  account: Account,
  limits: Limits,
  model?: string
) => {
  for (const window of limits.windows) {
    const family =
      account.kind === "claude" ? familyWeek(window.name, model) : undefined;
    // A copy of the common week in modelLimits is not a family allowance.
    const name = family ?? (model === undefined ? common(window) : undefined);
    if (name === undefined) {
      continue;
    }
    const left = isSpent(window) ? 0 : leftShare(window);
    const key = allowanceOf(account);
    const members: Members = rows.get(name) ?? new Map();
    const figures = members.get(key) ?? [];
    figures.push([
      key,
      {
        observedAt: Date.parse(limits.observedAt ?? ""),
        resetsAt: Date.parse(window.resetsAt ?? ""),
        used:
          left === null || limits.status === "error"
            ? undefined
            : 100 - left * 100,
        effectiveUsed: undefined,
        refill: undefined,
      },
    ]);
    members.set(key, figures);
    rows.set(name, members);
  }
};

const segment = (
  figures: [string, Figure][],
  length: number,
  now: number
): Segment | "reset" | "unknown" => {
  // Resolve duplicate observations before expiring them. An earlier
  // reading must never come back to life when the latest one resets.
  const [reading] = perAllowance(figures);
  if (!reading) {
    return "unknown";
  }
  const { used, observedAt: at, resetsAt: reset } = reading;
  if (
    used === undefined ||
    at === undefined ||
    reset === undefined ||
    !(at <= now && reset > at && reset <= at + length)
  ) {
    return "unknown";
  }
  if (reset <= now) {
    return "reset";
  }
  return {
    at,
    reset,
    percent: 100 - used,
    timePercent: ((reset - now) / length) * 100,
  };
};

const isRead = (part: Segment | "reset" | "unknown"): part is Segment =>
  part !== "unknown" && part !== "reset";

const pool = (
  name: string,
  keys: ReadonlyMap<string, Rest | null>,
  members: Members,
  now: number
): LiveRow => {
  const length = name === "Session" ? 5 * hour : 168 * hour;
  const segments = [...keys.keys()].map((key) =>
    segment(members.get(key) ?? [], length, now)
  );
  const rests = [...keys.values()];
  const valid = segments.filter(isRead);
  const measured = valid.length;
  const first = Math.min(...valid.map((v) => v.reset));
  const average = (value: (v: Segment) => number) =>
    valid.reduce((sum, v) => sum + value(v), 0) / measured;
  return {
    name,
    model: name !== "Session" && name !== "Weekly",
    segments,
    readings: segments.map((part, position) => ({
      at: isRead(part) ? part.at : null,
      rest: rests[position] ?? null,
    })),
    measured,
    balance:
      measured === 0
        ? null
        : {
            percent: average((v) => v.percent),
            timePercent: average((v) => v.timePercent),
            reset: first,
            restored: average((v) =>
              isSameResetTime(v.reset, first) ? 100 - v.percent : 0
            ),
          },
  };
};

export const personalLimits = (
  accounts: readonly Account[],
  now: number
): LiveGroup[] => {
  const groups = Map.groupBy(accounts.filter(isServing), (a) => a.kind);
  return [...groups].map(([provider, active]) => {
    if (!limitsRead(provider)) {
      return { provider, rows: [], readings: [], read: false };
    }
    // Accounts that share an allowance rest only when none of them can use it.
    const keys = new Map<string, Rest | null>();
    for (const account of active) {
      const key = allowanceOf(account);
      keys.set(key, keys.get(key) === null ? null : restOf(account, now));
    }
    const windows: Windows = new Map();
    for (const account of active) {
      record(windows, account, account.limits);
      if (provider === "claude") {
        for (const [model, limits] of Object.entries(account.modelLimits)) {
          record(windows, account, limits, model);
        }
      }
    }
    const rows = order.flatMap((name) => {
      const figures = windows.get(name);
      return figures === undefined ? [] : [pool(name, keys, figures, now)];
    });
    const readings = [...keys.values()].map((rest, position) => {
      const times = rows.flatMap((row) =>
        row.model ? [] : (row.readings[position]?.at ?? [])
      );
      return { at: times.length === 0 ? null : Math.min(...times), rest };
    });
    return { provider, rows, readings, read: true };
  });
};
