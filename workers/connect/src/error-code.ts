// The machine code of a service's refusal, read the same by its worker's kit and by connect.
import * as Base64 from "effect/encoding/Base64";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import { readAnswerJson } from "./answer-json.ts";
import type { Service } from "./contracts.ts";
import { at as pointerAt } from "./json-pointer.ts";
import type { Json } from "./json-pointer.ts";

/** What a service answered: its status, and its body as it was read, JSON or not. */
export interface Refusal {
  readonly body?: unknown;
  readonly status: number;
}

const isJson = Schema.is(Schema.Json);
const isCode = Schema.is(Schema.String);
const isWholeNumber = Schema.is(Schema.Int);

/** Base64 as text; text that is not Base64 as it is. Works without Node, so a page can load the kit. */
const textOf = (base64: string) =>
  Result.getOrElse(Base64.decodeString(base64), () => base64);

/**
 * A refusal's body, whose codes are read. One fetched as bytes is usually JSON all the same; one that
 * cannot be read with certainty says nothing.
 */
export const refusalBody = (
  body: Refusal["body"],
  answer: "base64" | "json" | undefined
): Refusal["body"] => {
  if (answer !== "base64" || !isCode(body)) {
    return body;
  }
  const text = textOf(body);
  const read = readAnswerJson(text);
  if ("json" in read) {
    return read.json;
  }
  return read.unread === "not_json" ? text : "";
};

/** A code where a pointer says: text as it is, a whole number as its digits; nothing else is one. */
const codeAt = (body: Json, pointer: string): string | undefined => {
  const found = pointerAt(body, pointer);
  if (isCode(found) && found !== "") {
    return found;
  }
  return isWholeNumber(found) ? String(found) : undefined;
};

/** How many fields a refusal names at most, and how a name looks: never a sentence, never a value. */
const MOST_FIELDS = 20;
const FIELD_NAME = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/u;

const isObject = Schema.is(Schema.Record(Schema.String, Schema.Unknown));

/**
 * The fields a service objects to, where its description says a refusal lists them
 * (`refused_fields`): the keys of that object alone. What stands behind each key is the service's
 * own text, which may echo what was sent, so it is not read; a key that is no plain name is left
 * out. Undefined when the refusal names none.
 */
export const fieldsIn = (
  service: Pick<Service, "refused_fields">,
  { body }: Pick<Refusal, "body">
): readonly string[] | undefined => {
  if (service.refused_fields === undefined || !isJson(body)) {
    return undefined;
  }
  const found = pointerAt(body, service.refused_fields);
  if (!isObject(found) || Array.isArray(found)) {
    return undefined;
  }
  const names = Object.keys(found)
    .filter((name) => FIELD_NAME.test(name))
    .slice(0, MOST_FIELDS);
  return names.length === 0 ? undefined : names;
};

/**
 * A refusal's machine code, as the service's description declares its errors: the first of its
 * places, in order, that holds one of its codes, else `other`. A place holding a code the
 * description does not declare is passed over, so a specific code (Google's reason) wins over a
 * general one (its status) only when both are declared. Nothing else of the answer is read, so
 * its words never reach the failure.
 */
export const codeIn = (
  service: Pick<Service, "errors">,
  { body }: Pick<Refusal, "body">
): string | undefined => {
  if (service.errors === undefined) {
    return undefined;
  }
  const { at, codes } = service.errors;
  const pointers = isCode(at) ? [at] : at;
  // Only an answer that is JSON holds a code.
  const json = isJson(body) ? body : undefined;
  for (const pointer of pointers) {
    const found = json === undefined ? undefined : codeAt(json, pointer);
    if (found !== undefined && codes.includes(found)) {
      return found;
    }
  }
  return "other";
};
