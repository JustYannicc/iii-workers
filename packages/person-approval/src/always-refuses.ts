// Which functions refuse every call, by the contract of their describe function: apart from what reads it,
// since contracts are part of a worker's page too.

/** The contract of a describe function. */
interface Describes {
  readonly id: string;
}

/** The describe contracts of functions that refuse every call, and why. */
const reasons = new WeakMap<object, string>();

/** Remembers that the function a describe contract is for refuses every call. */
export const refusesAlways = <C extends Describes>(
  describes: C,
  why: string
) => {
  reasons.set(describes, why);
  return describes;
};

/** Why the function a describe contract is for refuses every call; undefined when it does not. */
export const whyAlways = (describes: Describes) => reasons.get(describes);
