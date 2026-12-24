// The two forms a time to come takes on the personal page: how long until a reset, and a full date
// for anything else.
import { durationText } from "./limits.ts";
import { dayText } from "./resets.ts";

/** "30.11.2026, 08:14". */
export const dateText = (at: string | number, timeZone?: string) => {
  const moment = new Date(at);
  return dayText(
    Number.isNaN(moment.getTime()) ? String(at) : moment.toISOString(),
    timeZone
  );
};

/** "18h", "6d 2h", "<1m". */
export const untilText = (at: string | number, now: number) => {
  const left = new Date(at).getTime() - now;
  return left < 60_000 ? "<1m" : durationText(left);
};
