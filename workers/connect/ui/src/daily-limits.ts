import type { listLimits } from "../../src/contracts.ts";
import type { AccountRow } from "./suites.ts";

type Daily = (typeof listLimits.output.Type)["daily"];
type Count = NonNullable<Daily>["counts"][number];

const share = ({ limit, used }: Count) => (used === null ? -1 : used / limit);

export const dailyFor = (daily: Daily, row: AccountRow, now: number) => {
  if (daily === undefined || daily === null || daily.resets_at <= now) {
    return [];
  }
  const active = row.onIds ?? [];
  return daily.counts
    .filter((count) => active.some((id) => count.services.includes(id)))
    .toSorted((a, b) => share(b) - share(a));
};

export const callsUsed = ({ limit, used }: Count) =>
  used === null
    ? `Daily limit of ${limit} calls · Usage unavailable`
    : `${used} of ${limit} daily calls used`;
