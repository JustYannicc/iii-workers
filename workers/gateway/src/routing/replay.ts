// A synthetic, single-model trace. Each step has a point-in-time health and quota
// reading, measured queue delay and expected cache reuse on the same account.
// No prompts, keys, provider calls or database access.
import { select, spendable } from "pool-routing";
import type { Charge, Route, Window, Selection } from "pool-routing";
import { limitsFor } from "pool-routing/claude-windows";

interface Turn {
  readonly at: number;
  readonly waitMs: number;
  readonly durationMs: number;
  readonly team: string;
  readonly session?: string;
  readonly input: number;
  readonly reusable: number;
  readonly estimate: Readonly<Record<string, number>>;
  readonly actual: Readonly<Record<string, number>>;
  readonly routes: readonly Route[];
  readonly throttle?: { account: string; until: number };
}
export interface Totals {
  served: number;
  denied: number;
  throttled: number;
  cached: number;
  input: number;
  waits: number[];
}
interface Attempt {
  readonly route: Route;
  readonly turn: Turn;
  readonly end: number;
}

export const summarize = ({ waits, cached, input, ...counts }: Totals) => ({
  ...counts,
  cacheShare: input ? cached / input : null,
  p95WaitMs:
    waits.toSorted((a, b) => a - b)[Math.ceil(waits.length * 0.95) - 1] ?? null,
});

const chargesFor = ({ route, turn, end }: Attempt, at: number): Charge[] =>
  // What the turn booked when it was chosen, whenever it is asked for.
  limitsFor(route, turn.at).map(({ bucket, unit, resetAt }) => ({
    bucket,
    unit,
    metered: route.billing === "metered",
    resetAt: resetAt ?? 0,
    provider: route.provider,
    settledAt: end > at ? null : end,
    amount:
      (end > at ? undefined : turn.actual[unit]) ?? turn.estimate[unit] ?? 0,
  }));

const choose = (
  selection: Selection,
  turn: Turn,
  team: Totals,
  cooldowns: Map<string, number>
) => {
  const first = select(selection);
  if (!first || turn.throttle?.account !== first.account) {
    return first;
  }
  team.throttled += 1;
  cooldowns.set(first.account, turn.throttle.until);
  return first.billing === "metered"
    ? undefined
    : select({
        ...selection,
        routes: turn.routes.filter((r) => r.account !== first.account),
      });
};

/** Times are synthetic milliseconds. Reset loss stays per bucket, since different
 * windows may measure the same work. Use the same observations for both runs. */
export const replay = (
  turns: readonly Turn[],
  until: number,
  maxAgeMs: number,
  pinMs: number,
  preferWarm = true
) => {
  const teams = new Map<string, Totals>();
  const pins = new Map<string, { account: string; end: number }>();
  const cooldowns = new Map<string, number>();
  const attempts: Attempt[] = [];
  const windows = new Map<
    string,
    { provider: string; window: Window & { resetAt: number } }
  >();
  for (const turn of turns.toSorted((a, b) => a.at - b.at)) {
    if (turn.at > until) {
      break;
    }
    const team: Totals = teams.get(turn.team) ?? {
      served: 0,
      denied: 0,
      throttled: 0,
      cached: 0,
      input: 0,
      waits: [],
    };
    teams.set(turn.team, team);
    team.waits.push(turn.waitMs);
    const [target] = turn.routes;
    const key = JSON.stringify([
      turn.team,
      turn.session,
      target?.provider,
      target?.model,
    ]);
    const previous = turn.session === undefined ? undefined : pins.get(key);
    const warm =
      previous && previous.end + pinMs > turn.at ? previous : undefined;
    const streams = turn.routes.map(
      ({ account, provider, windows: readings }) => {
        for (const window of readings) {
          if (
            window.kind === "quota" &&
            window.resetAt !== null &&
            window.resetAt <= until &&
            window.resetAt > turn.at
          ) {
            windows.set(
              JSON.stringify([provider, window.bucket, window.resetAt]),
              { provider, window: { ...window, resetAt: window.resetAt } }
            );
          }
        }
        return {
          account,
          provider,
          retryAt: cooldowns.get(account) ?? 0,
          count: attempts.filter(
            (a) => a.route.account === account && a.end > turn.at
          ).length,
        };
      }
    );
    const selection = {
      routes: turn.routes,
      now: turn.at,
      maxAgeMs,
      estimate: turn.estimate,
      snapshot: {
        streams,
        charges: attempts.flatMap((a) => chargesFor(a, turn.at)),
      },
      pin: preferWarm ? warm?.account : undefined,
    };
    const selected = choose(selection, turn, team, cooldowns);
    if (!selected) {
      team.denied += 1;
      continue;
    }
    team.served += 1;
    team.input += turn.input;
    if (warm?.account === selected.account && warm.end <= turn.at) {
      team.cached += Math.min(turn.input, turn.reusable);
    }
    const end = turn.at + turn.durationMs;
    if (turn.session !== undefined) {
      pins.set(key, { account: selected.account, end });
    }
    attempts.push({ turn, route: selected, end });
  }
  const lost = [...windows.values()].map(({ provider, window }) => ({
    provider,
    bucket: window.bucket,
    unit: window.unit,
    resetAt: window.resetAt,
    unused: spendable(provider, window, {
      streams: [],
      charges: attempts
        .filter((a) => a.turn.at < window.resetAt)
        .flatMap((a) => chargesFor(a, window.resetAt)),
    }),
  }));
  return {
    lost,
    teams: [...teams].map(([team, data]) => ({ team, ...summarize(data) })),
  };
};
