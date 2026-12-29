// Who may read a comment or a logged time: everyone who sees the issue, or a role or a group only.
// Who sees it is read first and goes back with the change (filled.ts), and the person reads who that
// is. On a service desk's request a comment is also either public, which the customer reads, or an
// internal note. Atlassian: `jsdPublic` "defaults to true
// when comments are created in the Jira Cloud Platform". One sent with the mark of an internal note
// (comment-visibility.ts) is one, which Atlassian does not document: the answer is held to it.
import { textAt, valueAt, whole } from "atlassian";
import type { Given } from "atlassian";
import { Schema } from "effect";

export const Visibility = Schema.optionalKey(
  Schema.NullOr(
    Schema.Struct({
      identifier: Schema.optionalKey(Schema.NullOr(Schema.String)),
      type: Schema.optionalKey(Schema.NullOr(Schema.String)),
      value: Schema.optionalKey(Schema.NullOr(Schema.String)),
    })
  )
);

export const EVERYONE = "everyone who sees the issue";
export const CUSTOMER = "the customer and everyone who sees the request";
export const INTERNAL = "everyone who sees the request but the customer";

/** One kept to a role or a group that is an internal note too: both stay, and the line has both. */
export const internalToo = (readers: string) => `${readers} (internal note)`;

const seenBy = (given: Given) => textAt(given, "names", "seenBy");

const called = (type: string | undefined, value: string | undefined) =>
  type === undefined || value === undefined || value === ""
    ? undefined
    : `the ${type} ${value}`;

/** Who may read it now, in words; undefined when Jira restricts it and does not say to whom. */
export const readBy = (visibility: typeof Visibility.Type | undefined) =>
  (visibility ?? undefined) === undefined
    ? EVERYONE
    : called(visibility?.type ?? undefined, visibility?.value ?? undefined);

/** Ahead of a line that puts words before a customer, for `what` of it. */
export const toCustomer = (given: Given, what = "THIS") =>
  seenBy(given) === CUSTOMER ? `THE CUSTOMER READS ${what}. ` : "";

/** What a new comment on a service desk's request has to say, for whoever left it out. */
export const SAY_INTERNAL =
  "on a service desk's request internal has to say who reads the comment, true for an internal note and false for a reply to the customer, and names.seenBy is left out";

/** Ahead of the line of a new comment: which of the two it is on a service desk's request. */
export const toWhom = (given: Given) => {
  const isInternal = valueAt(given, "internal");
  if (isInternal === undefined) {
    return "";
  }
  return isInternal === true
    ? "INTERNAL NOTE, the customer does not read it. "
    : "THE CUSTOMER READS THIS. ";
};

/** Why a new comment is refused: `internal` or `names.seenBy` says who reads it, never both. */
export const unsaidReaders = (given: Given): string | undefined => {
  const readers = seenBy(given);
  if (valueAt(given, "internal") !== undefined) {
    return readers === undefined
      ? undefined
      : "names.seenBy is not taken beside internal, which says who reads the comment";
  }
  if (readers === CUSTOMER) {
    return SAY_INTERNAL;
  }
  return readers === undefined || readers === EVERYONE
    ? undefined
    : `names.seenBy has to be "${EVERYONE}"; ${SAY_INTERNAL}`;
};

/** A comment as a change of it names it: whose it is, and who reads it now. */
export const theComment = (
  author: string,
  readers: string,
  read = `, read by ${whole(readers)},`
) => {
  if (readers === CUSTOMER) {
    return `the comment by ${whole(author)}`;
  }
  return readers === INTERNAL
    ? `the internal note by ${whole(author)}, which the customer does not read,`
    : `the comment by ${whole(author)}${read}`;
};

/**
 * Who may read a comment or a logged time that changes: those who do now, unless the call says
 * otherwise, and then the line has both.
 */
export const readersFrom = (given: Given, readers: string) => {
  if (valueAt(given, "body", "visibility") !== undefined) {
    return `, seen until now by ${whole(readers)},`;
  }
  return readers === EVERYONE
    ? `, read by ${whole(readers)},`
    : `, which stays visible only to ${whole(readers)},`;
};

/** Why the visibility at `path` is refused: half of one says nothing Jira would keep to. */
export const halfVisible =
  (path = "body.visibility") =>
  (given: Given): string | undefined => {
    const steps = path.split(".");
    if (valueAt(given, ...steps) === undefined) {
      return;
    }
    if (
      called(
        textAt(given, ...steps, "type"),
        textAt(given, ...steps, "value")
      ) === undefined
    ) {
      return `${path} needs both its type, role or group, and its value`;
    }
    return [CUSTOMER, INTERNAL].includes(seenBy(given) ?? "")
      ? `${path} is not taken on a service desk's request: nothing says whether the customer reads a comment kept to a role. jira-service-management::comments::create makes an internal note`
      : undefined;
  };

/** Why a new comment is refused: `names.seenBy` has to say which of the two it is. */
export const wrongReaders = (given: Given): string | undefined =>
  [CUSTOMER, EVERYONE].includes(seenBy(given) ?? EVERYONE)
    ? undefined
    : `names.seenBy has to be "${EVERYONE}" or "${CUSTOMER}"`;
