// Two private Codex subscriptions, each with six equal debits per week.
// Stagger them by an hour so each active minute carries just one turn.
export const minute = 60_000;
export const quarter = 15 * minute;
export const day = 1440 * minute;
export const week = 7 * day;
const short = 300 * minute;
const slots = ["a1", "a2"];

export function debits(start) {
  const loads = new Map();
  for (let d = 0; d < 28; d += 1) {
    if (d % 7 === 6) continue;
    for (const [i, slot] of slots.entries()) {
      loads.set(start + d * day + (10 + i) * 60 * minute, slot);
    }
  }
  return loads;
}

export function* observations(start, loads) {
  const used = new Map();
  for (let at = start; at < start + 4 * week; at += minute) {
    const routes = slots.map((account) => {
      function window(name, periodMs) {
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
          resetAt: at - elapsed + periodMs,
        };
      }
      return {
        account,
        model: "gpt-5",
        provider: "codex",
        billing: "quota",
        restriction: null,
        maxStreams: 2,
        connected: true,
        healthy: true,
        observedAt: at,
        windows: [window("primary", short), window("secondary", week)],
      };
    });
    yield { at, routes };
  }
}

// What the Gateway has booked at a capture. A request runs in the minute before
// each debit. Another one ends right after the answer that shows the debit. The
// next answer covers it and shows no use, so its whole booking comes back.
export function bookings(at, loads) {
  const booked = (account, settledAt) =>
    ["primary", "secondary"].map((name) => ({
      amount: 100,
      bucket: `proof-${account}-${name}`,
      metered: false,
      provider: "codex",
      resetAt: 0,
      settledAt,
      unit: "basis_points",
    }));
  const running = loads.get(at + minute);
  const ended = loads.get(at);
  return {
    streams: running
      ? [{ provider: "codex", account: running, count: 1, retryAt: 0 }]
      : [],
    charges: [
      ...(running ? booked(running, null) : []),
      ...(ended ? booked(ended, at) : []),
    ],
  };
}
