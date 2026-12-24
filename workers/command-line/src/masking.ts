// The last look at what a tool may print: a service's answer with every field that is named like a
// credential blanked, at any depth. Connect withholds the fields a service's description names;
// a tool reaches more of the service than the functions those were written for.

import { Option, Predicate, Schema } from "effect";

const MASKED = "[withheld]";

/** How the name of a field that holds a credential ends, once written as snake_case. */
const CREDENTIAL =
  /(?:^|_)(?:token|secret|password|passphrase|credentials?|jwt|private_key|api_key|access_key|signing_key|secret_key|client_key|connection_strings?|connection_url|database_url|plain_text)$/u;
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

/** An answer's bytes with its credentials blanked when it is JSON, else as they came. */
export const maskedBody = (base64: string): string => {
  const given = readJson(Buffer.from(base64, "base64").toString("utf-8"));
  if (Option.isNone(given)) {
    return base64;
  }
  let found = false;
  const shown = JSON.stringify(given.value, (name, inner: Schema.Json) => {
    if (!namesCredential(name)) {
      return inner;
    }
    found = true;
    return blanked(inner);
  });
  // Written anew only when something was blanked: a long number would come back rounded.
  return found ? Buffer.from(shown).toString("base64") : base64;
};
