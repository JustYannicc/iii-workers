// Many made-up Claude pools, each compared with what its maker knows. All of them book.
//   node claude-sweep.ts <first seed> <how many>     the pools that count
//   GROUP=moving|waits|early|sizes                   the same seeds with one more disturbance, reported apart
//   SEES=0.7                                         a fault on purpose: the plan sees only so much of the use
//   TIGHT=1                                          small pools, and what one account fewer than needed does
// The accounts that hold are counted here, from the true requests and the true clocks, without any code of the planner.
import { inventory } from "../src/claude-inventory.ts";
import { bridgeReadings } from "../src/bridged-readings.ts";
import { keepApart } from "../src/apart-accounts.ts";
import { measureUsage } from "../src/claude-usage.ts";
import { openCapture } from "../src/capture-format.ts";
import { decodeCapture, encodeCapture } from "../src/capture-layout.ts";
import { prepareCapacity } from "../src/prepare-capacity.ts";
import { projectCapacity } from "../src/projection.ts";
import { gaugeView } from "../src/gauge-projection.ts";
import { ranks } from "../src/reading-order.ts";
import { settleBalances } from "../src/settled-balances.ts";
import { start } from "./claude-data.ts";
import { evidenceFor } from "./session-pools.ts";

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR, FIVE = 5 * HOUR, WEEK = 7 * DAY, TEN = 10 * MIN;
const random = (seed: number) => { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296; }; };

type Family = "opus" | "sonnet" | "fable" | "other";
const catalog: readonly (readonly [string, Family])[] = [["claude-opus-5-6", "opus"], ["claude-sonnet-5-6", "sonnet"], ["claude-fable-5-2", "fable"], ["claude-haiku-5-5", "other"]];
interface Spec { name: string; length: number; family?: Family }
const session: Spec = { length: FIVE, name: "five_hour" }, common: Spec = { length: WEEK, name: "seven_day" };
const weekOf = (family: Family): Spec => ({ family, length: WEEK, name: `seven_day_${family}` });

/** One limit as Claude runs it: five hours from the first use, a week to a fixed time of the account. */
class Limit {
  spec: Spec; mark: number; end: number | undefined; used = 0;
  constructor(spec: Spec, mark: number, end?: number) { this.spec = spec; this.mark = mark; this.end = end; }
  pass(at: number) { if (this.end !== undefined && at >= this.end) { this.used = 0; this.end = this.spec.length === FIVE ? undefined : this.end + WEEK * (1 + Math.floor((at - this.end) / WEEK)); } }
  spend(at: number, cost: number) { this.pass(at); if (cost > 0) this.end ??= Math.floor(at / this.mark) * this.mark + this.spec.length; this.used += cost; }
  copy() { const c = new Limit(this.spec, this.mark, this.end); c.used = this.used; return c; }
}
interface Request { at: number; account: number; family: Family; model: number; five: number; seven: number; own: number; ends: number[]; gone?: true }
type Load = Pick<Request, "at" | "family" | "five" | "own" | "seven">;
const costOf = (r: Load, s: Spec) => (s.length === FIVE ? r.five : s.family === undefined ? r.seven : s.family === r.family ? r.own : 0);
const needs = (r: Load, s: Spec) => s.family === undefined || s.family === r.family;

const sees = Number(process.env.SEES ?? 1), group = process.env.GROUP || undefined, tight = Boolean(process.env.TIGHT);

export const make = (seed: number) => {
  const draw = random(seed * 2_654_435_761), int = (a: number, b: number) => a + Math.floor(draw() * (b - a + 1)), pick = <T>(l: readonly T[]) => l[int(0, l.length - 1)]!;
  const cfg = {
    accounts: tight ? pick([3, 3, 4, 4]) : pick([3, 3, 4, 5, 6, 7, 8, 10, 12, 14, 17, 20, 25, 32, 40]), models: int(1, 3), weeks: pick([2, 2, 3]), people: 0,
    // Which weeks of single families the plan has beside the common one.
    weeksOf: pick(["none", "none", "none", "fable", "fable", "sonnet", "opus sonnet"]), sameEnd: draw() < 0.7,
    // An unused week shows no date in some pools. Five hours run from the use itself, or from the last ten-minute mark.
    hidden: draw() < 0.5, marks: draw() < 0.5,
    age: pick([0, 26_000, 58_000, 66_000, 71_000]), dates: pick(["exact", "exact", "late", "early"]), off: 0,
    ratio: 4 + 11 * draw(), rounds: pick<string>(["down", "nearest", "up"]), load: tight ? 0.8 + 0.5 * draw() : 0.1 + 0.8 * draw(), lumpy: draw() < 0.4, idle: draw() < 0.5, away: draw() < 0.35, missing: draw() < 0.5,
    seat: !tight && draw() < 0.08, booked: 0, steady: false, group, early: "", large: 1,
  };
  cfg.people = Math.max(3, Math.round(cfg.accounts * (1 + 1.5 * draw())));
  cfg.off = (cfg.dates === "early" ? int(1, 5) : int(1, 60)) * 1000;
  const own = random(seed * 40_503 + 11); own(); cfg.booked = [40, 137, 300, 1000][Math.floor(own() * 4)]!; cfg.steady = own() < 0.33;
  if (cfg.steady) { cfg.booked = [37, 100, 137][Math.floor(own() * 3)]!; cfg.age = Math.max(cfg.age, 26_000); }
  // Everybody's limits are emptied once, ahead of their dates, one to thirteen days into the weeks that count. The week
  // keeps its end, or has none until the next use.
  const refill = start + (1 + 12 * own()) * DAY; if (group === "early") cfg.early = own() < 0.5 ? "keeps its end" : "starts anew";
  // Plans of two sizes: a large one does four or five times the work of a small one before a limit is used up.
  if (group === "sizes") { cfg.large = own() < 0.5 ? 4 : 5; cfg.accounts = Math.min(10, cfg.accounts); cfg.seat = false; }
  const sizeOf = Array.from({ length: cfg.accounts + 1 }, () => (group === "sizes" && own() < 0.5 ? cfg.large : 1));
  if (group === "sizes" && new Set(sizeOf.slice(0, cfg.accounts)).size === 1) sizeOf[1] = sizeOf[0] === 1 ? cfg.large : 1;
  const families = cfg.weeksOf === "none" ? [] : (cfg.weeksOf.split(" ") as Family[]);
  // The models people use. Every family with a week of its own is among them, so that its week matters.
  const models = [...catalog.filter(([, f]) => families.includes(f)), ...catalog.filter(([, f]) => !families.includes(f)).toSorted(() => draw() - 0.5)].slice(0, Math.max(cfg.models, families.length)); cfg.models = models.length;
  const mix = models.map(() => ({ ratio: Math.min(15, Math.max(4, cfg.ratio * (0.7 + 0.6 * draw()))), share: 0.05 + draw() ** 2, rests: draw() < 0.4 ? [draw() * cfg.weeks * 7, 1 + draw() * 5] : [0, 0], week: 1 + draw() }));
  const from = start - DAY, until = start + cfg.weeks * WEEK, last = until + int(5, 300) * MIN;
  // The seat without a common week comes last. The plan leaves it and its use out, and so does the count here.
  const all = cfg.accounts + (cfg.seat ? 1 : 0), mark = cfg.marks ? TEN : 1000;
  const specs = Array.from({ length: all }, (_, a) => (a < cfg.accounts ? [session, common, ...families.map(weekOf)] : [session, weekOf(families[0] ?? "fable")]));
  const first = specs.map((list) => { const end = from + int(1, WEEK / HOUR) * HOUR; return list.map((s) => new Limit(s, mark, s.length === FIVE ? undefined : cfg.sameEnd || s === common ? end : from + int(1, WEEK / HOUR) * HOUR)); });
  const quiet = first.map(() => cfg.idle && draw() < 0.6 ? Array.from({ length: int(1, 4) }, () => { const at = from + draw() * (until - from); return [at, at + int(3, 72) * HOUR] as const; }) : []);
  // Away only after the weeks that count.
  const away = first.map((_, a) => cfg.away && a > 0 && draw() < 0.3 && last - until > 40 * MIN ? ([until + 5 * MIN, until + (5 + int(5, 30)) * MIN] as const) : undefined);
  let requests: Request[] = [];
  const work = (account: number, at: number, model: number, five: number, seven: number): Request => ({ account, at, ends: [], family: models[model]![1], five, model, own: seven * mix[model]!.week, seven });
  for (const [a] of first.entries()) {
    const size = sizeOf[a]!, goal = (size * cfg.load * (0.5 + draw()) * 10_000 * (until - from)) / WEEK; let planned = 0;
    for (let i = 0; i < 6000 * size && planned < goal; i += 1) {
      const day = from + int(0, Math.floor((until - from) / DAY) - 1) * DAY, at = Math.floor(day + (draw() < 0.85 ? 8 * HOUR + draw() * 10 * HOUR : draw() * DAY));
      const age = (at - start) / DAY, awake = mix.map((m) => (age >= m.rests[0]! && age < m.rests[0]! + m.rests[1]! ? 0 : m.share)), sum = awake.reduce((x, y) => x + y, 0);
      if (sum === 0) continue;
      let at2 = draw() * sum, model = 0; while (at2 > awake[model]! && model < awake.length - 1) { at2 -= awake[model]!; model += 1; }
      const seven = cfg.lumpy && draw() < 0.3 ? 100 + 500 * draw() : 3 + 60 * draw() ** 2, five = Math.min(7500, seven * mix[model]!.ratio);
      planned += seven;
      if (!quiet[a]!.some(([x, y]) => at >= x && at < y)) requests.push(work(a, at, model, five, seven));
    }
  }
  if (cfg.steady) for (let at = start + 1000 + MIN; at < start + WEEK + 1000; at += MIN) requests.push(work(0, at - 500, 0, 0.2 * mix[0]!.ratio, 0.2));
  requests.sort((x, y) => x.at - y.at);
  const ats: number[] = []; for (let at = from + 1000; at <= last; at += MIN) ats.push(at);
  const answers = first.map(() => { let seen = 0; return ats.map((at) => (seen = Math.max(seen, at - Math.floor(draw() * cfg.age)))); });
  // A date that moves, as in public answers: all limits of one answer share a fraction of a second, and each of them
  // lies that much after its true end or a second before that.
  const moves = first.map((l) => (group === "moving" ? ats.map(() => { const part = Math.floor(own() * 1000); return l.map(() => part - (own() < 0.5 ? 1000 : 0)); }) : []));
  const shift = (a: number, i: number, k: number) => group === "moving" ? moves[a]![i]![k]! : cfg.dates === "late" ? cfg.off : cfg.dates === "early" ? -cfg.off : 0;
  const fails = first.map(() => new Set(cfg.missing ? Array.from({ length: int(1, 12) }, () => int(10, ats.length - 10)) : []));
  // A wait after a refusal: one to ten in a pool, each a few minutes, on any account.
  const waits = first.map(() => new Set<number>());
  if (group === "waits") for (let n = 1 + Math.floor(own() * 10); n > 0; n -= 1) { const i = 1500 + Math.floor(own() * (ats.length - 2000)), many = 1 + Math.floor(own() * 9), set = waits[Math.floor(own() * cfg.accounts)]!; for (let k = 0; k < many; k += 1) set.add(i + k); }

  let heavy = 0;
  const round = cfg.rounds === "down" ? Math.floor : cfg.rounds === "up" ? Math.ceil : Math.round, percent = (used: number) => Math.min(10_000, 100 * round((used * sees) / 100));
  // What Claude does and what each capture stores of it.
  const run = () => {
    const now = first.map((l) => l.map((x) => x.copy())), byAccount = first.map((): Request[] => []);
    for (const r of requests) if (!r.gone) byAccount[r.account]!.push(r);
    const stored = first.map((_, a) => {
      let next = 0, emptied = group !== "early"; const limits = now[a]!, mine = byAccount[a]!, size = sizeOf[a]!; let opening: Limit[] | undefined;
      const open = () => (opening ??= limits.map((x) => { x.pass(start); return x.copy(); }));
      const empty = (at: number) => { if (emptied || at < refill) return; emptied = true; for (const x of limits) { x.pass(refill); x.used = 0; if (x.spec.length === FIVE || cfg.early === "starts anew") x.end = undefined; } };
      const spendTo = (at: number) => { for (; next < mine.length && mine[next]!.at <= at; next += 1) { const r = mine[next]!; if (r.at >= start) open(); empty(r.at); for (const x of limits) x.pass(r.at); if (limits.some((x) => x.used + costOf(r, x.spec) / size > 10_000)) { r.gone = true; continue; } for (const x of limits) x.spend(r.at, costOf(r, x.spec) / size); r.ends = limits.map((x) => (needs(r, x.spec) ? x.end! : Infinity)); } };
      const rows = ats.map((at, i) => {
        const seen = answers[a]![i]!; spendTo(seen); if (seen >= start) open(); empty(seen); for (const x of limits) x.pass(seen);
        if (away[a] && seen >= away[a]![0] && seen < away[a]![1]) return { kind: "away" as const, seen, windows: [] };
        const windows = limits.map((x, k) => ({ left: 10_000 - percent(x.used), resetAt: x.end === undefined || (cfg.hidden && x.used === 0) ? null : x.end + shift(a, i, k) }));
        return { kind: windows.some((w) => w.resetAt !== null && w.resetAt <= at) ? ("dropped" as const) : ("ok" as const), seen, windows };
      });
      return { opening: open(), rows };
    });
    // A failed read only where no other minute around lacks the account.
    for (const [a, { rows }] of stored.entries()) for (const i of fails[a]!) if ([-4, -3, -2, -1, 0, 1, 2, 3, 4].every((d) => rows[i + d]?.kind === "ok")) rows[i] = { ...rows[i]!, kind: "failed" as any, windows: [] };
    return stored;
  };
  // Requests between two answers in a row that together take over 80 % of a limit fit nowhere: such ones never happened.
  for (const [a, list] of answers.entries()) {
    let k = 0, five = 0, seven = 0, first = 0; const of = new Map<Family, number>();
    for (const r of requests) if (r.account === a) { while (k < list.length && list[k]! < r.at) k += 1; if (k !== first) { first = k; five = 0; seven = 0; of.clear(); } const fam = of.get(r.family) ?? 0, most = 8000 * sizeOf[a]!; if (five + r.five > most || seven + r.seven > most || fam + r.own > most) { r.gone = true; heavy += 1; } else { five += r.five; seven += r.seven; of.set(r.family, fam + r.own); } }
  }
  // Nor did use that nobody saw before its period ended.
  let stored = run(), unseen = 0;
  for (let pass = 0; pass < 12; pass += 1) {
    let changed = false; const seenBy = stored.map(({ rows }) => rows.filter((r) => r.kind === "ok").map((r) => r.seen));
    for (const r of requests) {
      if (r.gone || r.at > last) continue;
      const list = seenBy[r.account]!; let lo = 0, hi = list.length; while (lo < hi) { const m = (lo + hi) >> 1; if (list[m]! < r.at) lo = m + 1; else hi = m; }
      if (list[lo] === undefined || list[lo]! >= Math.min(...r.ends)) { r.gone = true; changed = true; unseen += 1; }
    }
    if (!changed) break;
    stored = run();
  }
  requests = requests.filter((r) => !r.gone);

  const cache = new Map(), layouts = new Map<string, any>();
  // A finished request takes its booking off its own limits until an answer covers it. One that runs is only reserved.
  const ended = first.map((_, a) => requests.filter((r) => r.account === a)), done = first.map(() => 0);
  const bookingsAt = (a: number, seen: number, at: number) => {
    const list = ended[a]!; let k = done[a]!; while (k < list.length && list[k]!.at < seen) k += 1; done[a] = k;
    const off = specs[a]!.map(() => 0), reserved = specs[a]!.map(() => 0); let streams = 0;
    for (; k < list.length && list[k]!.at <= at + MIN; k += 1) { const r = list[k]!, over = r.at <= at; if (!over) streams += 1; for (const [n, s] of specs[a]!.entries()) if (needs(r, s)) (over ? off : reserved)[n]! += cfg.booked; }
    return { off, reserved, streams: Math.min(7, streams) };
  };
  const history = ats.map((at, i) => {
    const slots = stored.map(({ rows }, a) => { const r = rows[i]!, ok = r.kind === "ok"; return { held: ok && waits[a]!.has(i), ok, r }; });
    const key = slots.map((s) => (s.held ? "h" : s.ok ? "o" : s.r.kind === "away" ? "a" : "x")).join("");
    let known = layouts.get(key);
    if (!known) {
      const list = slots.flatMap(({ r, ok, held }, a) => models.map(([model]) => ({ account: `slot-${a}`, billing: "quota" as const, connected: r.kind !== "away", healthy: ok && !held, maxStreams: 8, model, observedAt: r.seen, provider: "claude", streams: 0, ...(!ok && r.kind !== "away" && { unavailable: true as const }), windows: ok ? r.windows.map((w, k) => ({ bucket: `slot-${a}-${specs[a]![k]!.name}`, cadence: "fixed" as const, claudeWindow: specs[a]![k]!.name as any, kind: "quota" as const, limit: 10_000, observedAt: r.seen, periodMs: specs[a]![k]!.length, remaining: w.left, reserved: 0, resetAt: w.resetAt, shared: false, unit: "basis_points" as const })) : [] })));
      known = { order: ranks(list as any), raw: decodeCapture(encodeCapture({ at, regular: true, routes: list } as any)) }; layouts.set(key, known);
    }
    const flat = slots.map(({ r, ok }, a) => { const own = bookingsAt(a, r.seen, at); return { seen: r.seen, streams: own.streams, windows: ok ? r.windows.map((w, k) => { const left = Math.max(0, w.left - own.off[k]!); return { left, reserved: Math.min(left, own.reserved[k]!), resetAt: w.resetAt ?? -1 }; }) : [] }; });
    return openCapture({ ...known.raw, at, routes: flat.flatMap((s) => [{ observedAt: s.seen }, ...s.windows.map(() => ({ observedAt: s.seen }))]), values: flat.flatMap((s) => [s.streams, ...s.windows.flatMap((w) => [w.left, w.reserved, w.resetAt])]) }, known.order, cache);
  });
  const missed = stored.slice(0, cfg.accounts).map(({ rows }) => rows.map((r, i) => (r.kind === "ok" ? undefined : `${r.kind} ${i}`)).filter(Boolean).length);
  return { cfg, heavy, history, mark, missed, opening: stored.slice(0, cfg.accounts).map((s) => s.opening), requests: requests.filter((r) => r.account < cfg.accounts && r.at >= start && r.at < until), sizeOf, specs: specs.slice(0, cfg.accounts), unseen, until };
};
type Pool = ReturnType<typeof make>;
type Rule = "rate" | "fullest" | "free";

/** What the true work needs. */
export const truthOf = ({ cfg, mark, opening, requests, sizeOf, specs }: Pool, times: number) => {
  // A further account is like the first one, which the prices name.
  const size = (i: number) => (i < cfg.accounts ? sizeOf[i]! : sizeOf[0]!);
  // How many requests find no account, each for as many people as the team has grown by. Stops at the first unless all count.
  const refused = (count: number, rule: Rule, room: number, all = false, list: readonly Load[] = requests, strict = false) => {
    let without = 0; const kinds = specs[0]!, n = kinds.length;
    const left = new Float64Array(count * n), end = new Float64Array(count * n).fill(-1);
    for (let i = 0; i < count; i += 1) for (let k = 0; k < n; k += 1) { const own = opening[i]?.[k], base = own ?? (kinds[k]!.length === WEEK ? opening[0]![k] : undefined); left[i * n + k] = own ? Math.max(0, room - own.used) : room; end[i * n + k] = base?.end ?? -1; }
    const cost = new Float64Array(n), wants = kinds.map(() => true);
    for (const r of list) {
      for (let k = 0; k < n; k += 1) { cost[k] = costOf(r, kinds[k]!); wants[k] = strict || needs(r, kinds[k]!); }
      for (let i = 0; i < count * n; i += 1) if (end[i]! >= 0 && r.at >= end[i]!) { const week = kinds[i % n]!.length === WEEK; left[i] = room; end[i] = week ? end[i]! + WEEK * (1 + Math.floor((r.at - end[i]!) / WEEK)) : -1; }
      for (let t = 0; t < times; t += 1) {
        let best = -1, score = -Infinity;
        for (let i = 0; i < count; i += 1) {
          let value = Infinity, fits = true, empty = false;
          for (let k = 0; k < n; k += 1) {
            const j = i * n + k, l = left[j]!;
            if (l < cost[k]! / size(i)) { fits = false; break; }
            if (!wants[k]) { empty ||= l <= 0; continue; }
            value = Math.min(value, rule === "rate" ? l / Math.max(1, (end[j]! < 0 ? kinds[k]!.length : end[j]! - r.at) / MIN) : rule === "free" ? l : -l);
          }
          // An account with another family's week used up is only a last resort.
          if (fits && empty) value -= 1e9;
          if (fits && value > score) { score = value; best = i; }
        }
        if (best < 0) { without += 1; if (!all) return without; continue; }
        for (let k = 0; k < n; k += 1) { const j = best * n + k; left[j]! -= cost[k]! / size(best); if (kinds[k]!.length === FIVE && end[j]! < 0 && cost[k]! > 0) end[j] = Math.floor(r.at / mark) * mark + FIVE; }
      }
    }
    return without;
  };
  const heaviest = Math.max(...Array.from({ length: cfg.weeks }, (_, w) => requests.reduce((s, r) => (r.at >= start + w * WEEK && r.at < start + (w + 1) * WEEK ? s + r.seven : s), 0)));
  // The plan promises that the pool holds its heaviest calendar week as such, so that is part of what is needed.
  const room = sizeOf.slice(0, cfg.accounts).reduce((s, x) => s + x, 0), week = cfg.accounts + Math.max(0, Math.ceil(((heaviest * times) / 8000 - room) / sizeOf[0]!));
  const need = (rule: Rule, strict = false) => { let n = week; while (n < 400 && refused(n, rule, 8000, false, requests, strict) > 0) n += 1; return n; };
  // What the pool's own order gets by with, without the promise about the calendar week. Goes down until it doesn't fit.
  const fits = (from: number) => { let n = from; while (n > 1 && refused(n - 1, "rate", 8000) === 0) n -= 1; return n; };
  const kept = (count: number) => { if (refused(count, "rate", 10_000) > 0) return -1; let k = 20; while (k > 0 && refused(count, "rate", 10_000 - 100 * k) > 0) k -= 1; return k; };
  const lost = (count: number) => refused(count, "rate", 10_000, true);
  // The largest share that can stay free with today's accounts.
  const free = (rule: Rule) => { const most = Math.max(0, Math.floor(100 - (heaviest * times) / (room * 100))); for (let k = most; k > 0; k -= 1) if (refused(cfg.accounts, rule, 10_000 - 100 * k) === 0) return k; return refused(cfg.accounts, rule, 10_000) === 0 ? 0 : -1; };
  // What an account lost between two captures, placed as one load, as the plan does. Tells a cause, never part of the verdict.
  const asLoads = () => { const loads = new Map<string, Load & { five: number; seven: number; own: number }>(); for (const r of requests) { const at = start + 1000 + Math.ceil((r.at - start - 1000) / MIN) * MIN, key = `${r.account} ${at} ${r.family}`, own = loads.get(key) ?? { at, family: r.family, five: 0, own: 0, seven: 0 }; own.five += r.five; own.seven += r.seven; own.own += r.own; loads.set(key, own); } const list = [...loads.values()].sort((x, y) => x.at - y.at); let n = week; while (n < 400 && refused(n, "rate", 8000, false, list) > 0) n += 1; return n; };
  return { asLoads, fits, free, kept, lost, need, week };
};

/** What the planner's own steps say about a pool without a number: the first minute it refuses, and what was going on then. */
const whyNone = ({ cfg, history, until }: Pool) => {
  const rows = keepApart(settleBalances(bridgeReadings(history)).rows).rows, inspect: any = inventory(rows.at(-1)!);
  if (inspect.reason) return `the last minute is refused: ${inspect.reason}`;
  const frames: any[] = [];
  for (const row of rows) if (row.at >= start && row.at < until) { const f = inspect(row, cfg.people); if (f.reason) { const plain = row.routes.filter((r: any) => !r.healthy || r.unavailable || !r.windows.length); return `the minute ${((row.at - start) / HOUR).toFixed(2)} h is refused: ${f.reason} (${[...new Set(plain.map((r: any) => `${r.account} ${r.unavailable ? "not read" : r.connected ? "waits" : "away"}`))].join(", ") || "all read"})`; } frames.push(f); }
  const ranges = Array.from({ length: cfg.weeks }, (_, k) => ({ from: start + k * WEEK, to: start + (k + 1) * WEEK })), usage: any = measureUsage(frames, ranges as any, () => cfg.people);
  if (!usage.reason) return "every minute and all use is accepted";
  // The first two minutes in a row whose balances or dates don't go together.
  for (let i = 1; i < frames.length; i += 1) for (const s of frames[i].slots) for (const c of s.counters) { const [a, z] = [frames[i - 1], frames[i]].map((f) => f.values.slice(c.offset, c.offset + 4)); const same = a[3] === z[3]; if (same ? z[1] > a[1] : a[3] !== -1 && !(a[3] - MIN <= z[0] && (z[3] === -1 || z[3] - c.period >= a[3] - MIN))) return `${usage.reason}: ${s.account} ${c.name} at ${((frames[i].at - start) / HOUR).toFixed(2)} h, left ${a[1]} then ${z[1]}, ${same ? "same date" : z[3] === -1 ? "the date is gone" : `the date moves by ${z[3] - a[3]} ms`}`; }
  return `${usage.reason}: not in two minutes in a row`;
};

if (process.argv[1]?.endsWith("claude-sweep.ts")) {
  const [first, count] = process.argv.slice(2).map(Number); let done = 0;
  for (let seed = first!; seed < first! + count!; seed += 1) {
    const began = performance.now(), pool = make(seed), { cfg } = pool;
    // The team as it is, twice and three times as large. The largest pools only grow to twice, the plan of three takes too long.
    const sizes = cfg.accounts > 25 ? 2 : 3;
    const evidence = evidenceFor(pool.history, cfg.people, "claude", "slot-0"), made = performance.now();
    const plan = prepareCapacity(evidence, Array.from({ length: sizes - 1 }, () => cfg.people), false, true);
    const stages = projectCapacity(plan.request, plan.verify, "exhausted").stages, dial: any = gaugeView(prepareCapacity(evidence, [], true)).providers[0], planned = performance.now();
    console.log(`POOL seed ${seed} | ${Object.entries(cfg).filter(([, v]) => v !== undefined).map(([k, v]) => `${k} ${v === "" ? "no" : typeof v === "number" ? Math.round(v * 100) / 100 : v}`).join(", ")} | ${pool.requests.length} requests, ${pool.unseen} unseen and ${pool.heavy} too heavy taken out`);
    let none = false;
    for (const [i, stage] of stages.entries()) {
      const row: any = stage.providers[0], times = i + 1, truth = truthOf(pool, times), rate = truth.need("rate"), least = Math.min(rate, truth.need("fullest"), truth.need("free")), required: number | undefined = row.required ?? undefined;
      if (stage.headcount !== cfg.people * times) throw new Error("Wrong team size");
      if (required === undefined) { none = true; console.log(`NONE seed ${seed} x${times} | needs ${least} routed ${rate} | minimum ${row.minimumAccounts ?? "none"} | ${row.quality}: ${row.reason}`); continue; }
      const lost = truth.lost(required), kept = truth.kept(required);
      // How many accounts can go before a request is refused or less than half of the reserve is left.
      let spare = 0; if (lost === 0 && kept >= 10) while (required - spare > 1 && truth.kept(required - spare - 1) >= 10) spare += 1; else spare = -1;
      // With another family's week counted for everybody, as the plan does, so that its share of "too many" shows.
      const strict = cfg.weeksOf === "none" ? least : Math.min(truth.need("rate", true), truth.need("fullest", true), truth.need("free", true));
      const cause = required < least ? ` | placed by the minute ${truth.asLoads()}` : "";
      console.log(`SIZE seed ${seed} x${times} | says ${required} needs ${least} routed ${rate} week ${truth.week} strict ${strict} fits ${truth.fits(rate)} | lost ${lost} kept ${kept} spare ${spare}${cause}`);
      if (tight) { const n = rate, less = n - 1; console.log(`TIGHT seed ${seed} x${times} | ${n} accounts: lost ${truth.lost(n)} kept ${truth.kept(n)} | ${less} accounts: lost ${truth.lost(less)} kept ${truth.kept(less)}`); }
    }
    const one = truthOf(pool, 1);
    console.log(`DIAL seed ${seed} | says ${dial?.sparePercent ?? "none"} state ${dial?.state}${dial?.upperBound ? " at most" : ""} | true ${Math.max(one.free("rate"), one.free("fullest"), one.free("free"))} routed ${one.free("rate")}${dial?.sparePercent === undefined ? ` | ${dial?.reason ?? "no reason shown"}` : ""}`);
    if (none || dial?.sparePercent === undefined) console.log(`WHY seed ${seed} | ${whyNone(pool)}`);
    done += 1; console.log(`TIME seed ${seed} | made ${Math.round(made - began)} planned ${Math.round(planned - made)} compared ${Math.round(performance.now() - planned)} ms`);
  }
  console.log(`END ${done} of ${count}`);
}
