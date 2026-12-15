// Whether an answer of a service that lists discovered items is known to be safe to hand back,
// once the item tokens connect knows are blanked from it. Judged by structure where there is one
// and fail-closed where there is not, never by searching values with a pattern: an answer connect
// parsed as JSON is walked key by key, each node once, and any answer handed back as text or
// bytes (XML, a page, text, a download, JSON sent as another type) is safe only when it does not
// mention a credential or an item at all, so what is judged is what the caller reads. Every pass
// is linear in the answer's size.
import { Option, Predicate, Schema } from "effect";

import type { ApiResponse } from "./api.ts";
import type { Discovered, Service } from "./contracts.ts";
import { WITHHELD, assignsCredential, mentionsAny } from "./credential-text.ts";
import type { Item } from "./discovered-bounds.ts";

/** Words that make a field a credential's, whatever else its name says. */
const CREDENTIAL_WORDS = ["token", "secret", "password"] as const;

const isText = Predicate.isString;
const isScalar = Schema.is(Schema.Union([Schema.Finite, Schema.Boolean]));
// Shallow: each checks one node's own keys or elements, not what they hold, so a walk that meets
// every node once stays linear.
const JsonRecord = Schema.Record(Schema.String, Schema.Unknown);
const JsonList = Schema.Array(Schema.Unknown);
const isList = (value: Waiting["value"]): value is typeof JsonList.Type =>
  Array.isArray(value);
const isRecord = (value: Waiting["value"]): value is typeof JsonRecord.Type =>
  Predicate.isObject(value) && !Array.isArray(value);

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

/** The names a text must not mention to be safe without a structure: credentials, and items. */
const namesOf = (judged: Judged, withId: boolean): readonly string[] => [
  ...CREDENTIAL_WORDS,
  ...judged.declared,
  ...(withId && judged.idField !== "" ? [judged.idField] : []),
];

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

/** A value still to walk, and how many times over JSON written into a string it was read. */
interface Waiting {
  readonly value: (typeof JsonList.Type)[number];
  readonly nested: number;
}

/**
 * One object of an answer: an id none of the items has, or a credential's value that is not
 * blanked, makes it unsafe; every other value waits to be walked.
 */
const judgedRecord = (
  judged: Judged,
  record: typeof JsonRecord.Type,
  ids: ReadonlySet<string>,
  waiting: Waiting[],
  nested: number
): Unsafe | undefined => {
  for (const [name, inner] of Object.entries(record)) {
    // A key is text as much as a value is: an address with a token in it can be one.
    waiting.push({ nested, value: name });
    if (
      name.toLowerCase() === judged.idField &&
      !(isText(inner) && ids.has(inner))
    ) {
      return "id";
    }
    if (!isCredential(judged, name)) {
      waiting.push({ nested, value: inner });
    } else if (!blankValue(inner)) {
      return "token";
    }
  }
  return undefined;
};

/** Whether a string may be JSON itself: an object, a list, or a string written as JSON. */
const looksLikeJson = (text: string) => {
  const trimmed = text.trim();
  const first = trimmed.at(0);
  const last = trimmed.at(-1);
  return (
    trimmed.length >= 2 &&
    trimmed !== WITHHELD &&
    ((first === "{" && last === "}") ||
      (first === "[" && last === "]") ||
      (first === '"' && last === '"'))
  );
};

/**
 * How many strings of an answer are tried as JSON: each try costs a parse, so an answer of more
 * strings that look like JSON than this is not known to be safe.
 */
const MOST_PARSES = 1000;

/**
 * What one walk has spent and kept: the strings tried as JSON, and every other string, judged
 * together at the end, one per line: no escape spans a line, so joining hides no name, and a
 * value running on into the next line only withholds more.
 */
interface Spent {
  parses: number;
  readonly texts: string[];
}

/**
 * One string of an answer: JSON written into it is walked rather than read as text, so what it
 * holds is judged the same way and the text is not decoded once per level, a few times over and
 * no more (each level and each try costs a parse); any other string must assign no credential.
 */
const judgedText = (
  text: string,
  nested: number,
  waiting: Waiting[],
  spent: Spent
): Unsafe | undefined => {
  if (looksLikeJson(text)) {
    spent.parses += 1;
    if (spent.parses > MOST_PARSES) {
      return "opaque";
    }
    const parsed = parseJson(text);
    if (Option.isSome(parsed)) {
      if (nested >= MOST_NESTED) {
        return "opaque";
      }
      waiting.push({ nested: nested + 1, value: parsed.value });
      return undefined;
    }
  }
  spent.texts.push(text);
  return undefined;
};

/** How many times over JSON written into a string is read: deeper is withheld. */
const MOST_NESTED = 2;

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
  const waiting: Waiting[] = [{ nested: 0, value: json }];
  const spent: Spent = { parses: 0, texts: [] };
  while (waiting.length > 0) {
    const next = waiting.pop();
    const value = next?.value;
    const nested = next?.nested ?? 0;
    if (isText(value)) {
      const found = judgedText(value, nested, waiting, spent);
      if (found !== undefined) {
        return found;
      }
    } else if (isList(value)) {
      for (const each of value) {
        waiting.push({ nested, value: each });
      }
    } else if (isRecord(value)) {
      const found = judgedRecord(judged, value, ids, waiting, nested);
      if (found !== undefined) {
        return found;
      }
    }
  }
  return assignsCredential(namesOf(judged, false), spent.texts.join("\n"))
    ? "token"
    : undefined;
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
  const headers = [
    ...Object.entries(response.headers),
    ["content-type", response.content_type ?? ""] as const,
  ];
  for (const [name, value] of headers) {
    if (
      (isCredential(judged, name) && !blankValue(value)) ||
      assignsCredential(namesOf(judged, false), value)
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
    return mentionsAny(namesOf(judged, true), text) ? "opaque" : undefined;
  }
  if (isList(body) || isRecord(body)) {
    return walk(judged, body, new Set(items.map(({ id }) => id)));
  }
  // A bare number or yes or no holds no credential.
  return isScalar(body) ? undefined : "opaque";
};
