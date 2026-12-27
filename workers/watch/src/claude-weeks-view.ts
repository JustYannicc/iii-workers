import type {
  WeekGroup,
  WeekReport,
  WeekReset,
} from "health-contract/claude-weeks";
import {
  claudeWindowApplies,
  RESET_LEAD_MS,
} from "pool-routing/claude-windows";

import {
  claudeAlternatives,
  consistentAccount,
  lacksClaudeWeek,
} from "./claude-weeks.ts";
import { minute } from "./page-quarters.ts";
import { consistentOwnership, DEFAULT_MAX_SAMPLE_GAP_MS } from "./readings.ts";
import type { Reading, RouteReading, WindowReading } from "./readings.ts";

const families = new Map<string, WeekReset["family"]>([
  ["seven_day_opus", "opus"],
  ["seven_day_sonnet", "sonnet"],
  ["seven_day_fable", "fable"],
]);
const familyWeek = (w: WindowReading) => families.get(w.claudeWindow ?? "");

const reported = (r: RouteReading) => {
  const names = new Set(r.windows.map((w) => w.claudeWindow));
  return (
    r.billing === "quota" &&
    names.size === r.windows.length &&
    !names.has(undefined) &&
    (names.has("seven_day") || lacksClaudeWeek(r)) &&
    r.windows.every(
      (w) =>
        w.kind === "quota" &&
        w.timeZone === undefined &&
        w.cadence === "fixed" &&
        w.unit === "basis_points" &&
        w.limit === 10_000 &&
        w.observedAt === r.observedAt &&
        w.periodMs ===
          (w.claudeWindow === "five_hour" ? 18_000_000 : 604_800_000) &&
        (w.resetAt === null ||
          w.resetAt - w.observedAt <= w.periodMs + RESET_LEAD_MS)
    )
  );
};

const remainingModels = (
  models: readonly RouteReading[]
): WeekGroup["alternative"] => {
  const applies = (name: string) =>
    models.some((r) => claudeWindowApplies(r.model, name));
  const other = models.some(
    (r) =>
      !claudeWindowApplies(r.model, "seven_day_opus") &&
      !claudeWindowApplies(r.model, "seven_day_sonnet")
  );
  if (applies("seven_day_opus") && applies("seven_day_sonnet")) {
    return "other";
  }
  if (applies("seven_day_opus")) {
    return other ? "opus_other" : "opus";
  }
  if (applies("seven_day_sonnet")) {
    return other ? "sonnet_other" : "sonnet";
  }
  return other ? "other" : "none";
};

const alternative = (
  windows: readonly WindowReading[],
  models: readonly RouteReading[]
): WeekGroup["alternative"] => {
  if (windows.some((w) => w.shared)) {
    return "shared";
  }
  if (windows.some((w) => w.remaining === 0 && !familyWeek(w))) {
    return "common";
  }
  return remainingModels(models);
};

const addReset = (
  resets: WeekReset[],
  family: WeekReset["family"],
  at: number | null
) => {
  const index = resets.findIndex((r) => r.family === family && r.at === at);
  const found = resets[index];
  if (found) {
    resets[index] = { ...found, accounts: found.accounts + 1 };
  } else {
    resets.push({ family, at, accounts: 1 });
  }
};

const addGroup = (
  groups: WeekGroup[],
  blocked: WeekGroup["blocked"],
  option: WeekGroup["alternative"]
) => {
  const index = groups.findIndex(
    (g) => g.blocked === blocked && g.alternative === option
  );
  const found = groups[index];
  if (found) {
    groups[index] = { ...found, accounts: found.accounts + 1 };
  } else {
    groups.push({ blocked, alternative: option, accounts: 1 });
  }
};

const exhaustedFamilies = (
  windows: readonly WindowReading[],
  resets: WeekReset[]
): WeekGroup["blocked"] | undefined => {
  const blocked = new Set<WeekReset["family"]>();
  for (const w of windows) {
    const family = familyWeek(w);
    if (w.remaining !== 0 || !family) {
      continue;
    }
    blocked.add(family);
    // Round up for display. The exact reset still expires this view.
    const at =
      w.resetAt === null ? null : Math.ceil(w.resetAt / minute) * minute;
    addReset(resets, family, at);
  }
  if (blocked.size === 3) {
    return "all";
  }
  if (blocked.size !== 2) {
    return blocked.values().next().value;
  }
  if (!blocked.has("fable")) {
    return "both";
  }
  return blocked.has("opus") ? "opus_fable" : "sonnet_fable";
};

export const weekReport = (
  row: Reading | undefined,
  now: number
): WeekReport | undefined => {
  if (
    !row ||
    row.regular !== true ||
    row.unavailable === true ||
    row.at > now ||
    now - row.at >= DEFAULT_MAX_SAMPLE_GAP_MS
  ) {
    return;
  }
  const routes = row.routes.filter((r) => r.provider === "claude");
  if (!consistentOwnership(routes)) {
    return;
  }
  let expiresAt = row.at + DEFAULT_MAX_SAMPLE_GAP_MS;
  let incomplete = false;
  const groups: WeekGroup[] = [];
  const resets: WeekReset[] = [];
  for (const models of Map.groupBy(routes, (r) => r.account).values()) {
    const first = consistentAccount(models, row.at, now);
    if (!first || !reported(first)) {
      incomplete = true;
      continue;
    }
    expiresAt = Math.min(
      expiresAt,
      first.observedAt + DEFAULT_MAX_SAMPLE_GAP_MS,
      ...first.windows.map((w) => w.resetAt ?? Number.POSITIVE_INFINITY)
    );
    const blocked = exhaustedFamilies(first.windows, resets);
    if (blocked) {
      addGroup(
        groups,
        blocked,
        alternative(first.windows, claudeAlternatives(models, row.at, now))
      );
    }
  }
  groups.sort(
    (a, b) =>
      a.blocked.localeCompare(b.blocked) ||
      a.alternative.localeCompare(b.alternative)
  );
  resets.sort(
    (a, b) => a.family.localeCompare(b.family) || (a.at ?? 0) - (b.at ?? 0)
  );
  return { expiresAt, incomplete, groups, resets };
};
