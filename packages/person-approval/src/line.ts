// `person-approval/line`: the line a person approves, and what holds a function to it. It needs no
// Node, so a contract can import it.
export {
  address,
  ADDRESSED,
  addressed,
  addressedInFew,
  addressedOnce,
  addressList,
  bareAddress,
  cutAddress,
  isOddAddress,
} from "./line-address.ts";
export { takesOnly } from "#takes-only";
export { asked, askedWithTotals, REFUSED, withoutWords } from "./line-asked.ts";
export type { LineOf } from "./line-asked.ts";
export {
  fittingStart,
  linksFollow,
  startOfName,
  startOfText,
} from "./line-cut.ts";
export type { Whole } from "./line-cut.ts";
export { leavesNamesOut } from "./line-made.ts";
export { asAddresses, elseTotals, named, oddCount } from "./line-totals.ts";
export type { ElseTotals, Part, Totals } from "./line-totals.ts";
export {
  approvalLine,
  atLength,
  bare,
  count,
  cut,
  cutList,
  cutName,
  cutNameSized,
  cutSized,
  exact,
  exactList,
  firstShown,
  idAsShown,
  inRoom,
  joined,
  line,
  linksNamed,
  mayGo,
  moment,
  nothing,
  numbered,
  own,
  plainId,
  quotedName,
  quotedText,
  shorter,
  shortestOf,
  shown,
  unseenInJson,
  unseenInText,
} from "./line-words.ts";
export type { ActsFor, Said, Try } from "./line-words.ts";
