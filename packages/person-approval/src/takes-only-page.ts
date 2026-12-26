// `takesOnly` as a page bundles it (the `browser` condition of `#takes-only` in package.json). A page only
// makes calls, by a contract that writes the fields it names and no other, and the function that is called
// still refuses the rest. So what looks for fields too many stays out of every page.
import type { WireSchema } from "iii-effect/contract";

/** The input as it is: whoever serves the function holds its calls to it. */
export const takesOnly = <I>(struct: WireSchema<I>): WireSchema<I> => struct;
