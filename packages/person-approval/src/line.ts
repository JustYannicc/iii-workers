// `person-approval/line`: the line a person approves, and what holds a function to it. It needs no
// Node, so a contract can import it.
export { takesOnly } from "iii-effect/taking";

export { asked, askedWithTotals, REFUSED } from "./line-asked.ts";
export type { LineOf } from "./line-asked.ts";
export { elseTotals, named } from "./line-totals.ts";
export type { ElseTotals, Part, Totals } from "./line-totals.ts";
export {
  approvalLine,
  count,
  cut,
  cutList,
  cutSized,
  exact,
  exactList,
  joined,
  line,
  moment,
  nothing,
  own,
  shown,
} from "./line-words.ts";
export type { ActsFor, Said } from "./line-words.ts";
