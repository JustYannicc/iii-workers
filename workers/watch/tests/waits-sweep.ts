// Made-up Claude pools whose accounts wait after a refusal, each planned three ways and compared with what its maker knows.
//   WAITS=empty|emptybest: a request fills a limit, the next one is refused, and the account waits until that limit ends.
//     Then there is no fixed wait in the true count: an empty account serves nobody there anyway.
//   WAITS=single|busy|long|pair|gone node waits-sweep.ts <first seed> <how many>
//   none:    the same pool without a wait     ignored: the waits happened, the plan doesn't know     marked: the plan as built
// The pools are D343's. What a pool needs is counted here from the true requests and clocks, without the planner's code:
// an account that waits takes no request then, and an added one never waits.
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
import { recapture } from "../src/capture-format.ts";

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

interface Wait { from: number; to: number }
export const make = (seed: number, kind = "none") => {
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
  // Waits, drawn by themselves, so that the pool stays the same. 60 seconds is what the gateway takes without a time.
  const chance = random(seed * 7_368_787 + 5), waits: Wait[][] = first.map(() => []);
  const inDay = () => start + Math.floor(chance() * cfg.weeks * 7) * DAY + 8 * HOUR + chance() * 9 * HOUR, who = () => Math.floor(chance() * cfg.accounts);
  const add = (a: number, from: number, long: number) => waits[a]!.push({ from: Math.floor(from), to: Math.floor(from + long) });
  if (kind === "single") for (let n = 1 + Math.floor(chance() * 10); n > 0; n -= 1) add(who(), inDay(), MIN);
  // A rush: for 10 to 40 minutes on one to five days, up to half of the accounts refuse again and again.
  if (kind === "busy") for (let n = 1 + Math.floor(chance() * 5); n > 0; n -= 1) { const from = inDay(), long = (10 + 30 * chance()) * MIN, hit = first.slice(0, cfg.accounts).map((_, a) => a).filter(() => chance() < 0.5); for (const a of hit) for (let at = from + chance() * 5 * MIN; at < from + long; at += (1 + 6 * chance()) * MIN) { const w = chance() < 0.6 ? MIN : (1 + 4 * chance()) * MIN; add(a, at, w); at += w; } }
  if (kind === "long") for (let n = 1 + Math.floor(chance() * 3); n > 0; n -= 1) add(who(), inDay(), (1 + 4 * chance()) * HOUR);
  // Two accounts at once, for hours.
  if (kind === "pair") for (let n = 1 + Math.floor(chance() * 3); n > 0; n -= 1) { const a = who(), from = inDay(), long = (1 + 4 * chance()) * HOUR; add(a, from, long); add((a + 1) % cfg.accounts, from + chance() * 10 * MIN, long); }
  // The counter-check: one account serves nobody in all these weeks, so ignoring it has to name too few.
  if (kind === "gone") add(1, from, last - from);
  for (const list of waits) list.sort((x, y) => x.from - y.from);
  const rests = (a: number, at: number) => waits[a]?.some((w) => w.from <= at && at < w.to) ?? false;
  // The others serve what a waiting account would have. Nobody is served while all of them wait.
  let nobody = 0;
  for (const r of requests) if (r.account < cfg.accounts && rests(r.account, r.at)) { let a = r.account; for (let k = 1; k <= cfg.accounts && rests(a, r.at); k += 1) a = (r.account + k) % cfg.accounts; if (rests(a, r.at)) { r.gone = true; nobody += 1; } else r.account = a; }
  // Whether a person got a refusal. Each wait begins with one request that is refused and tries one more account. If that
  // one is about to refuse as well, it is the answer. The pool can't know that before, so any free account may be picked.
  // How close together two accounts have to be for that is a guess, so it is counted for five seconds and for a minute.
  const starts = waits.flatMap((list, a) => list.map((w) => ({ a, at: w.from }))).sort((x, y) => x.at - y.at);
  const refusedTwice = (near: number) => { let twice = 0; const used = new Set<number>();
  for (const [i, x] of starts.entries()) { if (used.has(i)) continue; const free = first.slice(0, cfg.accounts).map((_, a) => a).filter((a) => a !== x.a && !rests(a, x.at)); if (free.length === 0) { twice += 1; continue; } const next = free[Math.floor(chance() * free.length)]!, also = starts.findIndex((y, j) => j > i && y.a === next && y.at - x.at < near); if (also !== -1) { twice += 1; used.add(also); } }
    return twice; };
  const twice = refusedTwice(5000), close = refusedTwice(MIN);

  let heavy = 0;
  const round = cfg.rounds === "down" ? Math.floor : cfg.rounds === "up" ? Math.ceil : Math.round, percent = (used: number) => (used >= 9_999.99 ? 10_000 : Math.min(10_000, 100 * round((used * sees) / 100)));
  // What Claude does and what each capture stores of it.
  const run = () => {
    const now = first.map((l) => l.map((x) => x.copy())), byAccount = first.map((): Request[] => []);
    for (const r of requests) if (!r.gone) byAccount[r.account]!.push(r);
    const stored = first.map((_, a) => {
      let next = 0, emptied = group !== "early"; const limits = now[a]!, mine = byAccount[a]!, size = sizeOf[a]!; let opening: Limit[] | undefined;
      const open = () => (opening ??= limits.map((x) => { x.pass(start); return x.copy(); }));
      const empty = (at: number) => { if (emptied || at < refill) return; emptied = true; for (const x of limits) { x.pass(refill); x.used = 0; if (x.spec.length === FIVE || cfg.early === "starts anew") x.end = undefined; } };
      const spendTo = (at: number) => { for (; next < mine.length && mine[next]!.at <= at; next += 1) { const r = mine[next]!; if (r.at >= start) open(); empty(r.at); for (const x of limits) x.pass(r.at); if (limits.some((x) => x.used + costOf(r, x.spec) / size > 10_000.01)) { r.gone = true; continue; } for (const x of limits) x.spend(r.at, costOf(r, x.spec) / size); r.ends = limits.map((x) => (needs(r, x.spec) ? x.end! : Infinity)); } };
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
  if (kind.startsWith("empty")) {
    // The provider lets a request run into a limit and refuses the next one. The pool leaves an account alone once it reads 0.
    const live = first.map((l) => l.map((x) => x.copy())), at0 = first.map(() => 0), shown = live.map((l) => l.map(() => 10_000)), until0 = first.map(() => 0);
    const n = cfg.accounts, ids = Array.from({ length: n }, (_, a) => a);
    const order = (a: number, r: Request) => Math.min(...live[a]!.map((x, k) => (needs(r, x.spec) ? shown[a]![k]! / Math.max(1, ((x.end ?? r.at + x.spec.length) - r.at) / MIN) : Infinity)));
    for (const r of requests) {
      if (r.account >= n || r.gone) continue;
      for (const a of ids) { const list = answers[a]!; while (at0[a]! < list.length && list[at0[a]!]! <= r.at) { const seen = list[at0[a]!]!; for (const [k, x] of live[a]!.entries()) { x.pass(seen); shown[a]![k] = 10_000 - percent(x.used); } at0[a]! += 1; } for (const x of live[a]!) x.pass(r.at); }
      const usable = (a: number) => until0[a]! <= r.at && live[a]!.every((x, k) => shown[a]![k]! > 0 || !needs(r, x.spec));
      const best = (but = -1) => ids.filter((a) => a !== but && usable(a)).sort((x, y) => order(y, r) - order(x, r))[0];
      // Conversations stay on their account, or every request goes where most is left.
      let a: number | undefined = kind === "empty" && usable(r.account) ? r.account : best(), served = false;
      for (let tries = 0; tries < 2 && a !== undefined; tries += 1) {
        const full = live[a]!.filter((x) => needs(r, x.spec) && x.used >= 10_000);
        if (full.length === 0) { served = true; break; }
        const end = Math.max(...full.map((x) => x.end ?? r.at + MIN)); until0[a] = end; add(a, r.at, end - r.at); a = best(a);
      }
      if (!served || a === undefined) { r.gone = true; nobody += 1; continue; }
      const fits = Math.min(1, ...live[a]!.filter((x) => costOf(r, x.spec) > 0).map((x) => (10_000 - x.used) / costOf(r, x.spec)));
      if (fits <= 0) { r.gone = true; continue; }
      r.five *= fits; r.seven *= fits; r.own *= fits; r.account = a; for (const x of live[a]!) { x.spend(r.at, costOf(r, x.spec)); if (x.used > 9_999.99) x.used = 10_000; }
    }
  }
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
  if (kind.startsWith("empty")) for (const [a, list] of waits.entries()) waits[a] = list.filter((w) => stored[a]!.rows.some((row, i) => ats[i]! >= w.from && ats[i]! < w.from + 5 * MIN && row.windows.some((x) => x.left <= 300)));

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
    const slots = stored.map(({ rows }, a) => { const r = rows[i]!, ok = r.kind === "ok"; return { held: ok && rests(a, at), ok, r }; });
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
  return { cfg, close, heavy, nobody, rests, twice, waits, history, mark, missed, opening: stored.slice(0, cfg.accounts).map((s) => s.opening), requests: requests.filter((r) => r.account < cfg.accounts && r.at >= start && r.at < until), sizeOf, specs: specs.slice(0, cfg.accounts), unseen, until };
};
type Pool = ReturnType<typeof make>;
type Rule = "rate" | "fullest" | "free";

/** What the true work needs. */
export const truthOf = ({ cfg, mark, opening, requests, rests, sizeOf, specs }: Pool, times: number) => {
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
          if (i < cfg.accounts && rests(i, r.at)) continue;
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

const plain: any = new Map();
const isWait = (r: any) => r.connected && !r.healthy && r.unavailable !== true && !r.hold && r.windows.length > 0;
const without = (rows: readonly any[], which: (r: any) => boolean) => rows.map((row) => { const own = (r: any) => isWait(r) && which(r); return row.routes.some(own) ? recapture(row, row.routes.map((r: any) => (own(r) ? { ...r, healthy: true } : r)), plain) : row; });
const unmarked = (rows: readonly any[]) => without(rows, () => true);
// The older exception: a limit with less than this left explains the wait.
const excepted = (rows: readonly any[], most: number) => without(rows, (r) => r.windows.some((w: any) => w.remaining - w.reserved < most));

if (process.argv[1]?.endsWith("waits-sweep.ts")) {
  const [from, count] = process.argv.slice(2).map(Number), kind = process.env.WAITS ?? "single"; let done = 0;
  const says = (pool: Pool, history: any, sizes: number) => {
    const began = performance.now();
    const evidence = evidenceFor(history, pool.cfg.people, "claude", "slot-0"), plan = prepareCapacity(evidence, Array.from({ length: sizes - 1 }, () => pool.cfg.people), false, true);
    const dial: any = gaugeView(prepareCapacity(evidence, [], true)).providers[0];
    return { counts: projectCapacity(plan.request, plan.verify, "exhausted").stages.map((x: any) => x.providers[0].required ?? undefined), dial: dial?.sparePercent, ms: Math.round(performance.now() - began), reason: dial?.reason ?? dial?.state };
  };
  const needOf = (pool: Pool, times: number) => { const t = truthOf(pool, times); return Math.min(t.need("rate"), t.need("fullest"), t.need("free")); };
  if (kind.startsWith("empty")) {
    for (let seed = from!; seed < from! + count!; seed += 1) {
      const pool = make(seed, kind), { cfg } = pool, sizes = cfg.accounts > 25 ? 1 : 2, free = { ...pool, rests: () => false };
      const plans = { ignored: says(pool, unmarked(pool.history), sizes), marked: says(pool, pool.history, sizes), under1: says(pool, excepted(pool.history, 100), sizes), upto1: says(pool, excepted(pool.history, 101), sizes) };
      const list = pool.waits.flat(), held = pool.history.filter((row: any) => row.routes.some(isWait)).length, left = pool.history.filter((row: any) => row.routes.some((r: any) => isWait(r) && r.windows.every((w: any) => w.remaining - w.reserved >= 100))).length;
      console.log(`POOL ${kind} ${seed} | accounts ${cfg.accounts} load ${cfg.load.toFixed(2)} weeks ${cfg.weeks} rounds ${cfg.rounds} | waits ${list.length}, hours ${Math.round(list.reduce((n, w) => n + w.to - w.from, 0) / HOUR)}, minutes stored ${held}, with a percent left ${left} | refused to a person ${pool.nobody}`);
      for (let t = 1; t <= sizes; t += 1) console.log(`EMPTY ${kind} ${seed} x${t} | ignored ${plans.ignored.counts[t - 1] ?? "-"} marked ${plans.marked.counts[t - 1] ?? "-"} under1 ${plans.under1.counts[t - 1] ?? "-"} upto1 ${plans.upto1.counts[t - 1] ?? "-"} | needs ${needOf(free as any, t)}`);
      const own = truthOf(free as any, 1);
      console.log(`EDIAL ${kind} ${seed} | ignored ${plans.ignored.dial ?? "-"} marked ${plans.marked.dial ?? "-"} under1 ${plans.under1.dial ?? "-"} upto1 ${plans.upto1.dial ?? "-"} | true ${own.free("rate")}`);
      done += 1;
    }
    console.log(`END ${done} of ${count}`); process.exit(0);
  }
  for (let seed = from!; seed < from! + count!; seed += 1) {
    const calm = make(seed), pool = make(seed, kind), { cfg } = pool, sizes = cfg.accounts > 25 ? 1 : 2;
    const plans = { none: says(calm, calm.history, sizes), ignored: says(pool, unmarked(pool.history), sizes), marked: says(pool, pool.history, sizes) };
    // Here a refusal has another reason than the limit. Does the exception change a plan all the same?
    const exc = process.env.EXCEPT ? { under1: says(pool, excepted(pool.history, 100), sizes), upto1: says(pool, excepted(pool.history, 101), sizes) } : undefined;
    if (exc) { const few = pool.history.filter((row: any) => row.routes.some((q: any) => isWait(q) && q.windows.some((w: any) => w.remaining - w.reserved < 101))).length; for (let t = 1; t <= sizes; t += 1) console.log(`EXC ${kind} ${seed} x${t} | none ${plans.none.counts[t - 1] ?? "-"} marked ${plans.marked.counts[t - 1] ?? "-"} under1 ${exc.under1.counts[t - 1] ?? "-"} upto1 ${exc.upto1.counts[t - 1] ?? "-"} | needs ${needOf(pool, t)} | minutes with at most a percent ${few}`); console.log(`EXCDIAL ${kind} ${seed} | marked ${plans.marked.dial ?? "-"} under1 ${exc.under1.dial ?? "-"} upto1 ${exc.upto1.dial ?? "-"}`); }
    const list = pool.waits.flat(), most = Math.max(0, ...list.map((w) => pool.waits.filter((_, a) => pool.rests(a, w.from)).length));
    const held = pool.history.filter((row: any) => row.routes.some((r: any) => r.connected && !r.healthy && r.windows.length > 0)).length;
    console.log(`POOL ${kind} ${seed} | accounts ${cfg.accounts} load ${cfg.load.toFixed(2)} weeks ${cfg.weeks} | waits ${list.length}, together ${most}, minutes stored ${held} | refused to a person ${pool.twice + pool.nobody} or ${pool.close + pool.nobody} | requests ${calm.requests.length} then ${pool.requests.length}`);
    for (let t = 1; t <= sizes; t += 1) console.log(`SIZE ${kind} ${seed} x${t} | none ${plans.none.counts[t - 1] ?? "-"} ignored ${plans.ignored.counts[t - 1] ?? "-"} marked ${plans.marked.counts[t - 1] ?? "-"} | needs without ${needOf(calm, t)} with ${needOf(pool, t)} | together ${most}`);
    console.log(`DIAL ${kind} ${seed} | none ${plans.none.dial ?? "-"} ignored ${plans.ignored.dial ?? "-"} marked ${plans.marked.dial ?? "-"} | ${plans.marked.dial === undefined ? plans.marked.reason : "shown"}`);
    const free = (p: Pool) => { const t = truthOf(p, 1); return Math.max(t.free("rate"), t.free("fullest"), t.free("free")); };
    console.log(`TRUE ${kind} ${seed} | spare without ${free(calm)} with ${free(pool)} | says ${plans.none.dial ?? "-"} ${plans.marked.dial ?? "-"} | ms none ${plans.none.ms} marked ${plans.marked.ms}`);
    done += 1;
  }
  console.log(`END ${done} of ${count}`);
}
