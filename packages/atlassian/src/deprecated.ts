// What a function's description says of an operation Atlassian takes away: until when it works and
// what to use instead. scripts/openapi.ts reads it out of Atlassian's documents into
// openapi/deprecated.json.
import held from "../openapi/deprecated.json" with { type: "json" };
import type { Operation, OperationTable } from "./api.ts";

/** What Atlassian says of one operation that goes. */
export interface Deprecation {
  /** From when it no longer works, `2027-01-30`, or the month, `2026-10`; none when none is given. */
  readonly until?: string;
  /** What says so where it is not the document: a later or fuller word of Atlassian's. */
  readonly by?: string;
  /** Whether that day was past when the document was read. */
  readonly over?: boolean;
  /** Being removed already, without a day. */
  readonly going?: boolean;
  /** The functions to use instead, by id. */
  readonly instead?: readonly string[];
  /** One sentence on those: whom they answer. */
  readonly note?: string;
  /** The area whose functions to use instead, as the worker's skill lists it. */
  readonly area?: string;
  /** What Atlassian names instead that is no function here. */
  readonly other?: string;
}

/** By document, then by method and path. */
const byDocument = new Map(
  Object.entries(held).map(([document, operations]) => [
    document,
    new Map<string, Deprecation>(Object.entries(operations)),
  ])
);

/** What Atlassian says of `operation` going away; undefined when it stays. */
export const deprecationOf = (
  { document }: Pick<OperationTable, "document">,
  { method, path }: Pick<Operation, "method" | "path">
) => byDocument.get(document)?.get(`${method} ${path}`);

const DAY = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "long",
  timeZone: "UTC",
  year: "numeric",
});
const MONTH = new Intl.DateTimeFormat("en-GB", {
  month: "long",
  timeZone: "UTC",
  year: "numeric",
});
const MONTH_ONLY = "2026-10".length;
/** `on 30 January 2027`, or `in October 2026`. */
const when = (until: string) =>
  until.length === MONTH_ONLY
    ? `in ${MONTH.format(new Date(`${until}-01`))}`
    : `on ${DAY.format(new Date(until))}`;

const ends = ({ by = "document", going, over, until }: Deprecation) => {
  if (until === undefined) {
    return going === true
      ? "by Atlassian's document it is being removed, with no day named; it may no longer answer"
      : "Atlassian's document names no end";
  }
  return over === true
    ? `by Atlassian's ${by} it was to be removed ${when(until)}; it may no longer answer`
    : `by Atlassian's ${by} it stops working ${when(until)}`;
};
const use = ({ area, instead, note, other }: Deprecation) => {
  if (instead !== undefined) {
    return `Use ${instead.join(" and ")} instead.${note === undefined ? "" : ` ${note}`}`;
  }
  if (area !== undefined) {
    return `Use the functions under "${area}" in this worker's skill instead.`;
  }
  return other === undefined
    ? "Atlassian's document names nothing to use instead."
    : `Atlassian names its ${other} instead, which is no function here.`;
};

/** What a description says of it, ahead of everything else. */
export const deprecationSaid = (deprecation: Deprecation) =>
  `Deprecated: ${ends(deprecation)}. ${use(deprecation)}`;
