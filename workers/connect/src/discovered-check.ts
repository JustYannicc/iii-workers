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
import { plain } from "./plain-text.ts";

/** What a blanked value reads as. */
export const WITHHELD = "[withheld]";

/** Words that make a field a credential's, whatever else its name says. */
const CREDENTIAL_WORDS = ["token", "secret", "password"] as const;

const isText = Schema.is(Schema.String);
const isScalar = Schema.is(Schema.Union([Schema.Finite, Schema.Boolean]));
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

/** The names a text must not mention to be safe without a structure: credentials, and items. */
const namesOf = (judged: Judged, withId: boolean): readonly string[] => [
  ...CREDENTIAL_WORDS,
  ...judged.declared,
  ...(withId && judged.idField !== "" ? [judged.idField] : []),
];

/** What may follow a blanked value: the end of a value, never more of one. */
const VALUE_CHARACTER = /[\w.~+/%=-]/u;

/** Characters that may stand between a name and its value: quotes, their escapes, and space. */
const isPadding = (character: string | undefined) =>
  character === '"' ||
  character === "'" ||
  character === "\\" ||
  character === " " ||
  character === "\t" ||
  character === "\r" ||
  character === "\n";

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
  const start = text.trimStart();
  return (
    start.startsWith("{") || start.startsWith("[") || start.startsWith('"')
  );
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
  while (waiting.length > 0) {
    const next = waiting.pop();
    const value = next?.value;
    const nested = next?.nested ?? 0;
    if (isText(value)) {
      // JSON written into a string is walked rather than read as text: what it holds is judged
      // the same way, and the text is not decoded once per level. It is read a few times over
      // and no more, since each level costs a parse: one written deeper is not known to be safe.
      const parsed = looksLikeJson(value) ? parseJson(value) : Option.none();
      if (Option.isSome(parsed)) {
        if (nested >= MOST_NESTED) {
          return "opaque";
        }
        waiting.push({ nested: nested + 1, value: parsed.value });
      } else if (assignsCredential(judged, value)) {
        return "token";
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
  // A bare number or yes or no holds no credential.
  return isScalar(body) ? undefined : "opaque";
};
