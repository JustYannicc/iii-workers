// The names a declared copy may be kept under, and when two of them could be the same. A name is
// a literal (DNS_API_TOKEN) or a template with {ACCOUNT} (SLACK_{ACCOUNT}_USER_TOKEN), where an
// account's name goes in capitals with every other character as _: never empty, and only
// letters, digits and _. Two names overlap when some account could make them one; the rule here is
// the simplest safe one, which may refuse a pair no account could really make one, never the other
// way round:
// - two literals overlap when they are equal;
// - a literal and a template overlap when the literal starts with the template's text before
//   {ACCOUNT}, ends with its text after the last {ACCOUNT}, and is longer than both together;
// - two templates overlap when one's text before {ACCOUNT} begins the other's, and one's text
//   after its last {ACCOUNT} ends the other's.
// Names connect keeps for itself (its sign-ins, imports, inputs and MCP clients' keys) are
// reserved by their beginning, and a name overlaps them when any of its names could begin so.

const ACCOUNT = "{ACCOUNT}";

/** What connect keeps under names that begin so: its own sign-ins, imports, inputs, MCP clients. */
export const RESERVED_BEGINNINGS = [
  "connect.",
  "IMPORT_",
  "INPUT__",
  "MCP_SERVER_CLIENT_",
] as const;

/** A name as its parts: a literal, or the text before and after {ACCOUNT}. */
export type NamePattern =
  | { readonly literal: string }
  | { readonly before: string; readonly after: string };

export const patternOf = (template: string): NamePattern => {
  const first = template.indexOf(ACCOUNT);
  if (first === -1) {
    return { literal: template };
  }
  const last = template.lastIndexOf(ACCOUNT);
  return {
    after: template.slice(last + ACCOUNT.length),
    before: template.slice(0, first),
  };
};

/** Whether either text begins the other. */
const beginsEither = (a: string, b: string) =>
  a.startsWith(b) || b.startsWith(a);

/** Whether either text ends the other. */
const endsEither = (a: string, b: string) => a.endsWith(b) || b.endsWith(a);

/** Whether a literal name is one a template could make. */
const makes = (
  template: { readonly before: string; readonly after: string },
  literal: string
) =>
  literal.length > template.before.length + template.after.length &&
  literal.startsWith(template.before) &&
  literal.endsWith(template.after);

/** Whether some account could make the two names one. */
export const overlap = (a: NamePattern, b: NamePattern): boolean => {
  if ("literal" in a && "literal" in b) {
    return a.literal === b.literal;
  }
  if ("literal" in a && "before" in b) {
    return makes(b, a.literal);
  }
  if ("before" in a && "literal" in b) {
    return makes(a, b.literal);
  }
  return (
    "before" in a &&
    "before" in b &&
    beginsEither(a.before, b.before) &&
    endsEither(a.after, b.after)
  );
};

/** Whether any name the pattern makes could begin like one connect keeps for itself. */
export const reserved = (pattern: NamePattern): boolean =>
  RESERVED_BEGINNINGS.some((beginning) =>
    "literal" in pattern
      ? pattern.literal.startsWith(beginning)
      : beginsEither(pattern.before, beginning)
  );
