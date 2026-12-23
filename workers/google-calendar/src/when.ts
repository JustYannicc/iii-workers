/** A value as it is now, for a change that replaces it; undefined, which `given` drops, otherwise. */
export const when = <A>(isReplaced: boolean, now: A) =>
  isReplaced ? now : undefined;
