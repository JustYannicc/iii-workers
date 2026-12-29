// What is drawn for a pool as a whole. The order of the draws makes the pool.
import { item, random } from "./model.ts";
import type { Draw } from "./model.ts";

const kinds = [
  "none",
  "none",
  "none",
  "single",
  "single",
  "busy",
  "busy",
  "long",
  "empty",
  "emptybest",
] as const;
const roundings = ["down", "nearest", "up"] as const;
const figureKinds = ["answers", "minute"] as const;

export const choices = (draw: Draw) => {
  const int = (a: number, b: number) => a + Math.floor(draw() * (b - a + 1));
  const pick = <T>(list: readonly T[]) => item(list, int(0, list.length - 1));
  return { int, pick };
};

export const drawConfig = (seed: number) => {
  const { env } = process;
  const free = random(seed * 9_176_263 + 3);
  free();
  const kind =
    kinds.find((k) => k === env.KIND) ?? item(kinds, Math.floor(free() * 10));
  const figures =
    figureKinds.find((k) => k === env.FIGURES) ??
    item(figureKinds, free() < 0.5 ? 0 : 1);
  const draw = random(seed * 2_654_435_761);
  const { int, pick } = choices(draw);
  const accounts = Math.min(
    Number(env.MOST ?? 40),
    pick([3, 3, 4, 5, 6, 7, 8, 10, 12, 14, 17, 20, 25, 32, 40])
  );
  const models = int(1, 3);
  const weeks = pick([2, 3, 4, 4]);
  // Which weeks of single families the plan has beside the common one.
  const weeksOf = pick([
    "none",
    "none",
    "none",
    "fable",
    "fable",
    "sonnet",
    "opus sonnet",
  ] as const);
  const sameEnd = draw() < 0.7;
  // An unused week shows no date in some pools.
  const hidden = draw() < 0.5;
  // Two draws that decide nothing any more: every end lies on a ten-minute mark,
  // and every date is exact once the proxy has evened it.
  draw();
  const age = pick([0, 26_000, 58_000, 66_000, 71_000]);
  draw();
  const ratio = 4 + 11 * draw();
  const rounds = roundings.find((r) => r === env.ROUNDS) ?? pick(roundings);
  const drawnLoad = 0.1 + 0.8 * draw();
  const load = Number(env.LOAD ?? drawnLoad);
  const lumpy = draw() < 0.4;
  const idle = draw() < 0.5;
  const away = draw() < 0.35;
  const missing = draw() < 0.5;
  const seat = draw() < 0.08;
  const people = Math.max(3, Math.round(accounts * (1 + 1.5 * draw())));
  const off = int(1, 60) * 1000;

  const own = random(seed * 40_503 + 11);
  own();
  let booked = item([40, 137, 300, 1000], Math.floor(own() * 4));
  const steady = own() < 0.33;
  if (steady) {
    booked = item([37, 100, 137], Math.floor(own() * 3));
  }
  const byAnswers = figures === "answers";
  let silent = 0;
  if (byAnswers && free() >= 0.5) {
    silent = 1 + Math.floor(free() * 3);
  }
  const oldest = steady ? Math.max(age, 26_000) : age;
  const cfg = {
    accounts,
    models,
    weeks,
    people,
    weeksOf,
    sameEnd,
    hidden,
    marks: true,
    // The proxy publishes what it knows every second.
    age: byAnswers ? 2000 : oldest,
    dates: "exact",
    off,
    ratio,
    rounds,
    load,
    lumpy,
    idle,
    away,
    missing,
    seat,
    booked,
    steady,
    // No limit is emptied ahead of its date, and all plans have one size.
    early: "no",
    large: 1,
    kind,
    figures,
    silent,
  };
  return { cfg, draw, free, own };
};
export type Config = ReturnType<typeof drawConfig>["cfg"];
