// `iii-effect/taking`: which fields of a call a schema takes, for person-approval, which holds a call to
// the line its person reads as well. It needs no Node, so a contract can import it. `strayOf`: why a
// function will refuse a call it is not asked to run yet.
export { strayOf } from "./stray.ts";
export { strayIn, takesOnly } from "./takes-only.ts";
export { partsAt } from "./taking-loses.ts";
export { DESCRIBES, written } from "./taking-schema.ts";
export { taking } from "./taking.ts";
export type { Json } from "./taking.ts";
