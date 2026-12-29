// Two private Claude subscriptions, each with six equal loads per week, an hour
// apart, so that each active minute carries just one turn.
export const minute = 60_000;
export const quarter = 15 * minute;
export const day = 1440 * minute;
export const week = 7 * day;
const short = 300 * minute;
const slots = ["a1", "a2"];
export const model = "claude-opus-5-6";

export function debits(start) {
  const loads = new Map();
  for (let d = 0; d < 28; d += 1) {
    if (d % 7 === 6) {
      continue;
    }
    for (const [i, slot] of slots.entries()) {
      loads.set(start + d * day + (10 + i) * 60 * minute, slot);
    }
  }
  return loads;
}

// With moving dates each one lies up to a second off its end, another way in
// every minute, as public answers wrote them.
const by = [0, 700, -1000, -300, 1000];

export function* observations(start, loads, moves) {
  const used = new Map();
  const moved = (at, periodMs) =>
    moves ? by[(at / minute + (periodMs === week ? 1 : 0)) % by.length] : 0;
  for (let at = start; at < start + 4 * week; at += minute) {
    const routes = slots.map((account) => {
      const window = (name, periodMs) => {
        const bucket = `proof-${account}-${name}`;
        const elapsed = (at - start) % periodMs;
        const prior = elapsed === 0 ? 0 : used.get(bucket);
        const debit = loads.get(at) === account ? 1000 : 0;
        used.set(bucket, prior + debit);
        return {
          bucket,
          cadence: "fixed",
          kind: "quota",
          unit: "basis_points",
          limit: 10_000,
          remaining: 10_000 - prior - debit,
          shared: false,
          observedAt: at,
          periodMs,
          resetAt: at - elapsed + periodMs + moved(at, periodMs),
        };
      };
      return {
        account,
        model,
        provider: "claude",
        billing: "quota",
        restriction: null,
        maxStreams: 2,
        connected: true,
        healthy: true,
        observedAt: at,
        windows: [window("five_hour", short), window("seven_day", week)],
      };
    });
    yield { at, routes };
  }
}
