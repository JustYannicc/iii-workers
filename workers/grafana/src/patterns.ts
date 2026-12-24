// Whether a pattern matches a whole text, found the way Alertmanager's own engine finds it: every way
// through the text at once. JavaScript tries one way after another, and a short pattern such as
// `(?:.|.)*x` keeps it busy for hours. Only single characters are left to JavaScript. Pure.

/** For each place in a text, the places a part of a pattern that begins there may end at. */
type Ends = readonly ReadonlySet<number>[];
type Text = readonly string[];
type Part = (text: Text) => Ends;

const QUANTIFIER =
  /^(?:(?<sign>[*+?])|\{(?<least>\d+)(?:(?<range>,)(?<most>\d*))?\})\??/u;
/** How a group opens: one that looks ahead or behind is none Alertmanager knows. */
const GROUP = /^\((?:\?(?:<\w+>|(?<on>[ims]*)(?:-(?<off>[ims]+))?:)|(?!\?))/u;
const EDGE = /^(?:\\[Bb]|[$^])/u;
/**
 * A class with a bracket nothing escapes, which the two may read differently: in Go a `]` that comes
 * first is a character of it, and `[:` begins a class of its own.
 */
const OTHERWISE = /^\[(?:\^?\]|(?:[^[\\\]]|\\.)*\[)/su;
/** One character as a pattern writes it; `\1` and `\k<name>` are none Alertmanager knows. */
const CHARACTER =
  /^(?:\[(?:[^\\\]]|\\.)*\]|\\(?:p\{[^}]*\}|u\{[^}]*\}|u[\da-f]{4}|x[\da-f]{2}|c[a-z]|[^1-9ckpux])|[^\\])/isu;

const places = (text: Text) =>
  Array.from({ length: text.length + 1 }, (_, at) => at);
const nothing: Part = (text) => places(text).map((at) => new Set([at]));

const character =
  (written: string, flags: string): Part =>
  (text) => {
    const pattern = new RegExp(`^${written}$`, flags);
    return places(text).map(
      (at) => new Set(pattern.test(text[at] ?? "") ? [at + 1] : [])
    );
  };

const isWord = (one: string | undefined) => /^\w$/u.test(one ?? "");
const EDGES = new Map<string, (text: Text, at: number) => boolean>([
  ["$", (text, at) => at === text.length],
  [String.raw`\B`, (text, at) => isWord(text[at - 1]) === isWord(text[at])],
  [String.raw`\b`, (text, at) => isWord(text[at - 1]) !== isWord(text[at])],
  ["^", (_, at) => at === 0],
]);
const edge =
  (written: string): Part =>
  (text) =>
    places(text).map(
      (at) => new Set(EDGES.get(written)?.(text, at) === true ? [at] : [])
    );

const either =
  (parts: readonly Part[]): Part =>
  (text) => {
    const all = parts.map((part) => part(text));
    return places(text).map(
      (at) => new Set(all.flatMap((ends) => [...(ends[at] ?? [])]))
    );
  };

const joined = (first: Ends, second: Ends): Ends =>
  first.map(
    (ends) => new Set([...ends].flatMap((end) => [...(second[end] ?? [])]))
  );
const inOrder =
  (parts: readonly Part[]): Part =>
  (text) => {
    let ends = nothing(text);
    for (const part of parts) {
      ends = joined(ends, part(text));
    }
    return ends;
  };

/** The same part so many times, by doubling. */
const power = (ends: Ends, times: number): Ends => {
  if (times <= 1) {
    return times === 1 ? ends : ends.map((_, at) => new Set([at]));
  }
  const half = power(ends, Math.floor(times / 2));
  const twice = joined(half, half);
  return times % 2 === 0 ? twice : joined(twice, ends);
};
/** More times than a text has places reach nothing that so many do not. */
const repeated =
  (part: Part, least: number, most: number): Part =>
  (text) => {
    const once = part(text);
    const enough = text.length + 1;
    const orNot = either([nothing, () => once])(text);
    return joined(
      power(once, Math.min(least, enough)),
      power(orNot, Math.min(most - least, enough))
    );
  };

const SIGNS = new Map<string | undefined, readonly [number, number]>([
  ["*", [0, Infinity]],
  ["+", [1, Infinity]],
  ["?", [0, 1]],
]);
/** How often a part stands there, by the quantifier behind it. */
const timesOf = (found: RegExpExecArray): readonly [number, number] => {
  const { least = "", most = "", range, sign } = found.groups ?? {};
  const upTo = most === "" ? Infinity : Number(most);
  return (
    SIGNS.get(sign) ?? [
      Number(least),
      range === undefined ? Number(least) : upTo,
    ]
  );
};

/** A pattern JavaScript reads, taken apart; undefined when it holds what Alertmanager does not know. */
const partsOf = (pattern: string): Part | undefined => {
  const left = { isKnown: true, rest: pattern };
  const take = (one: RegExp) => {
    const found = one.exec(left.rest);
    left.rest = left.rest.slice(found?.[0].length ?? 0);
    return found;
  };
  /** What stands up to the end of a group, or of the pattern. */
  const readAll = (flags: string): Part => {
    const choices: Part[][] = [[]];
    while (left.isKnown && left.rest !== "" && !left.rest.startsWith(")")) {
      if (take(/^\|/u) !== null) {
        choices.push([]);
      }
      const part = readOne(flags);
      const times = take(QUANTIFIER);
      choices
        .at(-1)
        ?.push(times === null ? part : repeated(part, ...timesOf(times)));
    }
    return either(choices.map(inOrder));
  };
  const readOne = (flags: string): Part => {
    if (left.rest === "" || /^[|)]/u.test(left.rest)) {
      return nothing;
    }
    const group = take(GROUP);
    if (group !== null) {
      const { off = "", on = "" } = group.groups ?? {};
      // `m` is of texts with several lines.
      const all = `${flags}${on}`
        .split("")
        .filter((flag) => flag !== "m" && !off.includes(flag));
      const inner = readAll([...new Set(all)].join(""));
      take(/^\)/u);
      return inner;
    }
    const border = take(EDGE);
    if (border !== null) {
      return edge(border[0]);
    }
    const one =
      left.rest.startsWith("(") || OTHERWISE.test(left.rest)
        ? null
        : take(CHARACTER);
    left.isKnown &&= one !== null;
    return one === null ? nothing : character(one[0], flags);
  };
  const all = readAll("su");
  return left.isKnown ? all : undefined;
};

/** Whether JavaScript reads a pattern at all. */
const isPattern = (pattern: string) => {
  try {
    return new RegExp(pattern, "su").source !== "";
  } catch {
    return false;
  }
};

/**
 * Whether the whole of a text matches the pattern, as Alertmanager asks it; undefined for a pattern
 * that JavaScript or Alertmanager cannot read.
 */
export const patternOf = (pattern: string) => {
  const part = isPattern(pattern) ? partsOf(pattern) : undefined;
  return part === undefined
    ? undefined
    : (text: string) => {
        const characters = text.match(/./gsu) ?? [];
        return part(characters)[0]?.has(characters.length) === true;
      };
};
