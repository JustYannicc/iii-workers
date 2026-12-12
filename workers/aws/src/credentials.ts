// No AWS credential travels through this worker's functions: arguments that hold one are refused
// before anything is sent, and one in an answer is blanked. A role's keys stay inside connect.
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import type { Json, JsonArray, JsonObject } from "effect/Schema";

import { CredentialInArguments } from "./shapes.ts";

/** An access key id: AKIA for a user's long-term key, ASIA for a session's. */
const KEY_ID = /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/u;

/** A field whose value is a secret by its name. */
const SECRET_FIELD =
  /^(?:aws_?)?(?:secret_?(?:access_?)?key|session_?token|security_?token|private_?key)$|^x-amz-(?:security-token|signature|credential)$|(?:^|_)(?:password|secret)$/iu;

/** `secret_access_key = …`, `"SessionToken": "…"` and the like, in text. */
const SECRET_IN_TEXT =
  /(?<name>(?:aws[_-]?)?(?:secret[_-]?(?:access[_-]?)?key|session[_-]?token|security[_-]?token)["']?\s*[:= ]\s*["']?)[A-Za-z0-9/+=]{16,}/giu;

/** The same pattern, to test a string once (a `g` pattern keeps its place between tests). */
const HAS_SECRET_IN_TEXT = new RegExp(SECRET_IN_TEXT.source, "iu");

/** A JSON list. */
export const isList = (value: Json): value is JsonArray => Array.isArray(value);
/** A JSON object. */
export const isFields = (value: Json): value is JsonObject =>
  Predicate.isObject(value);

/** The first place in `value` that holds what looks like a credential, as a dotted path. */
export const credentialAt = (
  value: Json,
  at = "arguments"
): string | undefined => {
  if (Predicate.isString(value)) {
    return KEY_ID.test(value) || HAS_SECRET_IN_TEXT.test(value)
      ? at
      : undefined;
  }
  if (isList(value)) {
    for (const [index, item] of value.entries()) {
      const found = credentialAt(item, `${at}[${index}]`);
      if (found !== undefined) {
        return found;
      }
    }
    return undefined;
  }
  if (isFields(value)) {
    for (const [key, item] of Object.entries(value)) {
      if (SECRET_FIELD.test(key) && item !== "" && item !== null) {
        return `${at}.${key}`;
      }
      const found = credentialAt(item, `${at}.${key}`);
      if (found !== undefined) {
        return found;
      }
    }
  }
  return undefined;
};

/** Refuse arguments that carry a credential. */
export const refuseCredentials = (args: JsonObject) => {
  const field = credentialAt(args);
  return field === undefined
    ? Effect.void
    : Effect.fail(new CredentialInArguments({ field }));
};

const WITHHELD = "[withheld]";

/**
 * A presigned link's signature and session token, in its query: the link itself is a credential,
 * usable by whoever holds it, so what makes it work is blanked.
 */
const SIGNED_LINK =
  /(?<name>[?&](?:X-Amz-Signature|X-Amz-Security-Token|Signature)=)[^&\s"'<>]+/giu;

/** Blank a secret key or session token written as `name = value` in text, and a presigned link. */
export const withholdText = (text: string): string =>
  text
    .replaceAll(SECRET_IN_TEXT, `$<name>${WITHHELD}`)
    .replaceAll(SIGNED_LINK, `$<name>${WITHHELD}`);

/**
 * Blank a secret key or session token in an answer: by field name in JSON, by `name = value` in
 * text, and a presigned link's signature. An access key id alone opens nothing and stays.
 */
export const withhold = (value: Json): Json => {
  if (Predicate.isString(value)) {
    return withholdText(value);
  }
  if (isList(value)) {
    return value.map(withhold);
  }
  if (isFields(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        SECRET_FIELD.test(key) && Predicate.isString(item)
          ? WITHHELD
          : withhold(item),
      ])
    );
  }
  return value;
};
