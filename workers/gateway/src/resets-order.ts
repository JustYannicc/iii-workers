// Which of an account's resets goes first: the one that ends first, those without an end last.
import type { Grant } from "./resets-ask.ts";

export const endOf = (grant: Pick<Grant, "until">) =>
  grant.until === undefined
    ? Number.POSITIVE_INFINITY
    : Date.parse(grant.until);

export const soonestFirst = (grants: readonly Grant[]) =>
  grants.toSorted((a, b) => {
    const [first, second] = [endOf(a), endOf(b)];
    return first === second ? 0 : first - second;
  });
