// Which field a caller meant by a name the function does not take: `titel` for title, `boardId` or
// `board` for board_id. It answers only when one name is meant, since a wrong guess costs the caller
// another call.

/** A name as callers misspell it: `boardId`, `board-id` and `board_id` are one. */
const loose = (name: string) =>
  name.toLowerCase().replaceAll(/[^a-z0-9]/gu, "");

/** The shortest name that says enough to be looked for inside another. */
const ENOUGH = 3;

/** Whether one name is the other with something before or after it: `board` and `boardid`. */
const isPartOf = (one: string, other: string) =>
  one.length >= ENOUGH && (other.startsWith(one) || other.endsWith(one));

/** Whether one letter more, less, changed or swapped with the next makes the two names one. */
const isOneOff = (one: string, other: string) => {
  const [short, long] =
    one.length <= other.length ? [one, other] : [other, one];
  if (short.length < ENOUGH || long.length - short.length > 1) {
    return false;
  }
  let at = 0;
  while (at < short.length && short[at] === long[at]) {
    at += 1;
  }
  const [restOfShort, restOfLong] = [short.slice(at), long.slice(at)];
  if (short.length < long.length) {
    return restOfShort === restOfLong.slice(1);
  }
  const swapped = `${restOfShort.slice(1, 2)}${restOfShort.slice(0, 1)}${restOfShort.slice(2)}`;
  return restOfShort.slice(1) === restOfLong.slice(1) || swapped === restOfLong;
};

/** The nearest ways first: a later one counts only where no earlier one finds a name. */
const WAYS = [
  (one: string, other: string) => one === other,
  isOneOff,
  (one: string, other: string) => isPartOf(one, other) || isPartOf(other, one),
];

/** The one of `names` that was meant by `name`; undefined where none is, or more than one could be. */
export const closeTo = (
  name: string,
  names: readonly string[]
): string | undefined => {
  const wanted = loose(name);
  const found = WAYS.map((isClose) =>
    names.filter((one) => isClose(wanted, loose(one)))
  ).find((some) => some.length > 0);
  return found?.length === 1 ? found[0] : undefined;
};
