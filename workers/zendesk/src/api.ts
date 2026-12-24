// The rest of Zendesk's Support API v2, for what no typed function covers: any read, and the writes
// whose effect stands in api-table.ts, once the person approved exactly that one. Neither carries a
// credential: paths of Zendesk's own credentials refuse to be read, no entry of the table takes one,
// and connect blanks credentials in every answer (see service.ts).
import { ServiceRefused } from "connect/service";
import type { RedirectedTo } from "connect/service";
import { Effect, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { requirePersonApproval } from "person-approval";

import type { Entry, Fields, Named } from "./api-table.ts";
import { plain } from "./api-table.ts";
import { filesOf, matched, peopleIn } from "./api-writes.ts";
import { apiRead, apiWrite } from "./contracts.ts";
import { filesOn } from "./conversation.ts";
import {
  exactly,
  heldTo,
  notFound,
  sameAddress,
  samePeople,
  ticketNow,
} from "./held.ts";
import { NotOffered } from "./not-offered.ts";
import { service } from "./service.ts";
import { afterwards, whomIn, WhoMayUseIt } from "./who-may-use.ts";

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

/** A redirect is followed only within Zendesk, and only where the caller could have gone. */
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
      { account, method: "GET", redirects: "none", ...asRaw(path), query },
      readableAt
    );
    return { body: body ?? null };
  })
);

const Answer = Schema.Record(Schema.String, Schema.Json);
const isRow = Schema.is(Answer);
const Rows = Schema.is(Schema.Array(Answer));

/** A template of the table with its ids filled in: digits, or a side conversation's own code. */
const at = (template: string, ids: Readonly<Record<string, string>>) =>
  `${ROOT}${template.replaceAll(/\{(?<name>\w+)\}/gu, (_, name: string) => ids[name] ?? "")}`;

/** A field of an answer, dotted for one inside another. */
const fieldAt = (row: typeof Answer.Type, dotted: string) => {
  let inner: typeof Schema.Json.Type | undefined = row;
  for (const key of dotted.split(".")) {
    inner = isRow(inner) ? inner[key] : undefined;
  }
  return inner === "" || inner === null ? undefined : inner;
};

// Zendesk lists 100 deleted tickets at a time. Past ten lists a minute it refuses (429), and the call
// fails with that; past a hundred pages it slows further.
const MOST_PAGES = 100;

/** The one thing of an id: the answer's own, or its row in the list, the newest deletion first. */
const rowOf = Effect.fnUntraced(function* rowOf(
  account: string | undefined,
  { id, in: key, path }: Named,
  params: Readonly<Record<string, string>>
) {
  const isListed = key === "deleted_tickets";
  for (let page = 1; page <= (isListed ? MOST_PAGES : 1); page += 1) {
    const answer = yield* exactly({
      account,
      method: "GET",
      ...asRaw(at(path, params)),
      query: isListed
        ? { page, sort_by: "deleted_at", sort_order: "desc" }
        : undefined,
    }).pipe(service.as(Answer));
    const held = answer[key];
    const row = Rows(held)
      ? held.find((each) => plain(each.id ?? null) === params[id])
      : held;
    if (isRow(row)) {
      return row;
    }
    if ((answer.next_page ?? null) === null) {
      break;
    }
  }
  return null;
});

/** The thing of an id is what the person read: a ticket with its people, anything else by name. */
const isNamed = Effect.fnUntraced(function* isNamed(
  account: string | undefined,
  one: Named,
  params: Readonly<Record<string, string>>,
  { fields = {}, now = {} }: typeof apiWrite.input.Type
) {
  const what = "thing its path names";
  const { by, or, people, thing } = one;
  const files = filesOf(one, fields);
  if (files !== undefined) {
    const there = yield* filesOn(account, Number(params[one.id]));
    yield* heldTo(what, there === now[files]);
  }
  if (people !== undefined) {
    const there = yield* ticketNow(account, Number(params[one.id]));
    return yield* heldTo(
      what,
      there.subject_now === now[thing] &&
        sameAddress(there.requester_now, now[people.requester] ?? "") &&
        (people.others === undefined ||
          samePeople(
            // Followers are let in only where Zendesk has no CCs apart from them.
            Array.isArray(there.ticket.email_cc_ids)
              ? there.cc_now
              : [...there.cc_now, ...there.followers_now],
            peopleIn(now[people.others])
          ))
    );
  }
  const row = yield* rowOf(account, one, params);
  const name =
    row === null
      ? undefined
      : (fieldAt(row, by) ?? (or === undefined ? undefined : fieldAt(row, or)));
  return yield* name === undefined
    ? notFound(what)
    : heldTo(what, name === now[thing]);
});

const NOTHING: Fields = {};

/** Who may use the view or the macro an answer is about, as Zendesk writes it. */
const restrictionIn = (
  { named }: Entry,
  answer: typeof Schema.Json.Type | undefined
) => {
  const row = isRow(answer) ? answer[named[0]?.in ?? ""] : undefined;
  return isRow(row) ? row.restriction : undefined;
};

/** Who may use a view or a macro, as a change sends it again: nothing for everybody. */
const sentAgain = Effect.fnUntraced(function* sentAgain(
  restriction: typeof Schema.Json.Type | undefined
) {
  if (restriction === undefined || whomIn(restriction) === undefined) {
    return yield* new WhoMayUseIt({ reason: "not_said" });
  }
  return restriction === null ? {} : { restriction };
});

/** How Zendesk answers a value it will not take. */
const NOT_TAKEN: ReadonlySet<number> = new Set([400, 422]);

export const apiWriteLive = implement(apiWrite, (input) =>
  Effect.gen(function* apiWriteHandler() {
    yield* requirePersonApproval(apiWrite);
    const log = yield* EvlogLogger;
    const found = matched(input);
    if (found === undefined) {
      return yield* notFound("thing its path names");
    }
    const { entry, params } = found;
    const { account, fields = {} } = input;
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
      (one) => isNamed(account, one, ids, input),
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
          }).pipe(service.as(Schema.Json))
        : undefined;
    const whom = restrictionIn(entry, before);
    const again: Fields =
      entry.isForSome === true ? yield* sentAgain(whom) : NOTHING;
    const body = yield* exactly({
      account,
      body: entry.body?.({ ...again, ...fields }),
      method: entry.method,
      ...asRaw(at(entry.path, params)),
    }).pipe(
      service.as(Schema.UndefinedOr(Schema.Json)),
      Effect.mapError((failure) =>
        failure instanceof ServiceRefused &&
        Object.hasOwn(again, "restriction") &&
        NOT_TAKEN.has(failure.status)
          ? new WhoMayUseIt({ reason: "refused", status: failure.status })
          : failure
      )
    );
    const answer =
      before === undefined
        ? { body: body ?? null }
        : { before, body: body ?? null };
    return entry.isForSome === undefined
      ? answer
      : {
          ...answer,
          who_may_use_it: afterwards(whom, restrictionIn(entry, body)),
        };
  })
);
