// The rest of Zendesk's Support API v2, for what no typed function covers: any read, and the writes
// whose effect stands in api-table.ts, once the person approved exactly that one. Neither carries a
// credential: paths of Zendesk's own credentials refuse to be read, no entry of the table takes one,
// and connect blanks credentials in every answer (see service.ts).
import type { RedirectedTo } from "connect/service";
import { Effect, Schema } from "effect";
import { constUndefined } from "effect/Function";
import { EvlogLogger, implement } from "iii-effect";
import { requirePersonApproval } from "person-approval";

import type { Named } from "./api-table.ts";
import { plain } from "./api-table.ts";
import { matched } from "./api-writes.ts";
import { apiRead, apiWrite } from "./contracts.ts";
import { heldTo, notFound } from "./held.ts";
import { NotOffered } from "./not-offered.ts";
import { service } from "./service.ts";

// Path segments of Zendesk's own credentials; each has typed functions that never return one.
const CREDENTIAL_PATHS = new Set(["api_tokens", "oauth", "signing_secret"]);
// Help Center's signed token, which says who the person is.
const IDENTITY_TOKEN =
  /\/help_center[./](?:.*\/)?integration(?:\.[^/]*)?\/token(?:[./]|$)/iu;
const segmentsOf = (path: string) =>
  new Set(
    path
      .toLowerCase()
      .split("/")
      .map((segment) => segment.replace(/\..*$/u, ""))
  );

const touches = (path: string, names: ReadonlySet<string>) =>
  [...segmentsOf(path)].some((segment) => names.has(segment));

/** Whether a path is one of Zendesk's own credentials. */
const isOwnCredential = (path: string) =>
  touches(path, CREDENTIAL_PATHS) || IDENTITY_TOKEN.test(path);

const OWN_CREDENTIALS =
  "zendesk::api-tokens::*, zendesk::oauth-clients::*, zendesk::oauth-tokens::* and zendesk::webhooks::signing-secret, which never return one";
const refuse = (capability: string, route: string) =>
  Effect.gen(function* refuseIt() {
    const log = yield* EvlogLogger;
    log.set({ zendesk: { not_offered: capability } });
    return yield* new NotOffered({ capability, route, why: "needs_connect" });
  });

const ROOT = "/api/v2";
const API = `${ROOT}/`;

/**
 * A path the caller gave whole as `{+raw}` after the API's prefix: connect puts it in byte for byte
 * and records it as `<raw path>`. The contract lets through only paths under it.
 */
const asRaw = (path: string) => ({
  params: { raw: path.slice(API.length) },
  path: `${API}{+raw}`,
});

const isApiPath = Schema.is(apiRead.input);

/** A redirect within Zendesk is followed only where the caller could have gone. */
const readableAt = ({ path }: RedirectedTo) =>
  isApiPath({ path }) && !isOwnCredential(path) ? asRaw(path) : undefined;

export const apiReadLive = implement(apiRead, ({ account, path, query }) =>
  Effect.gen(function* apiReadHandler() {
    const log = yield* EvlogLogger;
    log.set({ zendesk: { method: "GET", path } });
    if (isOwnCredential(path)) {
      return yield* refuse(
        "reading Zendesk's own credentials",
        OWN_CREDENTIALS
      );
    }
    const body = yield* service.sendHeld(
      { account, method: "GET", ...asRaw(path), query },
      readableAt
    );
    return { body: body ?? null };
  })
);

/**
 * What a person approved, and the reads it is held to, go to the address they name and no further: a
 * redirect is the answer, since nobody can say that where it leads is what they read.
 */
const exactly = (input: Parameters<typeof service.sendHeld>[0]) =>
  service.sendHeld(input, constUndefined);

const Answer = Schema.Record(Schema.String, Schema.Json);
const isRow = Schema.is(Answer);
const Rows = Schema.is(Schema.Array(Answer));

/** A template of the table with its ids filled in: digits, or a side conversation's own code. */
const at = (template: string, ids: Readonly<Record<string, string>>) =>
  `${ROOT}${template.replaceAll(/\{(?<name>\w+)\}/gu, (_, name: string) => ids[name] ?? "")}`;

/** What Zendesk calls a thing now, from its own answer or from the list it is in. */
const nameNow = (
  account: string | undefined,
  { by, id, in: key, path }: Named,
  params: Readonly<Record<string, string>>
) =>
  exactly({
    account,
    method: "GET",
    ...asRaw(at(path, params)),
  }).pipe(
    service.as(Answer),
    Effect.map((answer) => {
      const held = answer[key];
      const row = Rows(held)
        ? held.find((each) => plain(each.id ?? null) === params[id])
        : held;
      return isRow(row) ? row[by] : undefined;
    })
  );

export const apiWriteLive = implement(apiWrite, (input) =>
  Effect.gen(function* apiWriteHandler() {
    yield* requirePersonApproval(apiWrite);
    const log = yield* EvlogLogger;
    const found = matched(input);
    if (found === undefined) {
      return yield* notFound("thing its path names");
    }
    const { entry, params } = found;
    const { account, fields = {}, now = {} } = input;
    log.set({ zendesk: { entry: entry.path, method: entry.method } });
    const ids = {
      ...params,
      ...Object.fromEntries(
        entry.named
          .filter(({ id }) => Object.hasOwn(fields, id))
          .map(({ id }) => [id, plain(fields[id] ?? null)])
      ),
    };
    yield* Effect.forEach(
      entry.named,
      (one) =>
        nameNow(account, one, ids).pipe(
          Effect.flatMap((name) =>
            name === undefined || name === null
              ? notFound("thing its path names")
              : heldTo("thing its path names", name === now[one.thing])
          )
        ),
      { discard: true }
    );
    // A change or a deletion of what a GET of the same path answers hands that back.
    const before =
      entry.method !== "POST" &&
      entry.named.some(({ path }) => path === entry.path)
        ? yield* exactly({
            account,
            method: "GET",
            ...asRaw(at(entry.path, params)),
          })
        : undefined;
    const body = yield* exactly({
      account,
      body: entry.body?.(fields),
      method: entry.method,
      ...asRaw(at(entry.path, params)),
    });
    return before === undefined
      ? { body: body ?? null }
      : { before, body: body ?? null };
  })
);
