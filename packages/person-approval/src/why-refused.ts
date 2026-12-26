// What a worker says of the calls its functions refuse, by the contract of the describe function: apart from
// what reads it, since contracts are part of a worker's page too.
import type { AnyCall } from "./line-made.ts";

/** Why a call is refused whatever the person says; undefined when it is not. */
type WhyNot = (input: AnyCall) => string | undefined;

/** The contract of a describe function. */
interface Describes {
  readonly id: string;
}

const reasons = new WeakMap<object, WhyNot>();

/** Remembers what refuses the calls of the function a describe contract is for. */
export const refusesFor = <C extends Describes>(describes: C, why: WhyNot) => {
  reasons.set(describes, why);
  return describes;
};

/** Why the worker says that call is refused; undefined when it does not. */
export const whyOf = (describes: Describes, input: AnyCall) =>
  reasons.get(describes)?.(input);
