// Fifty made-up agents, and one, two and four, on made-up Claude accounts that run low: when is a request refused? With the
// Gateway's own routing code. "page": the figures come from the usage page. "headers": from the answers.
// node low-sim.mjs CHECKOUT page|headers NAME count|NUMBER [SEED]
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
const co = process.argv[2], src = `${co}/workers/gateway/src/routing`;
const { Redacted } = await import(pathToFileURL(createRequire(`${co}/workers/gateway/package.json`).resolve("effect")));
const { reserve, finish } = await import(`${src}/reservations.ts`); const { learnCosts } = await import(`${src}/costs.ts`); const { prune } = await import(`${src}/store.ts`);
const H = 3_600_000, T0 = 1_800_000_000_000, M = "claude-opus-5-6";
let seed = 1; const rnd = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
const steady = (agents, cost, lefts) => ({ lefts, agents, cost: cost * 100, lasts: () => 5, pause: true, gap: 200, minutes: 240, learns: 3, enough: 5, stop: true });
const JOBS = { low: { left: 40, cost: 10, lasts: (n, t) => 4 + (n + t) % 3, pause: false, minutes: 13, learns: 3, enough: 5 },
  lowlong: { left: 25, cost: 25, lasts: (n, t) => 30 + (n * 7 + t * 11) % 11, pause: true, minutes: 20, learns: 5, enough: 7 } };
for (const cost of [0.1, 0.5]) for (const k of [1, 2, 4]) { JOBS[`one account, ${k} at once, ${cost} % each`] = steady(k, cost, [30]); JOBS[`two accounts, ${k} at once, ${cost} % each`] = steady(k, cost, [30, 90]); }
const headers = process.argv[3] === "headers", label = process.argv[4];
const run = (name, s0) => {
  seed = s0; const J = JOBS[name], N = J.lefts?.length ?? 9, A = J.agents ?? 50, gap = J.gap ?? 7000, costs = learnCosts(100); let halted = false;
  const options = { key: Redacted.make("a".repeat(64)), pool: "p", generation: 1, pinMs: 300_000, maxAgeMs: 120_000, costs };
  let state = { generation: 1, keyId: "k", revision: 0, exclusions: [], pins: [], cooldowns: [], active: [], settled: [] };
  const u = J.lefts ? J.lefts.map((x) => 10000 - x * 100) : Array(N).fill(10000 - J.left * 100), taken = Array(N).fill(0);
  const floor = (x) => Math.min(100, Math.floor(x / 100 + 1e-9)) * 100;
  const ev = u.map((x) => ({ R: 10000 - floor(x), W: 9000, open: [] }));
  const week = (i) => 9000 - Math.floor(taken[i] * J.cost / 8 / 100) * 100;
  const cached = Array(N).fill(null); let inv, invAt = -1e9; const five = T0 + 5 * H, wk = T0 + 168 * H;
  const counted = (R, n) => Math.max(R - 100 * n, Math.min(R, 100));
  const routes = (now) => { if (now - invAt < 500) return inv; invAt = now;
    inv = u.map((x, i) => { const e = ev[i], c = cached[i];
      if (!c || now - c.at >= 45_000 || (c.zero !== (e.R === 0))) {
        const a = headers ? counted(e.R, e.open.length) : 10000 - floor(x), b = headers ? counted(e.W, e.open.length) : week(i);
        cached[i] = { at: now, zero: e.R === 0, a, b, o: headers ? e.open.length : 0, shown: headers ? e.R : 10000 - floor(x) }; }
      const { at, a, b } = cached[i], w = (n, remaining, resetAt, periodMs) => ({ kind: "quota", bucket: `b${i}-${n}`, unit: "basis_points", limit: 10_000, remaining, resetAt, periodMs, observedAt: T0 + at, shared: false, cadence: "fixed" });
      return { provider: "claude", account: `a${i}`, model: M, aliases: [], restriction: null, billing: "quota", connected: true, healthy: true, maxStreams: 8, observedAt: T0 + at, windows: [w("five_hour", a, five, 5 * H), w("seven_day", b, wk, 168 * H)] }; });
    costs.read(inv); return inv; };
  const q = []; const at = (t, f) => { if (!Number.isSafeInteger(t)) { throw new Error('a time is no whole millisecond'); } q.push({ t, f }); }; const end = J.minutes * 60_000;
  const o = { bands: {}, wrong: [], close: 0, waits: [], refused: [], full: Array(N).fill(0), asked: 0 }; let least = 100, lastOpen = [];
  const ask = (n, turn, t) => { if (t >= end || halted) return; o.asked++;
    const high = Math.max(...u.map((x) => (10000 - x) / 100)); let skip = -1, ok = false, wait;
    state = prune(state, T0 + t, 120_000);
    for (const attempt of [1, 2]) { const rs = routes(t);
      for (const r of rs) if (r.windows[0].remaining > 0) least = Math.min(least, costs.cost(r, r.windows[0]));
      const r = reserve(options, state, T0 + t, rs.filter((_, i) => i !== skip), { principal: { caller: `c${n}`, credential: `k${n}`, team: "t", maxConcurrent: 200 }, model: M, provider: undefined, estimate: { basis_points: 100, requests: 1 }, sessionId: undefined }, attempt);
      if (!r.ticket) { wait = r.retryAfterSeconds; break; }
      state = r.state; const i = Number(r.ticket.account.slice(1)), id = r.ticket.id;
      if (u[i] >= 10000 - 1e-6) { o.full[i]++; ev[i].R = 0; skip = i; state = finish(state, T0 + t, state.active.find((h) => h.id === id), { kind: "rejected", retryAfterSeconds: Math.round((five - T0 - t) / 1000) }, 300_000); continue; }
      const e = ev[i]; e.R = Math.min(e.R, 10000 - floor(u[i])); e.W = Math.min(e.W, week(i)); e.open = e.open.filter((x) => t < x + 2000);
      const lasts = Math.round(J.lasts(n, turn) * 1000 + 20 + 60 * rnd()); // whole milliseconds, or the routing refuses the reading
      at(t + lasts, (now) => { u[i] += J.cost; taken[i]++; e.open.push(now); const h = state.active.find((x) => x.id === id);
        state = finish(state, T0 + now, h, { kind: "completed", actual: { requests: 1 } }, 300_000); costs.answered(h, T0 + now);
        at(J.pause ? now + gap : Math.max(now, t + gap), (x) => ask(n, turn + 1, x)); });
      ok = true; break; }
    const band = high > 20 ? "over20" : high > 10 ? "10-20" : high > 7 ? "7-10" : high > 5 ? "5-7" : high > .001 ? "0-5" : "out"; const b = (o.bands[band] ??= [0, 0]); b[0]++;
    if (!ok) { b[1]++;
      // What each account showed (Claude's own figure), its running answers, and its ended ones that the figure can't include.
      const now = u.map((x, i) => ({ shown: (headers ? ev[i].R : cached[i].shown) / 100, read: cached[i].a / 100, running: state.active.filter((h) => h.account === `a${i}`).length, ended: headers ? ev[i].open.length : state.settled.length, real: +((10000 - x) / 100).toFixed(1) }));
      const best = now.reduce((a, c) => (c.shown > a.shown ? c : a)), room = now.filter((a) => a.shown >= a.running + 1).sort((a, c) => c.shown - a.shown);
      if (t > J.learns * 60_000) o.refused.push({ t: Math.round(t / 1000), wait, best, room: room[0], rooms: room.length });
      if (J.stop && t > J.learns * 60_000) { halted = true; } if (high > 5) { o.waits.push(wait); if (t > J.learns * 60_000) (high > J.enough ? o.wrong.push([Math.round(t / 1000), +high.toFixed(1)]) : o.close++); }
      at(t + 7000, (x) => ask(n, turn + 1, x)); } };
  for (let n = 0; n < A; n++) at(Math.round(n * Math.min(7000, 5000) / A), (t) => ask(n, 0, t));
  while (q.length) { let k = 0; for (let j = 1; j < q.length; j++) if (q[j].t < q[k].t) k = j; const [{ t, f }] = q.splice(k, 1); f(t); }
  const f = o.refused, tag = `${label} | ${name} | seed ${s0}`;
  if (J.stop) { console.log(tag, "| first refusal", f[0] ? JSON.stringify({ shown: f[0].best.shown, real: f[0].best.real, running: f[0].best.running, ended: f[0].best.ended, booked: f[0].best.read, wait: f[0].wait, minute: Math.round(f[0].t / 60) }) : "none", "| answers", taken.join("+")); return; }
  console.log(tag, "| bands [asked, refused]", JSON.stringify(o.bands), "| too early for the test", o.wrong.length, JSON.stringify(o.wrong.slice(0, 3)), "| refused by a full account", o.full.reduce((a, b) => a + b));
  const top = f.toSorted((a, c) => c.best.shown - a.best.shown), withRoom = f.filter((r) => r.rooms > 0);
  console.log("   refusals after learning", f.length, "| best account showed at most", top[0]?.best.shown, "| first:", JSON.stringify(f[0]), "| another had room by its own figure:", withRoom.length, "at most", withRoom.length ? Math.max(...withRoom.map((r) => r.room.shown)) : "-");
  const by = {}; for (const { best } of f) { const k = Math.min(best.running, 5); by[k] = Math.max(by[k] ?? 0, best.shown); }
  console.log("   highest shown figure at a refusal, by running answers on that account (5 = five or more)", JSON.stringify(by));
};
const names = Object.keys(JOBS);
if (process.argv[5] === "count") console.log(names.length);
else run(names[Number(process.argv[5])], Number(process.argv[6]));
