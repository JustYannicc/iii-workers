// What of a list goes, what is new in it and what stays, each entry counted as often as it is there.

/** The entries of `list` without those of `other`, each taken off as often as it is in there. */
export const without = (
  list: readonly string[],
  other: readonly string[]
): readonly string[] => {
  const left = [...other];
  return list.filter((each) => {
    const at = left.indexOf(each);
    if (at !== -1) {
      left.splice(at, 1);
    }
    return at === -1;
  });
};

/** Whether two lists hold the same, in any order. */
export const holdSame = (one: readonly string[], other: readonly string[]) =>
  one.length === other.length && without(one, other).length === 0;

/** A list a call gives, beside what the call says goes for it and, of a long one, is new in it. */
export interface Replacing {
  readonly added?: readonly string[] | undefined;
  readonly given: readonly string[] | undefined;
  readonly gone?: readonly string[] | undefined;
  readonly now?: readonly string[] | undefined;
}

/**
 * Whether `gone` is exactly what goes when `given` takes the place of the list there is now, and
 * `added`, where the call names it, exactly what is new, with what stays in the order it has.
 */
export const isAllSaid = ({ added, given, gone = [], now = [] }: Replacing) => {
  if (given === undefined) {
    return gone.length === 0 && added === undefined;
  }
  const goes = without(now, given);
  if (!holdSame(gone, goes)) {
    return false;
  }
  if (added === undefined) {
    return true;
  }
  const stays = without(now, goes);
  return (
    holdSame(added, without(given, now)) &&
    without(given, added).every((each, at) => each === stays[at])
  );
};
