// The same made-up pool with and without some minutes, by seed:
//   node gap-pools.ts <first seed> <how many>
// BURST=1 puts a large request into the last minute before each stop.
import { createHash } from "node:crypto";

import { recapture } from "../src/capture-format.ts";
import type { LayoutCache } from "../src/capture-layout.ts";
import { gaugeView } from "../src/gauge-projection.ts";
import type { Evidence } from "../src/planning.ts";
import { prepareCapacity } from "../src/prepare-capacity.ts";
import { growthBreach, projectCapacity } from "../src/projection.ts";
import type { Reading } from "../src/readings.ts";
import { make } from "./big-pools/make.ts";
import type { Pool, Stop } from "./big-pools/make.ts";
import { DAY, FIVE, HOUR, MIN, WEEK, item, random } from "./big-pools/model.ts";
import { needOf } from "./big-pools/need.ts";
import { start } from "./claude-data.ts";
import { evidenceFor } from "./session-pools.ts";

const quarter = 15 * MIN;
const say = (kind: string, seed: number, text: string) => {
  console.log(`${kind} seed ${seed} | ${text}`);
};

const kinds = [
  { name: "minute", serves: true },
  { name: "stop3", serves: false },
  { name: "stop20", serves: false },
  { name: "stop30", serves: false },
  { name: "works5", serves: true },
  { name: "works20", serves: true },
] as const;
type Kind = (typeof kinds)[number]["name"];

/** What is lost: the readings after `last` and before `next`. */
interface Gap extends Stop {
  readonly name: Kind;
  readonly serves: boolean;
}

// The readings around the longest stop lie at most half an hour apart.
const lengths = {
  minute: () => 1,
  stop3: () => 3,
  stop20: (draw: () => number) => 5 + Math.floor(15.99 * draw()),
  stop30: () => 29,
  works5: () => 5,
  works20: () => 20,
} as const satisfies Record<Kind, (draw: () => number) => number>;

// The end of one of the heaviest five hours, or any time of a week.
const timeFor = (pool: Pool, aimed: boolean, draw: () => number) => {
  const { cfg, requests } = pool;
  if (aimed) {
    const used = new Map<string, number>();
    for (const r of requests) {
      const [end] = r.ends;
      if (end !== undefined && Number.isFinite(end)) {
        const key = `${r.account} ${end}`;
        used.set(key, (used.get(key) ?? 0) + r.five);
      }
    }
    const heavy = [...used].toSorted(([, a], [, b]) => b - a).slice(0, 12);
    const own = heavy[Math.floor(draw() * heavy.length)];
    if (own) {
      return Number(own[0].split(" ")[1]);
    }
  }
  const day = start + Math.floor(draw() * cfg.weeks * 7) * DAY;
  return day + (draw() < 0.6 ? 8 + 10 * draw() : 24 * draw()) * HOUR;
};

const gapsFor = (seed: number, base: Pool): readonly Gap[] => {
  const draw = random(seed * 31_337 + 17);
  draw();
  const gaps: Gap[] = [];
  for (const { name, serves } of kinds) {
    const long = lengths[name](draw) * MIN;
    for (let tries = 0; tries < 50; tries += 1) {
      const aim = timeFor(base, seed % 2 === 1, draw);
      const from = Math.floor(aim - (seed % 2 === 1 ? draw() * long : 0));
      const to = from + long;
      // Apart from each other, so that each is a stop of its own.
      if (
        from > start + HOUR &&
        to < start + base.cfg.weeks * WEEK &&
        gaps.every(
          (g) => from > g.to + FIVE + HOUR || to < g.from - FIVE - HOUR
        )
      ) {
        gaps.push({ from, name, serves, to });
        break;
      }
    }
  }
  return gaps;
};

const burstsFor = (seed: number, base: Pool, gaps: readonly Gap[]) => {
  if (process.env.BURST !== "1") {
    return [];
  }
  const draw = random(seed * 991 + 5);
  return gaps.flatMap((gap) => {
    if (gap.serves) {
      return [];
    }
    // On an account whose five hours end during the stop.
    const near = base.requests.find(
      (r) => (r.ends[0] ?? 0) > gap.from && (r.ends[0] ?? 0) < gap.to
    );
    if (!near) {
      return [];
    }
    const at = gap.from - 1000 - Math.floor(draw() * 20_000);
    return [
      {
        account: near.account,
        at,
        family: near.family,
        five: 3000,
        from: at - 1000,
        own: 3000 / base.cfg.ratio,
        seven: 3000 / base.cfg.ratio,
      },
    ];
  });
};

const cache: LayoutCache = new Map();
// The first minute after a stop can lack some accounts.
const starting = (row: Reading, draw: () => number) => {
  const left = new Set(
    row.routes.map((r) => r.account).filter(() => draw() < 0.4)
  );
  return left.size === 0
    ? row
    : recapture(
        row,
        row.routes.map((r) =>
          left.has(r.account)
            ? { ...r, healthy: false, unavailable: true, windows: [] }
            : r
        ),
        cache
      );
};

const lose = (input: Evidence, gap: Gap, draw: () => number): Evidence => {
  // A lost minute is one reading, wherever it falls.
  const one = input.history.find((row) => row.at >= gap.from);
  const gone = (row: Reading) =>
    gap.name === "minute" ? row === one : row.at > gap.from && row.at < gap.to;
  let history = input.history.filter((row) => !gone(row));
  if (!gap.serves && draw() < 0.3) {
    const first = history.findIndex((row) => row.at >= gap.to);
    history = history.map((row, i) =>
      i === first ? starting(row, draw) : row
    );
  }
  return {
    ...input,
    counters: input.counters.filter(
      ({ bucket }) =>
        gap.serves || bucket + quarter <= gap.from || bucket > gap.to
    ),
    history,
  };
};

// How many points the largest rise across the gap has that no date explains.
const riseIn = ({ history }: Evidence, gap: Gap) => {
  const next = history.findIndex((row) => row.at >= gap.to);
  const [before, after] = [history[next - 1], history[next]];
  const rises = (before?.routes ?? []).flatMap((r) =>
    r.windows.map((w) => {
      const own = after?.routes
        .find((o) => o.account === r.account && o.model === r.model)
        ?.windows.find((o) => o.bucket === w.bucket);
      return own && own.resetAt === w.resetAt
        ? (own.remaining - w.remaining) / 100
        : 0;
    })
  );
  return Math.max(0, ...rises).toFixed(1);
};

const plansOf = (evidence: Evidence, sizes: number) => {
  const began = performance.now();
  const more = Array.from({ length: sizes - 1 }, () => {
    const [first] = evidence.roster.intervals;
    return first?.enrolled ?? 0;
  });
  const plan = prepareCapacity(evidence, more, false, true);
  const { stages } = projectCapacity(plan.request, plan.verify, "exhausted");
  const dial = item(
    gaugeView(prepareCapacity(evidence, [], true)).providers,
    0
  );
  return {
    dial:
      "sparePercent" in dial && dial.upperBound !== true
        ? dial.sparePercent
        : null,
    figures: createHash("sha256")
      .update(JSON.stringify([stages.map((s) => s.providers), dial]))
      .digest("hex")
      .slice(0, 16),
    warns: growthBreach(plan.request, "claude", plan.verify)?.breach === true,
    ms: Math.round(performance.now() - began),
    reason: item(item(stages, 0).providers, 0).reason,
    least: stages.map(
      (stage) => item(stage.providers, 0).minimumAccounts ?? null
    ),
    required: stages.map((stage) => item(stage.providers, 0).required),
  };
};

const compare = (seed: number) => {
  const plain = make(seed);
  const gaps = gapsFor(seed, plain);
  const pool = make(
    seed,
    gaps.filter((gap) => !gap.serves),
    burstsFor(seed, plain, gaps)
  );
  const { cfg } = pool;
  const sizes = cfg.accounts > 25 ? 2 : 3;
  const twinInput = evidenceFor(pool.history, cfg.people, "claude", "slot-0");
  const twin = plansOf(twinInput, sizes);
  const needs = twin.required.map((_, i) => {
    const truth = needOf(pool, i + 1);
    return Math.max(truth.need("rate"), truth.week);
  });
  say(
    "POOL",
    seed,
    `${seed % 2 === 1 ? "aimed" : "any time"} accounts ${cfg.accounts} weeks ${cfg.weeks} figures ${cfg.figures} kind ${cfg.kind} lumpy ${cfg.lumpy} | twin ${JSON.stringify(twin.required)} dial ${twin.dial} needs ${JSON.stringify(needs)} | ${twin.ms} ms`
  );
  say("TWIN", seed, `${twin.figures} warns ${twin.warns} | ${twin.reason}`);
  const draw = random(seed * 4243 + 3);
  draw();
  for (const gap of gaps) {
    const lost = lose(twinInput, gap, draw);
    const own = plansOf(lost, sizes);
    say(
      "GAP",
      seed,
      `${gap.name} ${((gap.from - start) / HOUR).toFixed(2)} h ${Math.round((gap.to - gap.from) / MIN)} min | ${JSON.stringify(own.required)} dial ${own.dial} warns ${own.warns} | rose ${riseIn(lost, gap)} | ${own.ms} ms | ${own.reason}`
    );
  }
  // Beside a filled gap a longer one in the first or last week leaves a minimum,
  // which may never be more than the exact number.
  for (const gap of gaps) {
    const week = Math.floor((gap.from - start) / WEEK);
    const edge = week === 0 ? cfg.weeks - 1 : 0;
    if (cfg.weeks < 3 || (gap.name !== "stop20" && gap.name !== "works20")) {
      continue;
    }
    const from = start + edge * WEEK + Math.floor((2 + 3 * draw()) * DAY);
    const long = {
      from,
      name: "works20",
      serves: true,
      to: from + 40 * MIN,
    } as const;
    const own = plansOf(lose(lose(twinInput, gap, draw), long, draw), sizes);
    const over = own.least.some(
      (least, i) => (least ?? 0) > (twin.required[i] ?? Infinity)
    );
    say(
      "BOUND",
      seed,
      `${gap.name} | least ${JSON.stringify(own.least)} exact ${JSON.stringify(own.required)} twin ${JSON.stringify(twin.required)}${over ? " TOO HIGH" : ""} | ${own.reason}`
    );
  }
};

const [first = 1, count = 1] = process.argv.slice(2).map(Number);
for (let seed = first; seed < first + count; seed += 1) {
  compare(seed);
}
console.log(`END ${count} of ${count}`);
