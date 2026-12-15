// Every answer of a service that lists discovered items has each item's token blanked, as the
// list holds them: the list kept for cache_seconds, read again before the request once that has
// passed. An answer can still name an item that read did not hold, one added since, whose token
// connect does not know and so could not blank, at the list's path or any other (Plex's older
// /api/resources lists the servers too). Before such an answer is handed back, its body and
// headers are checked: an id the list does not hold, or any credential's value left in it, makes
// connect read the list again and blank the answer with what it now holds; still holding one, the
// answer is withheld.
import { Effect, Option, Redacted, Schema } from "effect";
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
const parseJson = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Unknown)
);

/** The field a pointer ends in, which an answer names: clientIdentifier for /clientIdentifier. */
const fieldOf = (pointer: string): string =>
  pointer
    .slice(pointer.lastIndexOf("/") + 1)
    .replaceAll("~1", "/")
    .replaceAll("~0", "~");

const SPECIAL = /[$()*+.?[\\\]^{|}]/gu;

/** How a field's name is matched: as a JSON member's name, and as a name in markup or a URL. */
interface Field {
  readonly member: string;
  readonly markup: string;
}

/** A field name as patterns that match only itself. */
const literal = (name: string): Field => {
  const exact = name.replaceAll(SPECIAL, String.raw`\$&`);
  return { markup: exact, member: exact };
};

/**
 * Any field named like a credential, whatever the service calls it: authToken, X-Plex-Token,
 * access_token, client_secret, "access token", plex:accessToken, password. Its value is a
 * credential unless it is blanked. The name is bounded, so a long run of name characters costs a
 * bounded look at each start, never a search back and forth through it.
 */
const CREDENTIAL_NAME: Field = {
  markup: String.raw`[\w.:-]{0,64}(?:token|secret|password)[\w.:-]{0,64}`,
  member: String.raw`[^"\\]{0,64}(?:token|secret|password)[^"\\]{0,64}`,
};

/** What stands for a value that is not plain text: a list, an object, a number, or nested markup. */
const STRUCTURED = "[structured]";

/**
 * Every value an answer gives under a field, in whatever form it holds it, in any case: a JSON
 * member ("name": "value", or a list, object or number there, which counts as a value), an XML
 * or HTML attribute (name="value", name='value'), an element (<name …>value</name>, or nested
 * markup or CDATA inside it, which counts as a value), or a parameter of a URL or form
 * (?name=value, &name=value, ;name=value), or a header line (name: value). Each alternative is anchored on a fixed character
 * and scans no further than the next quote or tag, so a long answer is read in linear time.
 */
const valuesNamed = (text: string, field: Field): string[] => {
  const { markup, member } = field;
  const named = new RegExp(
    [
      String.raw`"${member}"\s*:\s*(?:"(?<member>(?:[^"\\]|\\[\s\S])*)"|(?<structured>[[{\d-]))`,
      String.raw`(?<![\w.:-])${markup}\s*=\s*(?:"(?<double>[^"]*)"|'(?<single>[^']*)')`,
      String.raw`<${markup}(?:\s[^<>]*)?>(?:(?<element>[^<]*)<\/|[^<]*(?<nested><))`,
      String.raw`[?&;]${markup}=(?<parameter>[^&#\s"'<>;]*)`,
      String.raw`^${markup}:[ \t]*(?<header>[^\r\n]*)`,
    ].join("|"),
    "gimu"
  );
  return [...text.matchAll(named)].map(({ groups }) => {
    if (groups?.structured !== undefined || groups?.nested !== undefined) {
      return STRUCTURED;
    }
    return (
      groups?.member ??
      groups?.double ??
      groups?.single ??
      groups?.element ??
      groups?.parameter ??
      groups?.header ??
      ""
    );
  });
};

/**
 * An answer as the caller would read it, headers included: the body decoded when it is base64,
 * written out when it is parsed JSON.
 */
const textOf = (response: ApiResponse, base64: boolean): string => {
  const { body } = response;
  const headers = Object.entries(response.headers)
    .map(([name, value]) => `${name}: ${value}`)
    .join("\n");
  if (body === null || body === undefined) {
    return headers;
  }
  if (isText(body)) {
    const text = base64 ? Buffer.from(body, "base64").toString("latin1") : body;
    return `${headers}\n${text}`;
  }
  return `${headers}\n${JSON.stringify(body)}`;
};

/**
 * The patterns of the fields that hold a credential in the service's answers: its items' token
 * field, every field it names to withhold, at whatever path, and any field named like one.
 */
const credentialFields = (
  service: Service,
  discovered: Discovered
): readonly Field[] => [
  ...[
    ...new Set([
      fieldOf(discovered.token),
      ...(service.api.withhold ?? []).flatMap((entry) =>
        isText(entry) ? [entry] : entry.fields
      ),
    ]),
  ].map(literal),
  CREDENTIAL_NAME,
];

/**
 * What an answer holds that is not known to be safe: an id none of these items has, or any value
 * under a credential's field that is not blanked (a token connect knows and still finds is no
 * safer than one it does not). Only the kind, never the value.
 */
const unknownIn = (
  text: string,
  discovered: Discovered,
  fields: readonly Field[],
  items: readonly Item[]
): "id" | "token" | undefined => {
  const ids = new Set(items.map(({ id }) => id));
  const idField = fieldOf(discovered.id);
  if (
    idField !== "" &&
    valuesNamed(text, literal(idField)).some((id) => !ids.has(id))
  ) {
    return "id";
  }
  const unblanked = fields.some((field) =>
    valuesNamed(text, field).some((value) => value !== "" && value !== WITHHELD)
  );
  return unblanked ? "token" : undefined;
};

/** The tokens of these items, to blank. */
const tokensOf = (items: readonly Item[]) =>
  items.flatMap(({ token }) =>
    token === undefined ? [] : [Redacted.make(token)]
  );

/**
 * The answer with these tokens blanked from its body and headers, whatever their length, as send
 * blanks the tokens it is given beside its own; nothing when its body no longer reads as JSON.
 */
const blankedWith = (
  response: ApiResponse,
  base64: boolean,
  tokens: readonly Redacted.Redacted[]
): ApiResponse | undefined => {
  const scrub = (text: string, encoding: BufferEncoding) =>
    scrubAll(Buffer.from(text, encoding), [], tokens).toString(encoding);
  const headers = Object.fromEntries(
    Object.entries(response.headers).map(([name, value]) => [
      name,
      scrub(value, "utf-8"),
    ])
  );
  const { body } = response;
  if (body === null || body === undefined) {
    return { ...response, headers };
  }
  if (isText(body)) {
    return {
      ...response,
      body: scrub(body, base64 ? "base64" : "utf-8"),
      headers,
    };
  }
  const parsed = parseJson(scrub(JSON.stringify(body), "utf-8"));
  return Option.isSome(parsed)
    ? { ...response, body: parsed.value, headers }
    : undefined;
};

/**
 * An answer of a service that lists discovered items, with every item's token blanked: `answer`
 * sends the request and blanks the tokens it is given. The list kept for cache_seconds is used,
 * or read before the request when none is kept that recently. When the answer, body or headers,
 * names an item that read did not hold or still holds a credential's value, the list is read
 * again (once within the few seconds a read stands in, however often it is asked) and the answer
 * blanked with what it now holds. Still holding one, the answer is withheld: what to blank in it
 * is not known. The request was sent all the same.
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
    const holds = (items: readonly Item[]) => {
      const tried = blankedWith(response, base64, tokensOf(items));
      return (
        tried !== undefined &&
        unknownIn(textOf(tried, base64), discovered, fields, items) ===
          undefined
      );
    };
    const withheld = new ServiceUnavailable({
      reason: `${service.name} answered with an item or a credential the account's list does not account for, so the answer is withheld: what in it to blank is not known. The request was sent; do not repeat a write on this failure alone.`,
      service: service.id,
    });
    // The request went out before this read: a read that fails withholds the answer the same way,
    // so the caller is told the request was sent whatever stopped the read.
    const fresh = yield* readList(service, discovered, record, holds).pipe(
      Effect.tapError((failure) =>
        Effect.sync(() => {
          log.set({ connect: { discovered: { reread_failed: failure._tag } } });
        })
      ),
      Effect.mapError(() => withheld)
    );
    const blanked = blankedWith(response, base64, tokensOf(fresh.items.items));
    const still =
      blanked === undefined
        ? "token"
        : unknownIn(
            textOf(blanked, base64),
            discovered,
            fields,
            fresh.items.items
          );
    if (blanked === undefined || still !== undefined) {
      log.set({ connect: { discovered: { withheld: still } } });
      return yield* withheld;
    }
    return blanked;
  });
