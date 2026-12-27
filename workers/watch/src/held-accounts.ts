import { limit, valueAt } from "./claude-inventory.ts";
import type { Frame } from "./claude-inventory.ts";

const minute = 60_000;
// A provider that refuses without an empty limit usually means a moment. Ten
// minutes in a row and an hour a day are guesses, not measured.
const longestHold = 10 * minute;
const longestDaily = 60;
const day = 1440 * minute;

// Providers report whole percents, and no request is booked with less than one.
const leastRequest = limit / 100;

interface Hold {
  readonly since: number;
  readonly day: number;
  readonly minutes: number;
}

/** Whether accounts waited so long although their limits had room that the plan
 * can't count on what they had left. An empty limit explains a wait of any
 * length, and the balance already says that nothing goes. */
export const trackHolds = () => {
  const holds = new Map<string, Hold>();
  return ({ at, slots, values }: Frame) => {
    let tooLong = false;
    for (const slot of slots) {
      const last = holds.get(slot.account);
      const today = Math.floor(at / day);
      const minutes = last?.day === today ? last.minutes : 0;
      const waits =
        slot.held &&
        slot.counters.every(
          ({ offset }) =>
            valueAt(values, offset + 1) - valueAt(values, offset + 2) >=
            leastRequest
        );
      const since = waits && last && last.since !== 0 ? last.since : at;
      holds.set(slot.account, {
        day: today,
        minutes: minutes + (waits ? 1 : 0),
        since: waits ? since : 0,
      });
      tooLong ||=
        waits && (at - since >= longestHold || minutes >= longestDaily);
    }
    return tooLong;
  };
};
