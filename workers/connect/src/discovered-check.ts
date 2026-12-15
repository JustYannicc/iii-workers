// Whether an answer of a service that lists discovered items is known to be safe to hand back,
// once the item tokens connect knows are blanked from it. Judged by structure where there is one
// and fail-closed where there is not, never by searching values with a pattern: a JSON answer is
// walked key by key, and any other answer (XML, a page, text, a download) is safe only when it
// does not mention a credential at all. Every pass is linear in the answer's size.
import { Option, Schema } from "effect";

import type { ApiResponse } from "./api.ts";
import type { Discovered, Service } from "./contracts.ts";
import type { Item } from "./discovered-bounds.ts";

/** What a blanked value reads as. */
export const WITHHELD = "[withheld]";

/** Words that make a field a credential's, whatever else its name says. */
const CREDENTIAL_WORDS = ["token", "secret", "password"] as const;

/** A JSON value, as an answer's body is parsed. */
type Json = typeof Schema.Json.Type;

const isText = Schema.is(Schema.String);
const isRecord = Schema.is(Schema.Record(Schema.String, Schema.Json));
const isList = Schema.is(Schema.Array(Schema.Json));
const asJson = Schema.decodeUnknownOption(Schema.Json);
const parseJson = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Json)
);

/**
 * What is wrong with an answer: it names an item the items do not hold (`id`), holds a
 * credential's value that is not blanked (`token`), so the list may be read again to blank it; or
 * it is not JSON and mentions a credential or an item (`opaque`), which no read can make safe.
 */
export type Unsafe = "id" | "opaque" | "token";

/** What a service's answers are judged by. */
export interface Judged {
  /** The field an item's id is under, in lower case; "" for none. */
  readonly idField: string;
  /** Field names, in lower case, that hold a credential beside any named with a credential word. */
  readonly declared: ReadonlySet<string>;
}

/** The field a pointer ends in, which an answer names: clientIdentifier for /clientIdentifier. */
const fieldOf = (pointer: string): string =>
  pointer
    .slice(pointer.lastIndexOf("/") + 1)
    .replaceAll("~1", "/")
    .replaceAll("~0", "~");

/** How a service's answers are judged: its items' id and token fields, and what it withholds. */
export const judgedBy = (service: Service, discovered: Discovered): Judged => ({
  declared: new Set(
    [
      fieldOf(discovered.token),
      ...(service.api.withhold ?? []).flatMap((entry) =>
        isText(entry) ? [entry] : entry.fields
      ),
    ].flatMap((name) => (name === "" ? [] : [name.toLowerCase()]))
  ),
  idField: fieldOf(discovered.id).toLowerCase(),
});

/** Whether a field, by its name, holds a credential. */
const isCredential = (judged: Judged, name: string) => {
  const lower = name.toLowerCase();
  return (
    judged.declared.has(lower) ||
    CREDENTIAL_WORDS.some((word) => lower.includes(word))
  );
};

const PERCENT = /%(?<hex>[0-9a-f]{2})/giu;
const UNICODE_ESCAPE = /\\u(?<hex>[0-9a-f]{4})/giu;
const HEX_ENTITY = /&#x(?<hex>[0-9a-f]{1,6});/giu;
const DECIMAL_ENTITY = /&#(?<decimal>\d{1,7});/gu;

const fromCode = (code: number) =>
  code <= 0x10_ff_ff ? String.fromCodePoint(code) : "";

/**
 * Text as a reader would take it, in lower case: percent-encoding (twice over), JSON's \u escapes
 * and HTML's numeric entities decoded, so a name spelled through them is still seen.
 */
const plain = (text: string): string => {
  let decoded = text;
  for (let pass = 0; pass < 2; pass += 1) {
    decoded = decoded.replaceAll(PERCENT, (_, hex: string) =>
      fromCode(Number.parseInt(hex, 16))
    );
  }
  return decoded
    .replaceAll(UNICODE_ESCAPE, (_, hex: string) =>
      fromCode(Number.parseInt(hex, 16))
    )
    .replaceAll(HEX_ENTITY, (_, hex: string) =>
      fromCode(Number.parseInt(hex, 16))
    )
    .replaceAll(DECIMAL_ENTITY, (_, decimal: string) =>
      fromCode(Math.trunc(Number(decimal)))
    )
    .toLowerCase();
};

/** The names a text must not mention to be safe without a structure: credentials, and items. */
const namesOf = (judged: Judged, withId: boolean): readonly string[] => [
  ...CREDENTIAL_WORDS,
  ...judged.declared,
  ...(withId && judged.idField !== "" ? [judged.idField] : []),
];

/**
 * Whether a text assigns a credential a value that is not blanked (token=…, x-plex-token=…), as a
 * URL, a form or a header value does: every `name=` must be followed by the blanked value.
 */
const assignsCredential = (judged: Judged, text: string): boolean => {
  const read = plain(text);
  return namesOf(judged, false).some((name) => {
    const assignment = `${name}=`;
    let at = read.indexOf(assignment);
    while (at !== -1) {
      const value = read.slice(
        at + assignment.length,
        at + assignment.length + WITHHELD.length
      );
      if (value !== WITHHELD) {
        return true;
      }
      at = read.indexOf(assignment, at + assignment.length);
    }
    return false;
  });
};

/** Whether a text mentions a credential, or an item when `withId`, at all. */
const mentions = (judged: Judged, text: string, withId: boolean): boolean => {
  const read = plain(text);
  return namesOf(judged, withId).some((name) => read.includes(name));
};

/** Whether a credential's value is blanked, or none: an empty or absent value, or a yes or no. */
const blankValue = (value: Json | undefined) =>
  value === null ||
  value === undefined ||
  value === true ||
  value === false ||
  value === "" ||
  value === WITHHELD;

/**
 * Walk a parsed JSON answer, key by key, without recursion: an id that none of the items has, a
 * credential's value that is not blanked, or a string that assigns a credential (a URL with
 * ?X-Plex-Token=…) makes it unsafe.
 */
const walk = (
  judged: Judged,
  json: Json,
  ids: ReadonlySet<string>
): Unsafe | undefined => {
  const waiting: Json[] = [json];
  while (waiting.length > 0) {
    const value = waiting.pop();
    if (isText(value)) {
      if (assignsCredential(judged, value)) {
        return "token";
      }
    } else if (isList(value)) {
      waiting.push(...value);
    } else if (isRecord(value)) {
      for (const [name, inner] of Object.entries(value)) {
        const lower = name.toLowerCase();
        if (lower === judged.idField && !(isText(inner) && ids.has(inner))) {
          return "id";
        }
        if (isCredential(judged, name)) {
          if (!blankValue(inner)) {
            return "token";
          }
        } else {
          waiting.push(inner);
        }
      }
    }
  }
  return undefined;
};

/** An answer's body as the caller reads it, when it is text: decoded when it is base64. */
const textOf = (response: ApiResponse, base64: boolean): string | undefined => {
  const { body } = response;
  if (!isText(body)) {
    return undefined;
  }
  return base64 ? Buffer.from(body, "base64").toString("latin1") : body;
};

/** The JSON an answer's body holds, when it is JSON: as parsed, or read from its text. */
const jsonOf = (response: ApiResponse, text: string | undefined) => {
  if (text === undefined) {
    return asJson(response.body);
  }
  const trimmed = text.trimStart();
  return trimmed.startsWith("{") || trimmed.startsWith("[")
    ? parseJson(text)
    : Option.none();
};

/**
 * What makes an answer unsafe to hand back, if anything: its headers first (a header named like a
 * credential with a value, or one assigning one), then its body, walked as JSON when it is JSON
 * and otherwise safe only when it mentions no credential and no item.
 */
export const unsafeIn = (
  judged: Judged,
  response: ApiResponse,
  base64: boolean,
  items: readonly Item[]
): Unsafe | undefined => {
  for (const [name, value] of Object.entries(response.headers)) {
    if (
      (isCredential(judged, name) && !blankValue(value)) ||
      assignsCredential(judged, value)
    ) {
      return "token";
    }
  }
  if (response.body === null || response.body === undefined) {
    return undefined;
  }
  const text = textOf(response, base64);
  const json = jsonOf(response, text);
  if (Option.isSome(json)) {
    return walk(judged, json.value, new Set(items.map(({ id }) => id)));
  }
  return text !== undefined && mentions(judged, text, true)
    ? "opaque"
    : undefined;
};
