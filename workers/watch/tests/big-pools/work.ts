// The accounts of a pool, what people do with them, and when each is read.
import { start } from "../claude-data.ts";
import { choices } from "./config.ts";
import type { Config } from "./config.ts";
import {
  DAY,
  FIVE,
  HOUR,
  Limit,
  MIN,
  TEN,
  WEEK,
  WHOLE,
  item,
  sum,
} from "./model.ts";
import type { Draw, Family, Request, Spec } from "./model.ts";

const catalog: readonly (readonly [string, Family])[] = [
  ["claude-opus-5-6", "opus"],
  ["claude-sonnet-5-6", "sonnet"],
  ["claude-fable-5-2", "fable"],
  ["claude-haiku-5-5", "other"],
];
const session: Spec = { length: FIVE, name: "five_hour" };
const common: Spec = { length: WEEK, name: "seven_day" };
const weeksOfFamilies = {
  fable: { family: "fable", length: WEEK, name: "seven_day_fable" },
  opus: { family: "opus", length: WEEK, name: "seven_day_opus" },
  sonnet: { family: "sonnet", length: WEEK, name: "seven_day_sonnet" },
} as const satisfies Record<string, Spec>;
const familiesOf = {
  fable: ["fable"],
  none: [],
  "opus sonnet": ["opus", "sonnet"],
  sonnet: ["sonnet"],
} as const satisfies Record<
  Config["weeksOf"],
  readonly (keyof typeof weeksOfFamilies)[]
>;

type Span = readonly [number, number];
const within = ([from, to]: Span, at: number) => at >= from && at < to;

// Each model takes the limits in a ratio of its own, does its own share and can
// rest for days.
const drawMix = (cfg: Config, draw: Draw) => {
  const ratio = Math.min(15, Math.max(4, cfg.ratio * (0.7 + 0.6 * draw())));
  const share = 0.05 + draw() ** 2;
  let rests: Span = [0, 0];
  if (draw() < 0.4) {
    const first = draw() * cfg.weeks * 7;
    rests = [first, first + (1 + draw() * 5)];
  }
  return { ratio, rests, share, week: 1 + draw() };
};

export const layOut = (cfg: Config, draw: Draw) => {
  const { int } = choices(draw);
  const families: readonly (keyof typeof weeksOfFamilies)[] =
    familiesOf[cfg.weeksOf];
  const hasWeek = ([, family]: (typeof catalog)[number]) =>
    families.some((f) => f === family);
  // Every family with a week of its own is used, so that its week matters.
  const models = [
    ...catalog.filter(hasWeek),
    ...catalog.filter((m) => !hasWeek(m)).toSorted(() => draw() - 0.5),
  ].slice(0, Math.max(cfg.models, families.length));
  const mix = models.map(() => drawMix(cfg, draw));
  const from = start - DAY;
  const until = start + cfg.weeks * WEEK;
  const last = until + int(5, 300) * MIN;
  // The seat without a common week comes last. The plan leaves it and its use
  // out, and so does the count of what is needed.
  const specs = Array.from({ length: cfg.accounts }, (): readonly Spec[] => [
    session,
    common,
    ...families.map((f) => weeksOfFamilies[f]),
  ]);
  if (cfg.seat) {
    specs.push([session, weeksOfFamilies[families[0] ?? "fable"]]);
  }
  const someHour = () => from + int(1, WEEK / HOUR) * HOUR;
  const limits = specs.map((list) => {
    const end = someHour();
    return list.map((s) => {
      if (s.length === FIVE) {
        return new Limit(s, TEN);
      }
      return new Limit(s, TEN, cfg.sameEnd || s === common ? end : someHour());
    });
  });
  return { from, last, limits, mix, models, specs, until };
};
export type Layout = ReturnType<typeof layOut>;

const drawQuiet = (cfg: Config, { from, until }: Layout, draw: Draw) => {
  const { int } = choices(draw);
  if (!(cfg.idle && draw() < 0.6)) {
    return [];
  }
  return Array.from({ length: int(1, 4) }, (): Span => {
    const at = from + draw() * (until - from);
    return [at, at + int(3, 72) * HOUR];
  });
};

/** Away only after the weeks that count. */
const drawAway = (cfg: Config, { last, until }: Layout, draw: Draw) =>
  cfg.away && draw() < 0.3 && last - until > 40 * MIN
    ? ([until + 5 * MIN, until + (5 + choices(draw).int(5, 30)) * MIN] as const)
    : undefined;

// Which model a request goes to, by the shares of those that don't rest.
const drawModel = ({ mix }: Layout, at: number, draw: Draw) => {
  const age = (at - start) / DAY;
  const awake = mix.map((m) => (within(m.rests, age) ? 0 : m.share));
  const all = sum(awake);
  if (all === 0) {
    return;
  }
  let left = draw() * all;
  let model = 0;
  while (left > item(awake, model) && model < awake.length - 1) {
    left -= item(awake, model);
    model += 1;
  }
  return model;
};

const drawRequests = (
  cfg: Config,
  layout: Layout,
  account: number,
  quiet: readonly Span[],
  draw: Draw
) => {
  const { from, mix, models, until } = layout;
  const { int } = choices(draw);
  const goal = (cfg.load * (0.5 + draw()) * WHOLE * (until - from)) / WEEK;
  const requests: Request[] = [];
  let planned = 0;
  for (let i = 0; i < 6000 && planned < goal; i += 1) {
    const day = from + int(0, Math.floor((until - from) / DAY) - 1) * DAY;
    const at = Math.floor(
      day + (draw() < 0.85 ? 8 * HOUR + draw() * 10 * HOUR : draw() * DAY)
    );
    const model = drawModel(layout, at, draw);
    if (model === undefined) {
      continue;
    }
    const { ratio, week } = item(mix, model);
    // Most take a fraction of a percent. In some pools a few take a large part.
    const seven =
      cfg.lumpy && draw() < 0.3 ? 100 + 500 * draw() : 3 + 60 * draw() ** 2;
    planned += seven;
    if (!quiet.some((span) => within(span, at))) {
      requests.push({
        account,
        at,
        ends: [],
        family: item(models, model)[1],
        five: Math.min(7500, seven * ratio),
        from: at,
        own: seven * week,
        seven,
        shown: [],
      });
    }
  }
  return requests;
};

// A small request every minute of a week, always with the same booking.
const steadyRequests = ({ mix, models }: Layout) => {
  const { ratio, week } = item(mix, 0);
  const requests: Request[] = [];
  for (let at = start + 1000 + MIN; at < start + WEEK + 1000; at += MIN) {
    requests.push({
      account: 0,
      at: at - 500,
      ends: [],
      family: item(models, 0)[1],
      five: 0.2 * ratio,
      from: at - 500,
      own: 0.2 * week,
      seven: 0.2,
      shown: [],
    });
  }
  return requests;
};

/** What the accounts do, before anything keeps them from it. */
export const drawWork = (cfg: Config, layout: Layout, draw: Draw) => {
  const quiet = layout.limits.map(() => drawQuiet(cfg, layout, draw));
  const away = layout.limits.map((_, a) =>
    a > 0 ? drawAway(cfg, layout, draw) : undefined
  );
  const requests = quiet.flatMap((spans, a) =>
    drawRequests(cfg, layout, a, spans, draw)
  );
  if (cfg.steady) {
    requests.push(...steadyRequests(layout));
  }
  return { away, requests: requests.toSorted((x, y) => x.at - y.at) };
};

// The page is asked 25 to 35 minutes after each answer. In some pools it refuses
// one to three times, for two to ten hours.
const drawPages = (cfg: Config, { from, last }: Layout, free: Draw) => {
  const refuses = Array.from({ length: cfg.silent }, (): Span => {
    const at = from + free() * (last - from);
    return [at, at + (2 + 8 * free()) * HOUR];
  });
  const pages = [from];
  if (cfg.figures !== "answers") {
    return pages;
  }
  let at = from;
  while (at < last) {
    at += (25 + 10 * free()) * MIN;
    for (const span of refuses) {
      if (within(span, at)) {
        [, at] = span;
      }
    }
    pages.push(Math.floor(at));
  }
  return pages;
};

/** When each minute is stored, and how old each account's reading is then. */
export const drawReadings = (
  cfg: Config,
  layout: Layout,
  { draw, free, own }: Record<"draw" | "free" | "own", Draw>
) => {
  const { from, last, limits } = layout;
  const { int } = choices(draw);
  const ats: number[] = [];
  for (let at = from + 1000; at <= last; at += MIN) {
    ats.push(at);
  }
  const answers = limits.map(() => {
    let seen = 0;
    return ats.map((at) => {
      seen = Math.max(seen, at - Math.floor(draw() * cfg.age));
      return seen;
    });
  });
  // A date moves, as in public answers: all limits of one answer share a
  // fraction of a second, and each lies that much after its true end or a second
  // before that.
  const moves = limits.map((list) =>
    cfg.figures === "answers"
      ? []
      : ats.map(() => {
          const part = Math.floor(own() * 1000);
          return list.map(() => part - (own() < 0.5 ? 1000 : 0));
        })
  );
  const pages = limits.map(() => drawPages(cfg, layout, free));
  const fails = limits.map(
    () =>
      new Set(
        cfg.missing
          ? Array.from({ length: int(1, 12) }, () => int(10, ats.length - 10))
          : []
      )
  );
  return { answers, ats, fails, moves, pages };
};
export type Readings = ReturnType<typeof drawReadings>;
