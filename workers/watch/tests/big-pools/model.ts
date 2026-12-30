// What the made-up Claude pools are made of: clocks, limits, requests and a
// random stream that gives the same pool for the same seed.
import type { ClaudeWindow } from "../../src/contracts.ts";

export const MIN = 60_000;
export const TEN = 10 * MIN;
export const HOUR = 60 * MIN;
export const DAY = 24 * HOUR;
export const FIVE = 5 * HOUR;
export const WEEK = 7 * DAY;
/** A whole limit, in basis points. */
export const WHOLE = 10_000;

/** The item that has to be there. */
export const item = <T>(list: readonly T[], index: number): T => {
  const own = list[index];
  if (own === undefined) {
    throw new RangeError("Nothing at this place");
  }
  return own;
};
export const sum = (list: Iterable<number>) => {
  let all = 0;
  for (const value of list) {
    all += value;
  }
  return all;
};

const U32 = 4_294_967_296;
const BYTE = 256;
const unsigned = (n: number) => ((n % U32) + U32) % U32;
const xorOfBytes = Uint8Array.from({ length: BYTE * BYTE }, (_, i) => {
  let value = 0;
  for (let bit = 1; bit < BYTE; bit *= 2) {
    const one = Math.floor(i / BYTE / bit) % 2;
    value += one === Math.floor((i % BYTE) / bit) % 2 ? 0 : bit;
  }
  return value;
});
const xor = (a: number, b: number) => {
  let [x, y, value] = [a, b, 0];
  for (let scale = 1; scale < U32; scale *= BYTE) {
    value += (xorOfBytes[(x % BYTE) * BYTE + (y % BYTE)] ?? 0) * scale;
    x = Math.floor(x / BYTE);
    y = Math.floor(y / BYTE);
  }
  return value;
};
const withLowest = (n: number) => (n % 2 === 0 ? n + 1 : n);
// Sets the lowest six bits but the second one, which stays as it is.
const withLowSix = (n: number) =>
  n - (n % 64) + 61 + (Math.floor(n / 2) % 2) * 2;

/** The generator "mulberry32". */
export const random = (seed: number) => {
  let state = unsigned(seed);
  return () => {
    state = unsigned(state + 0x6d_2b_79_f5);
    const a = unsigned(
      Math.imul(xor(state, Math.floor(state / 2 ** 15)), withLowest(state))
    );
    const b = Math.imul(xor(a, Math.floor(a / 2 ** 7)), withLowSix(a));
    const c = xor(a, unsigned(a + b));
    return xor(c, Math.floor(c / 2 ** 14)) / U32;
  };
};
export type Draw = () => number;

export type Family = "opus" | "sonnet" | "fable" | "other";
export interface Spec {
  readonly name: typeof ClaudeWindow.Type;
  readonly length: number;
  readonly family?: Family;
}

/** One limit as Claude runs it: five hours from the first use, a week to a fixed
 * time of the account. */
export class Limit {
  readonly spec: Spec;
  readonly mark: number;
  end: number | undefined;
  used = 0;
  // When the period before ended. The next one never begins earlier, even with
  // a request that was sent before that.
  private before = 0;

  constructor(spec: Spec, mark: number, end?: number) {
    this.spec = spec;
    this.mark = mark;
    this.end = end;
  }

  pass(at: number) {
    if (this.end === undefined || at < this.end) {
      return;
    }
    this.used = 0;
    this.before = this.end;
    this.end =
      this.spec.length === FIVE
        ? undefined
        : this.end + WEEK * (1 + Math.floor((at - this.end) / WEEK));
  }

  /** The first use begins the period, at the last mark before it. */
  begin(from: number) {
    const mark = Math.floor(from / this.mark) * this.mark;
    this.end ??= Math.max(mark, this.before) + this.spec.length;
  }

  spend(at: number, cost: number, from = at) {
    this.pass(at);
    if (cost > 0) {
      this.begin(from);
    }
    this.used += cost;
  }

  copy() {
    const own = new Limit(this.spec, this.mark, this.end);
    own.used = this.used;
    own.before = this.before;
    return own;
  }
}

export interface Load {
  readonly at: number;
  /** When it was sent. */
  from: number;
  readonly family: Family;
  five: number;
  seven: number;
  /** What it takes from its own family's week. */
  own: number;
}
export interface Request extends Load {
  account: number;
  /** When the period of each limit ends that it counts in. */
  ends: number[];
  /** Whether a figure of each limit ever showed it. */
  shown: boolean[];
  gone?: true;
  /** Nobody took it, since no account had room or every one waited. */
  refused?: true;
}
export const needs = (r: Load, s: Spec) =>
  s.family === undefined || s.family === r.family;
export const costOf = (r: Load, s: Spec) => {
  if (s.length === FIVE) {
    return r.five;
  }
  if (s.family === undefined) {
    return r.seven;
  }
  return needs(r, s) ? r.own : 0;
};

export interface Wait {
  readonly from: number;
  readonly to: number;
}
export interface Row {
  readonly kind: "ok" | "dropped" | "away" | "failed";
  readonly seen: number;
  readonly windows: readonly {
    readonly left: number;
    readonly resetAt: number | null;
  }[];
}
export interface Stored {
  readonly opening: readonly Limit[];
  readonly rows: Row[];
}
