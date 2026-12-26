// The last look at what a tool may print: a service's answer with every field that is named like a
// credential blanked, at any depth. Connect withholds the fields a service's description names;
// a tool reaches more of the service than the functions those were written for.

import { Option, Predicate, Schema } from "effect";

/** What stands where something was blanked, here and in connect. */
const MASKED = "[withheld]";

/** How the name of a field that holds a credential ends, once written as snake_case. */
const CREDENTIAL =
  /(?:^|_)(?:tokens?|token_value|secrets?|passwords?|passphrase|invite_codes?|portal_url|credentials?|authorization|auth_code|pin|jwt|(?:private|api|access|signing|secret|client|sdk)_keys?|key_string|key_value|connection_strings?|connection_url|database_url|plain_text)$/u;
/** Where the next page starts, which only looks like one. */
const PAGING = /(?:^|_)(?:page|next|continuation|cursor|sync)_token$/u;

const snake = (name: string) =>
  name
    .replaceAll(/(?<=[a-z0-9])(?=[A-Z])/gu, "_")
    .replaceAll(/[-.\s]+/gu, "_")
    .toLowerCase();

/** Names already judged: an answer repeats the few names of its fields for each of its rows. */
const judged = new Map<string, boolean>();
const MOST_JUDGED = 5000;

export const namesCredential = (name: string): boolean => {
  const before = judged.get(name);
  if (before !== undefined) {
    return before;
  }
  const plain = snake(name);
  const names = CREDENTIAL.test(plain) && !PAGING.test(plain);
  if (judged.size < MOST_JUDGED) {
    judged.set(name, names);
  }
  return names;
};

// Read as JSON and no further: an answer can be megabytes, and only its names matter here.
const readJson = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Unknown)
);

const readField = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Json)
);

/** A value with every text in it blanked; what is no text stays. */
const blanked = (value: Schema.Json): Schema.Json => {
  if (Predicate.isString(value)) {
    return value === "" ? value : MASKED;
  }
  return Option.getOrNull(
    readField(
      JSON.stringify(value, (_name, inner: Schema.Json) =>
        Predicate.isString(inner) && inner !== "" ? MASKED : inner
      )
    )
  );
};

/** A JSON text with its credentials blanked; undefined when it is none, or has none. */
const maskedJson = (text: string): string | undefined => {
  const given = readJson(text);
  if (Option.isNone(given)) {
    return undefined;
  }
  let found = false;
  const shown = JSON.stringify(given.value, (name, inner: Schema.Json) => {
    if (!namesCredential(name)) {
      return inner;
    }
    // Even when this one is empty: the bytes may hold the field twice, and only the last is seen here.
    found = true;
    return blanked(inner);
  });
  // Written anew only when something was blanked: a long number would come back rounded.
  return found ? shown : undefined;
};

/** An answer's bytes with its credentials blanked, in JSON and in lines of it; else as they came. */
export const maskedBody = (base64: string): string => {
  const text = Buffer.from(base64, "base64")
    .toString("utf-8")
    .replace(/^\uFEFF/u, "");
  const whole = maskedJson(text);
  if (whole !== undefined) {
    return Buffer.from(whole).toString("base64");
  }
  const lines = text.split("\n");
  // Lines of JSON, one value each, as a log comes: told by the first two, never by a search of all.
  const begun = lines.filter((line) => line.trim() !== "").slice(0, 2);
  if (
    begun.length < 2 ||
    !begun.every((line) => /^[{[]/u.test(line.trimStart()))
  ) {
    return base64;
  }
  const shown = lines.map((line) =>
    // Read only when it can be a whole value: a failed read costs far more than this look.
    /[\]}]/u.test(line.trimEnd().slice(-1)) ? (maskedJson(line) ?? line) : line
  );
  return shown.some((line, at) => line !== lines[at])
    ? Buffer.from(shown.join("\n")).toString("base64")
    : base64;
};

/** Connect's note in place of an answer it could not read. */
const NOTE = /^\{"bytes":\d+,"note":"[^"]*"\}$/u;
export const isNote = (base64: string): boolean =>
  // As long as a note may be: an answer can be megabytes.
  base64.length < 400 &&
  NOTE.test(Buffer.from(base64, "base64").toString("utf-8"));

/** Whether something in these bytes was blanked. */
export const holdsBlank = (base64: string): boolean =>
  Buffer.from(base64, "base64").includes(MASKED);
