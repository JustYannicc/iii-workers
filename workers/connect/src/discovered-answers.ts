// Every answer of a service that lists discovered items has each item's token blanked, as the
// list last read holds them. An answer can name an item that read did not hold: one added since,
// whose token connect does not know and so could not blank. Before such an answer is handed
// back, the list is read again and the answer blanked with what it now holds; when it still
// names an item the list does not, or a token connect does not know, it is withheld.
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
 * What an answer names that these items do not hold: an id that is none of theirs, or a token
 * that is neither blanked nor theirs. Only the kind, never the value.
 */
const unknownIn = (
  text: string,
  discovered: Discovered,
  items: readonly Item[]
): "id" | "token" | undefined => {
  const ids = new Set(items.map(({ id }) => id));
  if (valuesNamed(text, fieldOf(discovered.id)).some((id) => !ids.has(id))) {
    return "id";
  }
  const tokens = new Set(items.map(({ token }) => token));
  const unblanked = valuesNamed(text, fieldOf(discovered.token)).some(
    (value) => value !== "" && value !== WITHHELD && !tokens.has(value)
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
 * sends the request and blanks the tokens it is given. The list as last read is used, or read now
 * when none was. When the answer names an item that read did not hold, the list is read again
 * (a read of the last few seconds stands in only if it holds what the answer names) and the
 * answer blanked with what it now holds. Still naming an item it does not hold, or a token connect
 * does not know, the answer is withheld: what to blank in it is not known.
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
    const last = yield* (yield* Discovery).last(discoveryKey(service, record));
    const known =
      last?.items ?? (yield* readList(service, discovered, record)).items.items;
    const response = yield* answer(tokensOf(known));
    const named = unknownIn(textOf(response, base64), discovered, known);
    if (named === undefined) {
      return response;
    }
    const log = yield* EvlogLogger;
    log.set({ connect: { discovered: { unknown_in_answer: named } } });
    const holds = (items: readonly Item[]) =>
      unknownIn(textOf(response, base64), discovered, items) === undefined;
    const fresh = (yield* readList(service, discovered, record, holds)).items
      .items;
    const blanked = blankedWith(response, base64, tokensOf(fresh));
    const still = unknownIn(textOf(blanked, base64), discovered, fresh);
    if (still !== undefined) {
      log.set({ connect: { discovered: { withheld: still } } });
      return yield* new ServiceUnavailable({
        reason: `${service.name} answered naming an item the account's list does not hold, so the answer is withheld: what in it to blank is not known.`,
        service: service.id,
      });
    }
    return blanked;
  });
