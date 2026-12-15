// Whether an answer of a service that lists discovered items is known to be safe to hand back,
// once the item tokens connect knows are blanked from it. Judged by structure where there is one
// and fail-closed where there is not, never by searching values with a pattern: an answer connect
// parsed as JSON is walked key by key, each node once, and any answer handed back as text or
// bytes (XML, a page, text, a download, JSON sent as another type) is safe only when it does not
// mention a credential or an item at all, so what is judged is what the caller reads. Every pass
// is linear in the answer's size.
import { Option, Schema } from "effect";

import type { ApiResponse } from "./api.ts";
import type { Discovered, Service } from "./contracts.ts";
import type { Item } from "./discovered-bounds.ts";

/** What a blanked value reads as. */
export const WITHHELD = "[withheld]";

/** Words that make a field a credential's, whatever else its name says. */
const CREDENTIAL_WORDS = ["token", "secret", "password"] as const;

const isText = Schema.is(Schema.String);
// Shallow: each checks one node's own keys or elements, not what they hold, so a walk that meets
// every node once stays linear.
const JsonRecord = Schema.Record(Schema.String, Schema.Unknown);
const JsonList = Schema.Array(Schema.Unknown);
const isRecord = Schema.is(JsonRecord);
const isList = Schema.is(JsonList);

/** A JSON object or list as connect parsed it: where a walk starts. */
type Walked = typeof JsonList.Type | typeof JsonRecord.Type;
const parseJson = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Unknown)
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
// A numeric entity with or without its closing ;, as a browser reads it, leading zeros and all.
const HEX_ENTITY = /&#x0*(?<hex>[0-9a-f]{1,6});?/giu;
const DECIMAL_ENTITY = /&#0*(?<decimal>\d{1,7});?/gu;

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

/** What may follow a blanked value: the end of a value, never more of one. */
const VALUE_CHARACTER = /[\w.~+/%=-]/u;

/** Characters that may stand between a name and its value: quotes and space. */
const isPadding = (character: string | undefined) =>
  character === '"' ||
  character === "'" ||
  character === " " ||
  character === "\t";

/**
 * Whether a text assigns a credential a value that is not blanked, as a URL, a form, a header or
 * a JSON string written into a string does: every credential name followed by = or : (quotes and
 * space aside) must be followed by nothing, or by the blanked value and then no more of a value.
 */
const assignsCredential = (judged: Judged, text: string): boolean => {
  const read = plain(text);
  return namesOf(judged, false).some((name) => {
    for (
      let at = read.indexOf(name);
      at !== -1;
      at = read.indexOf(name, at + name.length)
    ) {
      let next = at + name.length;
      while (isPadding(read[next])) {
        next += 1;
      }
      if (read[next] === "=" || read[next] === ":") {
        next += 1;
        while (isPadding(read[next])) {
          next += 1;
        }
        const after = read.startsWith(WITHHELD, next)
          ? read[next + WITHHELD.length]
          : read[next];
        if (after !== undefined && VALUE_CHARACTER.test(after)) {
          return true;
        }
      }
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
const blankValue = Schema.is(
  Schema.Union([
    Schema.Null,
    Schema.Undefined,
    Schema.Boolean,
    Schema.Literal(""),
    Schema.Literal(WITHHELD),
  ])
);

/**
 * Walk a parsed JSON answer, key by key and each node once, without recursion: an id that none of
 * the items has, a credential's value that is not blanked, or a string that assigns a credential
 * (a URL with ?X-Plex-Token=…, a header written into it) makes it unsafe. A string that is JSON
 * itself is walked as well.
 */
const walk = (
  judged: Judged,
  json: Walked,
  ids: ReadonlySet<string>
): Unsafe | undefined => {
  const waiting: unknown[] = [json];
  while (waiting.length > 0) {
    const value = waiting.pop();
    if (isText(value)) {
      if (assignsCredential(judged, value)) {
        return "token";
      }
      const inner = value.trimStart();
      if (inner.startsWith("{") || inner.startsWith("[")) {
        const parsed = parseJson(value);
        if (Option.isSome(parsed)) {
          waiting.push(parsed.value);
        }
      }
    } else if (isList(value)) {
      for (const each of value) {
        waiting.push(each);
      }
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

/**
 * What makes an answer unsafe to hand back, if anything: its headers first (a header named like a
 * credential with a value, or one assigning one), then its body: walked when connect parsed it as
 * JSON, and otherwise, as the text or bytes the caller reads, safe only when it mentions no
 * credential and no item. A body of any other shape is not known to be safe.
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
  const { body } = response;
  if (body === null || body === undefined) {
    return undefined;
  }
  if (isText(body)) {
    const text = base64 ? Buffer.from(body, "base64").toString("latin1") : body;
    return mentions(judged, text, true) ? "opaque" : undefined;
  }
  if (isList(body) || isRecord(body)) {
    return walk(judged, body, new Set(items.map(({ id }) => id)));
  }
  return "opaque";
};
