// What every contract shares: the account field, the failures, ids, pages and people.
import { toolFailures } from "connect/tool-contract";
import { Schema } from "effect";

import { ID } from "../links.ts";
import { service } from "../service.ts";

export { ServiceRefused, UnexpectedAnswer } from "connect/service";

/** What any Drive function can fail with. The first two say what a person has to do. */
export const { Failure, account } = service;
/** Keep the distinction between "no" and a fact absent from a tool response. */
export const whenKnown = <S extends Schema.Top>(schema: S, meaning: string) =>
  Schema.NullOr(schema).annotate({
    description: `${meaning} Null when Google's tools do not say.`,
  });

export const ReadFailure = Schema.Union([Failure, ...toolFailures]);

/** An id that goes into a path: letters, digits, - and _ only. */
export const Id = Schema.String.check(Schema.isPattern(ID));

/** The id of a file, folder or shared drive. */
export const FileId = Id.annotate({
  description:
    "The file's id, as google-drive::files::search or ::list answers it.",
});

export const NextPage = Schema.NullOr(Schema.String).annotate({
  description:
    "Pass as page_token to read the next page; null on the last page.",
});

/** `limit` up to Drive's own most per page. */
export const Limit = (most: number, fallback: string) =>
  Schema.Int.check(Schema.isBetween({ maximum: most, minimum: 1 })).annotate({
    description: `Most to return on a page; ${fallback} unless given.`,
  });

export const PageInput = (most: number, fallback: string) => ({
  limit: Schema.optionalKey(Limit(most, fallback)),
  page_token: Schema.optionalKey(Schema.String),
});

/** A Google user as Drive describes one. */
export const Person = Schema.Struct({
  email: Schema.NullOr(Schema.String),
  me: Schema.Boolean.annotate({
    description: "The person is the account's own owner.",
  }),
  name: Schema.NullOr(Schema.String),
});

export const Email = Schema.String.check(
  Schema.isPattern(/^[^\s@]+@[^\s@]+$/u)
).annotate({ description: "An email address, such as ada@example.com." });

/** Of everything in a bin, by the ids. */
export const Fingerprint = Schema.String.check(
  Schema.isPattern(/^[0-9a-f]{64}$/u)
);

/** What a delete answers: the id of what is gone. */
export const Deleted = Schema.Struct({ id: Schema.String });

export const RFC3339 = Schema.String.annotate({
  description: "An RFC 3339 time, such as 2026-12-24T17:00:00Z.",
});

const BASE64_CHARACTERS = /^[A-Za-z0-9+/]*={0,2}$/u;

/**
 * Whether text is standard base64: whole groups of four characters, padding only at the end. A
 * length check and one character class, linear in the text: a pattern of repeated groups ran out
 * of stack on a few megabytes, failing every download past that.
 */
export const isBase64 = (text: string) =>
  text.length % 4 === 0 && BASE64_CHARACTERS.test(text);

/** Bytes as base64: groups of four, padded. */
export const Base64 = Schema.String.check(
  Schema.makeFilter(
    (text: string) => isBase64(text) || "is not standard base64",
    // What request_format and response_format show: the characters; the length is checked here.
    { toJsonSchema: () => ({ pattern: BASE64_CHARACTERS.source }) }
  )
).annotate({ description: "Bytes, base64-encoded." });
