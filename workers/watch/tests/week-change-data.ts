import type { Evidence } from "../src/planning.ts";
import type { Reading } from "../src/readings.ts";
import {
  day,
  minute,
  provider,
  sample,
  training,
  week,
} from "./planning-data.ts";

const hour = 60 * minute;
const january = Date.UTC(2026, 0, 14, 23);
const policy = {
  ...training.policy,
  zone: "Europe/Berlin",
  weekStartsOn: 4,
  prices: [],
};

// Each observed debit also moves a shorter counter. The weekly allowance
// renews every 168 hours, independently of local Thursdays.
const series = (
  from: number,
  to: number,
  first: number,
  second: number
): Evidence => {
  const mid = from + week;
  const history: Reading[] = [];
  const counters = [];
  for (let at = from; at <= to; at += minute) {
    const elapsed = at - from;
    const index = Math.floor(elapsed / day);
    const load = elapsed < week ? first : second;
    const burn = index === 1 || index === 8 ? load : 0;
    const used = elapsed % day >= hour ? burn : 0;
    const weekly = elapsed % week >= day + hour ? load : 0;
    history.push({
      at,
      routes: sample(at, 0, 0).routes.map((r) => ({
        ...r,
        windows: r.windows.map((w, i) => ({
          ...w,
          remaining: i === 0 ? 100 - weekly : 50 - used,
          resetAt:
            at - (elapsed % (i === 0 ? week : day)) + (i === 0 ? week : day),
        })),
      })),
    });
    if (at < to && elapsed % (15 * minute) === 0) {
      const active = burn > 0 && elapsed % day === hour;
      counters.push({
        bucket: at,
        provider: active ? provider : "",
        requests: active ? 1 : 0,
        failures: 0,
        blocked: 0,
        throttles: 0,
      });
    }
  }
  return {
    now: to,
    history,
    counters,
    policy,
    roster: {
      since: from,
      intervals: [
        { team: "idle", from, to: null, enrolled: 2 },
        { team: "active", from, to: mid, enrolled: 2 },
        { team: "active", from: mid, to: null, enrolled: 4 },
      ],
    },
  };
};

const normal = series(january, january + 2 * week, 40, 45);
const basis = {
  provider,
  unit: "tokens" as const,
  from: january,
  to: normal.now,
  accounts: [{ account: "slot", bucket: "weekly", limit: 100 }],
};
export { basis, hour, january, normal, policy, series };
