// The names a declared copy may be kept under, and when two of them could be the same. A name is
// a literal (DNS_API_TOKEN) or a template with {ACCOUNT} (SLACK_{ACCOUNT}_USER_TOKEN), or with
// {PLACE}, an account's number, which is judged as {ACCOUNT}. The text
// around {ACCOUNT} is the operator's, any of a secret name's characters; what an account puts in
// its place is never empty and only capitals, digits and _ (its name in capitals, every other
// character as _). Names are compared without regard to case, as a secret store may.
//
// Two names overlap when some account could make them one; the rule here is the simplest safe one,
// which may refuse a pair no account could really make one, never the other way round:
// - two literals overlap when they are equal;
// - a literal and a template overlap when the literal starts with the template's text before
//   {ACCOUNT}, ends with its text after the last {ACCOUNT}, and is longer than both together;
// - two templates overlap when one's text before {ACCOUNT} begins the other's, and one's text
//   after its last {ACCOUNT} ends the other's.
//
// Every name connect itself makes is reserved, read off the very functions that make them (its
// sign-ins, a suite's client secret and the ones it keeps, keys the page saved or connect kept,
// inputs, the bearers of MCP and engine clients, imports, copies of vault keys): a declared name
// overlapping any of them is refused.
import { clientSecretName } from "./client-secrets.ts";
import { aheadSecret, inputSecret } from "./input-names.ts";
import { keptName } from "./kept-client-secrets.ts";
import { bearerName } from "./mcp-clients.ts";
import {
  COPY_PREFIX,
  engineBearerName,
  formerSavedKeyName,
  IMPORT_PREFIX,
  keptKeyName,
  savedKeyName,
} from "./secret-names.ts";
import { tokenName } from "./token-store.ts";

const ACCOUNT = "{ACCOUNT}";
const PLACE = "{PLACE}";

/** A name as its parts, in capitals: a literal, or the text before and after {ACCOUNT}. */
export type NamePattern =
  | { readonly literal: string }
  | { readonly before: string; readonly after: string };

export const patternOf = (template: string): NamePattern => {
  // An account can be called 1, so what a number makes is among what a name could.
  const upper = template.toUpperCase().replaceAll(PLACE, ACCOUNT);
  const first = upper.indexOf(ACCOUNT);
  if (first === -1) {
    return { literal: upper };
  }
  const last = upper.lastIndexOf(ACCOUNT);
  return {
    after: upper.slice(last + ACCOUNT.length),
    before: upper.slice(0, first),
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

/**
 * One kind of name connect makes, in capitals: its fixed text before and after what varies, and
 * how many hex digits it ends in when its end is random.
 */
interface Made {
  readonly before: string;
  readonly after: string;
  readonly hexTail: number;
}

/** What stands for the varying part when a name connect makes is read off its function. */
const MARK = "ZQZQZ";

const HEX = /^[0-9A-F]+$/u;
const HEX_TAIL = /[0-9A-F]{8,}$/u;

/** A name connect makes, as its fixed parts: what comes before the first mark and after the last. */
const madeOf = (name: string): Made => {
  const upper = name.toUpperCase();
  const first = upper.indexOf(MARK);
  const rest = upper.slice(upper.lastIndexOf(MARK) + MARK.length);
  const tail = HEX_TAIL.exec(rest)?.[0] ?? "";
  return {
    after: rest.slice(0, rest.length - tail.length),
    before: upper.slice(0, first),
    hexTail: tail.length,
  };
};

/** Every kind of name connect makes for itself, read off what makes it. */
const MADE: readonly Made[] = [
  tokenName(MARK, MARK),
  clientSecretName(MARK),
  keptName(MARK),
  savedKeyName(MARK),
  formerSavedKeyName(MARK),
  keptKeyName(MARK),
  inputSecret(MARK, MARK, MARK),
  aheadSecret(MARK, MARK, MARK),
  bearerName(MARK),
  engineBearerName(MARK),
  // An import's refresh token is kept by whoever runs the engine under this beginning.
  `${IMPORT_PREFIX}${MARK}`,
  // A copy of a key from the person's vault, named after its item.
  `${COPY_PREFIX}${MARK}`,
].map(madeOf);

/** Whether a literal is a name of this kind. */
const madeLiteral = (made: Made, literal: string) => {
  if (!literal.startsWith(made.before)) {
    return false;
  }
  const tail = literal.slice(literal.length - made.hexTail);
  const body = literal.slice(0, literal.length - made.hexTail);
  return (
    literal.length > made.before.length + made.after.length + made.hexTail &&
    (made.hexTail === 0 || HEX.test(tail)) &&
    body.endsWith(made.after)
  );
};

/** Whether a template's text after {ACCOUNT} could end a name of this kind. */
const endsLike = (made: Made, after: string) => {
  if (made.hexTail === 0) {
    return endsEither(after, made.after);
  }
  const hexLength = Math.min(after.length, made.hexTail);
  const tail = after.slice(after.length - hexLength);
  if (hexLength > 0 && !HEX.test(tail)) {
    return false;
  }
  const body = after.slice(0, after.length - hexLength);
  return hexLength < made.hexTail ? body === "" : endsEither(body, made.after);
};

/** Whether any name the pattern makes could be one connect makes for itself. */
export const reserved = (pattern: NamePattern): boolean =>
  MADE.some((made) =>
    "literal" in pattern
      ? madeLiteral(made, pattern.literal)
      : beginsEither(pattern.before, made.before) &&
        endsLike(made, pattern.after)
  );
