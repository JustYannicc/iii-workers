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
