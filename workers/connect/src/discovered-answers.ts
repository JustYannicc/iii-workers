// Every answer of a service that lists discovered items has each item's token blanked, as the
// list holds them: the list kept for cache_seconds, read again before the request once that has
// passed. An answer can still name an item that read did not hold, one added since, whose token
// connect does not know and so could not blank, at the list's path or any other (Plex's older
// /api/resources lists the servers too). Before such an answer is handed back, the list is read
// again and the answer blanked with what it now holds; when it still names an item the list does
// not, or holds a credential connect does not know, it is withheld.
import { Effect, Redacted, Schema } from "effect";
import { EvlogLogger } from "iii-effect";

import type { AccountRecord } from "./accounts.ts";
import { scrubAll } from "./api.ts";
import type { ApiResponse } from "./api.ts";
import { ServiceUnavailable } from "./contracts.ts";
import type { Discovered, Service } from "./contracts.ts";
import type { Item } from "./discovered-bounds.ts";
import { Discovery, discoveryKey, readList } from "./discovered.ts";

/** What a blanked value reads as. */
const WITHHELD = "[withheld]";

const isText = Schema.is(Schema.String);

/** The field a pointer ends in, which an answer names: clientIdentifier for /clientIdentifier. */
const fieldOf = (pointer: string): string =>
  pointer
    .slice(pointer.lastIndexOf("/") + 1)
    .replaceAll("~1", "/")
    .replaceAll("~0", "~");

const SPECIAL = /[$()*+.?[\\\]^{|}]/gu;

/**
 * Every value an answer gives under a field, in whatever form it holds it: a JSON member
 * ("name": "value"), an XML or HTML attribute (name="value"), or an element (<name>value</name>).
 */
const valuesNamed = (text: string, name: string): string[] => {
  if (name === "") {
    return [];
  }
  const field = name.replaceAll(SPECIAL, String.raw`\$&`);
  const named = new RegExp(
    String.raw`"${field}"\s*:\s*"(?<member>(?:[^"\\]|\\.)*)"|\b${field}\s*=\s*(?:"(?<double>[^"]*)"|'(?<single>[^']*)')|<${field}>(?<element>[^<]*)</${field}>`,
    "gu"
  );
  return [...text.matchAll(named)].map(
    ({ groups }) =>
      groups?.member ??
      groups?.double ??
      groups?.single ??
      groups?.element ??
      ""
  );
};

/** An answer's body as text: what the caller would read, decoded when it is base64. */
const textOf = (response: ApiResponse, base64: boolean): string => {
  const { body } = response;
  if (body === null || body === undefined) {
    return "";
  }
  if (isText(body)) {
    return base64 ? Buffer.from(body, "base64").toString("latin1") : body;
  }
  return JSON.stringify(body);
};

/**
 * The fields that hold a credential in the service's answers: its items' token field, and every
 * field it names to withhold, at whatever path, since any of them may hold an item's token.
 */
const credentialFields = (service: Service, discovered: Discovered) => [
  ...new Set([
    fieldOf(discovered.token),
    ...(service.api.withhold ?? []).flatMap((entry) =>
      isText(entry) ? [entry] : entry.fields
    ),
  ]),
];

/**
 * What an answer names that these items do not hold: an id that is none of theirs, or a value
 * under a credential's field that is neither blanked nor one of their tokens. Only the kind,
 * never the value.
 */
const unknownIn = (
  text: string,
  discovered: Discovered,
  fields: readonly string[],
  items: readonly Item[]
): "id" | "token" | undefined => {
  const ids = new Set(items.map(({ id }) => id));
  if (valuesNamed(text, fieldOf(discovered.id)).some((id) => !ids.has(id))) {
    return "id";
  }
  const tokens = new Set(items.map(({ token }) => token));
  const unblanked = fields.some((field) =>
    valuesNamed(text, field).some(
      (value) => value !== "" && value !== WITHHELD && !tokens.has(value)
    )
  );
  return unblanked ? "token" : undefined;
};

/** The tokens of these items, to blank. */
const tokensOf = (items: readonly Item[]) =>
  items.flatMap(({ token }) =>
    token === undefined ? [] : [Redacted.make(token)]
  );

/** The answer with these tokens blanked from its body and headers, as send blanks them. */
const blankedWith = (
  response: ApiResponse,
  base64: boolean,
  tokens: readonly Redacted.Redacted[]
): ApiResponse => {
  const scrub = (text: string, encoding: BufferEncoding) =>
    scrubAll(Buffer.from(text, encoding), tokens).toString(encoding);
  const { body } = response;
  const blankedBody = (): ApiResponse["body"] => {
    if (body === null || body === undefined) {
      return body;
    }
    if (isText(body)) {
      return scrub(body, base64 ? "base64" : "utf-8");
    }
    return JSON.parse(scrub(JSON.stringify(body), "utf-8"));
  };
  return {
    ...response,
    body: blankedBody(),
    headers: Object.fromEntries(
      Object.entries(response.headers).map(([name, value]) => [
        name,
        scrub(value, "utf-8"),
      ])
    ),
  };
};

/**
 * An answer of a service that lists discovered items, with every item's token blanked: `answer`
 * sends the request and blanks the tokens it is given. The list kept for cache_seconds is used,
 * or read before the request when none is kept that recently. When the answer names an item that
 * read did not hold, the list is read again (a read of the last few seconds stands in only if it
 * holds what the answer names) and the answer blanked with what it now holds. Still naming an
 * item it does not hold, or holding a credential connect does not know, the answer is withheld:
 * what to blank in it is not known.
 */
export const answeredWithItems = <E, R>(
  service: Service,
  discovered: Discovered,
  record: AccountRecord,
  base64: boolean,
  answer: (
    blank: readonly Redacted.Redacted[]
  ) => Effect.Effect<ApiResponse, E, R>
) =>
  Effect.gen(function* checkedAnswer() {
    const kept = yield* (yield* Discovery).kept(
      discoveryKey(service, record),
      discovered.cache_seconds
    );
    const known =
      kept?.items ?? (yield* readList(service, discovered, record)).items.items;
    const fields = credentialFields(service, discovered);
    const response = yield* answer(tokensOf(known));
    const named = unknownIn(
      textOf(response, base64),
      discovered,
      fields,
      known
    );
    if (named === undefined) {
      return response;
    }
    const log = yield* EvlogLogger;
    log.set({ connect: { discovered: { unknown_in_answer: named } } });
    const holds = (items: readonly Item[]) =>
      unknownIn(textOf(response, base64), discovered, fields, items) ===
      undefined;
    const fresh = (yield* readList(service, discovered, record, holds)).items
      .items;
    const blanked = blankedWith(response, base64, tokensOf(fresh));
    const still = unknownIn(textOf(blanked, base64), discovered, fields, fresh);
    if (still !== undefined) {
      log.set({ connect: { discovered: { withheld: still } } });
      return yield* new ServiceUnavailable({
        reason: `${service.name} answered naming an item the account's list does not hold, so the answer is withheld: what in it to blank is not known.`,
        service: service.id,
      });
    }
    return blanked;
  });
