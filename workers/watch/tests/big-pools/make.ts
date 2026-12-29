// A whole pool: what its maker knows, and the minutes the plan gets to see.
import { start } from "../claude-data.ts";
import { captureAll } from "./capture.ts";
import { drawConfig } from "./config.ts";
import type { Config } from "./config.ts";
import { readAll } from "./figures.ts";
import { item } from "./model.ts";
import type { Family, Request, Stored } from "./model.ts";
import { drawWaits, passOn, runEmpty } from "./waits.ts";
import { drawReadings, drawWork, layOut } from "./work.ts";

// Requests between two readings in a row that together take over 80 % of a limit
// fit nowhere: such ones never happened. Returns how many.
const dropHeavy = (
  requests: readonly Request[],
  answers: readonly (readonly number[])[]
) => {
  const most = 8000;
  let heavy = 0;
  for (const [a, list] of answers.entries()) {
    let next = 0;
    let since = 0;
    let [five, seven] = [0, 0];
    const own = new Map<Family, number>();
    for (const r of requests.filter((q) => q.account === a)) {
      while ((list[next] ?? Infinity) < r.at) {
        next += 1;
      }
      if (next !== since) {
        since = next;
        [five, seven] = [0, 0];
        own.clear();
      }
      const family = own.get(r.family) ?? 0;
      if (
        five + r.five > most ||
        seven + r.seven > most ||
        family + r.own > most
      ) {
        r.gone = true;
        heavy += 1;
      } else {
        five += r.five;
        seven += r.seven;
        own.set(r.family, family + r.own);
      }
    }
  }
  return heavy;
};

const firstFrom = (list: readonly number[], at: number) => {
  let [low, high] = [0, list.length];
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (item(list, middle) < at) {
      low = middle + 1;
    } else {
      high = middle;
    }
  }
  return list[low];
};

// Marks the use that no reading showed before its period ended.
const dropUnseen = (
  requests: readonly Request[],
  stored: readonly Stored[],
  last: number
) => {
  const seenBy = stored.map(({ rows }) =>
    rows.filter((r) => r.kind === "ok").map((r) => r.seen)
  );
  let unseen = 0;
  for (const r of requests) {
    if (r.gone || r.at > last) {
      continue;
    }
    const seen = firstFrom(item(seenBy, r.account), r.at);
    if (seen === undefined || seen >= Math.min(...r.ends)) {
      r.gone = true;
      unseen += 1;
    }
  }
  return unseen;
};

const left = (requests: readonly Request[]) => requests.filter((r) => !r.gone);

// Reads the pool until nothing falls out any more. By the minute, use that no
// reading showed never happened. By answers that is normal, and it stays.
const settle = (
  { figures }: Config,
  drawn: readonly Request[],
  read: (requests: readonly Request[]) => Stored[],
  last: number
) => {
  let requests = drawn;
  let stored = read(requests);
  let unseen = 0;
  if (figures === "answers") {
    let before = -1;
    for (let pass = 0; pass < 6 && before !== requests.length; pass += 1) {
      before = requests.length;
      requests = left(requests);
      if (before !== requests.length) {
        stored = read(requests);
      }
    }
  } else {
    for (let pass = 0; pass < 12; pass += 1) {
      const more = dropUnseen(requests, stored, last);
      if (more === 0) {
        break;
      }
      unseen += more;
      stored = read(requests);
    }
  }
  return { requests: left(requests), stored, unseen };
};

const fresh = (list: readonly Request[]) =>
  list.map((r): Request => ({ ...r, ends: [], shown: [] }));

/** Nobody is served in this time, and every account is asked anew after it. */
export interface Stop {
  readonly from: number;
  readonly to: number;
}

/** A pool with these stops. Every minute of them is read all the same. */
export const make = (
  seed: number,
  stops: readonly Stop[] = [],
  bursts: readonly Omit<Request, "ends" | "shown">[] = []
) => {
  const { cfg, ...draws } = drawConfig(seed);
  const { draw, free } = draws;
  const layout = layOut(cfg, draw);
  const { last, limits, models, specs, until } = layout;
  cfg.models = models.length;
  const { away, requests: all } = drawWork(cfg, layout, draw);
  const drawn = [
    ...all,
    ...bursts.map((r): Request => ({ ...r, ends: [], shown: [] })),
  ]
    .filter((r) => !stops.some((s) => r.at >= s.from && r.at < s.to))
    .toSorted((a, b) => a.at - b.at);
  const drawnReadings = drawReadings(cfg, layout, draws);
  const readings = {
    ...drawnReadings,
    pages: drawnReadings.pages.map((pages) =>
      cfg.figures === "answers"
        ? [...pages, ...stops.map((s) => s.to + 1000)].toSorted((a, b) => a - b)
        : pages
    ),
  };
  const { answers, ats } = readings;
  if (cfg.figures === "answers") {
    // A request runs for ten seconds to three minutes.
    for (const r of drawn) {
      r.from = r.at - Math.floor((10 + 170 * free() ** 2) * 1000);
    }
  }
  const empties = cfg.kind === "empty" || cfg.kind === "emptybest";
  const play = (list: readonly Request[]) => {
    const waiting = drawWaits(seed, cfg, layout);
    let nobody = passOn(cfg, list, waiting);
    if (empties) {
      nobody += runEmpty(cfg, layout, list, readings, waiting);
    }
    const before = new Set(list.filter((r) => r.gone));
    const heavy = dropHeavy(list, answers);
    const result = settle(
      cfg,
      list,
      (own) => readAll(cfg, layout, own, readings, away, waiting.waits),
      last
    );
    const lost = list.map((r) => r.gone === true && !before.has(r));
    return { ...result, heavy, list, lost, nobody, waiting };
  };
  // Who is refused depends on every request before. If one of those falls out
  // afterwards, the refusal never happened, so play again without it.
  let rest: readonly Request[] = drawn;
  let played = play(fresh(rest));
  let passes = 1;
  while (passes < (empties ? 12 : 1) && played.lost.includes(true)) {
    const { lost } = played;
    rest = rest.filter((_, i) => lost[i] !== true);
    played = play(fresh(rest));
    passes += 1;
  }
  const { heavy, list, nobody, requests, stored, unseen, waiting } = played;
  const { rests, waits } = waiting;
  const settled = !played.lost.includes(true);
  const own = (r: Request) =>
    r.account < cfg.accounts && r.at >= start && r.at < until;
  return {
    cfg,
    empties,
    heavy,
    history: captureAll(cfg, layout, requests, ats, stored, rests),
    nobody,
    /** When a request found no account. */
    refusedAt: list.flatMap((r) => (r.refused ? [r.at] : [])),
    opening: stored.slice(0, cfg.accounts).map((s) => s.opening),
    requests: requests.filter(own),
    /** Behind an empty limit the limit itself says that nobody is served. */
    rests: empties ? () => false : rests,
    /** Whether every refusal belongs to the requests that are left. */
    settled,
    passes,
    specs: item(specs, 0),
    unseen,
    until,
    waits: waits.slice(0, limits.length),
  };
};
export type Pool = ReturnType<typeof make>;
