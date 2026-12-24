import { Cause } from "effect";

/** What broke, by its name alone: a message could hold a queue's address, and with it its key. */
export const nameOf = <E>(cause: Cause.Cause<E>) => {
  const broken = Cause.squash(cause);
  return broken instanceof Error ? broken.name : "unknown";
};
