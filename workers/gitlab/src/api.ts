// The way to the rest of GitLab's REST API: any read, and a write api-table.ts knows, once the person
// approved exactly it. GitLab's status and body are handed on as they are: a refusal is its answer to
// read, not a failure. Connect withholds the fields that hold a credential, and one inside a text or
// an address is blanked here.
import { request, ServiceUnavailable } from "connect/contracts";
import {
  given,
  ServiceRefused,
  statusMeant,
  unansweredMeant,
} from "connect/service";
import type { ServiceCall } from "connect/service";
import { Effect, pipe, Record, Schema } from "effect";
import * as Predicate from "effect/Predicate";
import { call, implement } from "iii-effect";
import { isRefusal } from "item-pages";
import { requirePersonApproval } from "person-approval";

import type { Named } from "./api-table.ts";
import { matched, pathOf, spelledIn } from "./api-writes.ts";
import type { ApiWrite, Matched } from "./api-writes.ts";
import { api, apiGet, NotOffered, NotWhatWasApproved } from "./contracts.ts";
import { credentialRefusal } from "./credentials.ts";
import { ALREADY_SO } from "./ending.ts";
import { heldRead } from "./held-reads.ts";
import { heldTo } from "./held.ts";
import { tellingIfOpen, wrote } from "./items/news.ts";
import { isFields } from "./json.ts";
import type { Json } from "./json.ts";
import { MOST_REDIRECTS, redirectedRead } from "./redirects.ts";
import { isDamaged } from "./requests.ts";
import { API, note, pagingHeaders, service } from "./service.ts";
import { blanked, blankedText } from "./tokens.ts";

const REST = `${API}/`;
const isJson = Schema.is(Schema.Json);

/** How a zip begins, an empty one too: a small one can come through as text without a byte lost. */
const ZIPS = ["PK\u0003\u0004", "PK\u0005\u0006"];

/**
 * A REST path in its one canonical form (paths.ts): `{+raw}` after the API's prefix, which connect
 * puts in byte for byte and records as `<raw path>`.
 */
const asRaw = (path: string) => ({
  params: { raw: path.slice(REST.length) },
  path: `${REST}{+raw}`,
});

interface Sending extends Pick<ServiceCall, "account" | "body" | "method"> {
  readonly query?: Readonly<Record<string, string>> | undefined;
}

/** A path template and what fills it. */
interface Where {
  readonly params?: Readonly<Record<string, string>>;
  readonly path: string;
}

/** One request through connect, its answer as GitLab gave it, and where that sends it on to. */
const sendOnce = Effect.fnUntraced(function* sendOnce(
  where: Where,
  { account, body, method, query }: Sending
) {
  const answer = yield* call(
    request,
    {
      ...where,
      ...given({ account, body, query }),
      method,
      redirects: "none",
      service: service.id,
    },
    { reads: method === "GET" }
  ).pipe(
    Effect.catchTags({
      // Never the engine's own words, and for a write what a missing answer leaves open.
      CallFailed: (failure) =>
        Effect.fail(
          new ServiceUnavailable({
            reason: unansweredMeant(failure, method),
            service: service.id,
          })
        ),
      // Connect refuses this to a worker that may not send for the service, and this one is the
      // service's own: a fault, as in connect's kit.
      NotOwner: Effect.die,
      RequestRefused: ({ reason }) =>
        Effect.fail(
          new ServiceRefused({ reason, service: "GitLab", status: 400 })
        ),
      UnknownService: Effect.die,
    })
  );
  yield* note({ status: answer.status });
  if (answer.redirect === undefined) {
    // From another path, perhaps: connect did not say where the answer is from.
    return yield* new ServiceUnavailable({
      reason:
        "connect is older than this worker and may have followed a redirect, so its answer is not passed on. The request may have been carried out. Update connect.",
      service: service.id,
    });
  }
  const said = {
    body: isJson(answer.body) ? blanked(answer.body) : null,
    // Only the typed list readers consume the extra paging headers.
    headers: pipe(
      answer.headers ?? {},
      Record.filter((_, name) => !pagingHeaders.includes(name)),
      Record.map(blankedText)
    ),
    status: answer.status,
  };
  const { body: text } = answer;
  const damaged =
    Predicate.isString(text) &&
    (isDamaged(text, answer.content_type) ||
      ZIPS.some((begin) => text.startsWith(begin)));
  return {
    account: answer.account,
    damaged,
    host: answer.redirect_host ?? undefined,
    redirect: answer.redirect,
    said,
  };
});

/** One request that is answered at the path it names, or not at all: a write, or a read before one. */
const send = Effect.fnUntraced(function* send(where: Where, sending: Sending) {
  const { redirect, said } = yield* sendOnce(where, sending);
  const { status } = said;
  if (redirect !== null) {
    return yield* new ServiceRefused({
      reason:
        "GitLab has this under another address now, so nothing was sent on. Look up what the project or group is called, and ask again with that.",
      service: "GitLab",
      status,
    });
  }
  // To another host, or a 3xx that leads nowhere: no answer to a write, nor to a read before one.
  return status >= 300 && status < 400 && status !== ALREADY_SO
    ? yield* new ServiceRefused({
        reason: statusMeant(status, sending.method),
        service: "GitLab",
        status,
      })
    : said;
});

const isRead = Schema.is(apiGet.input);

/** Fails for a read that would reach or carry a credential, or whose answer can hold one (held-reads.ts). */
const holdsNoCredential = (sent: Parameters<typeof credentialRefusal>[0]) => {
  const refused = credentialRefusal(sent) ?? heldRead(sent.path);
  return refused === undefined
    ? Effect.void
    : Effect.fail(new NotOffered(refused));
};

/** Where a file is read that this function does not give, and what no function reads. */
const FILE_ROUTE =
  "use gitlab::file::download for a package's file, an upload, an LFS file, an avatar or a job's report, gitlab::export::download for an export, gitlab::job::artifacts for what a job left behind, gitlab::repo::archive for a repository and gitlab::job::log for a job's log. Anything else, such as a package registry's index or the files of a relations export, a person opens in GitLab.";

export const apiGetLive = implement(apiGet, ({ account, path, query }) =>
  Effect.gen(function* read() {
    yield* note({ method: "GET" });
    let asked: Parameters<typeof credentialRefusal>[0] = { path, query };
    let as = account;
    for (let sent = 0; sent <= MOST_REDIRECTS; sent += 1) {
      yield* holdsNoCredential(asked);
      const answer = yield* sendOnce(asRaw(asked.path), {
        account: as,
        method: "GET",
        query: asked.query,
      });
      const { status } = answer.said;
      if (answer.redirect === null && status >= 300 && status < 400) {
        // An answer comes from the GitLab that was asked.
        return yield* new ServiceRefused({
          ...given({ redirected_to: answer.host }),
          reason: `GitLab sent this on to another address, which was not followed. For a file ${FILE_ROUTE}`,
          service: "GitLab",
          status,
        });
      }
      if (answer.redirect === null) {
        return answer.damaged
          ? yield* new NotOffered({
              capability: "Reading a file that is no text here",
              reason: "its bytes would arrive damaged.",
              route: FILE_ROUTE,
            })
          : answer.said;
      }
      const next = redirectedRead(answer.redirect);
      if (next === undefined || !isRead(next)) {
        break;
      }
      asked = next;
      // The account that was redirected, also when the default changes meanwhile.
      as = answer.account;
      yield* note({ redirects: sent + 1 });
    }
    return yield* new NotOffered({
      capability: "Following this redirect",
      reason:
        "GitLab answered with a redirect to an address that is not offered here, or with too many of them.",
      route: "open it in GitLab.",
    });
  })
);

/** A field of an answer, dotted for one inside another. */
const fieldAt = (body: Json, dotted: string) => {
  let value: Json | undefined = body;
  for (const key of dotted.split(".")) {
    value = isFields(value) ? value[key] : undefined;
  }
  return Predicate.isString(value) ? value : undefined;
};

/** What GitLab calls a thing now; undefined when it does not say. */
const nameIn = (body: Json, { by }: Named) => {
  const names = by.map((field) => fieldAt(body, field));
  return names.some((name) => name === undefined) ? undefined : names.join(" ");
};

const OK = 200;
const THING = "thing its path names";

/** Only labels of the project or group itself, as a write finds them, and none of a group's above. */
const OWN_LABELS = { include_ancestor_groups: "false" };

/** What GitLab has at a path of the table, or nothing is changed. */
const readAt = Effect.fnUntraced(function* readAt(
  template: string,
  found: Matched,
  { account, body }: ApiWrite
) {
  const answer = yield* send(asRaw(pathOf(template, found, body)), {
    account,
    method: "GET",
    query: template.endsWith("/{label}") ? OWN_LABELS : undefined,
  });
  return answer.status === OK
    ? answer.body
    : yield* new NotWhatWasApproved({ reason: "not_found", what: THING });
});

/**
 * What the write names, read once each: every number in the call still names what the person read,
 * and every name in the path is what GitLab has under it. Hands on what each path answered.
 */
const isNamedNow = Effect.fnUntraced(function* isNamedNow(
  found: Matched,
  write: ApiWrite
) {
  const { before, named } = found.entry;
  const spelled = spelledIn(found);
  const paths = [...spelled, ...named].map(({ path }) => path);
  const there = new Map<string, Json>();
  for (const path of new Set(
    before === undefined ? paths : [...paths, before]
  )) {
    there.set(path, yield* readAt(path, found, write));
  }
  for (const { by, name, path } of spelled) {
    const body = there.get(path) ?? null;
    const has = by.map((field) => fieldAt(body, field));
    yield* heldTo(THING, has.find((one) => one !== undefined) === name);
    // GitLab's label routes of a project reach its group's labels, which every project there shares.
    yield* heldTo(
      THING,
      !isFields(body) || body.is_project_label !== false,
      "not_its_own"
    );
  }
  yield* heldTo(
    THING,
    named.every(
      (one) =>
        nameIn(there.get(one.path) ?? null, one) === write.now?.[one.thing]
    )
  );
  return there;
});

const LabelRead = Schema.Struct({ id: Schema.Int });

/**
 * Where the write goes. A label goes by the number of the one that was read: by its name GitLab would
 * look again, and among more labels than the person was told of (a group's write finds the labels of
 * its projects too).
 */
const whereTo = (
  found: Matched,
  write: ApiWrite,
  there: ReadonlyMap<string, Json>
) => {
  const label = spelledIn(found).find(({ path }) => path.endsWith("/{label}"));
  return label === undefined
    ? Effect.succeed(write.path)
    : Schema.decodeUnknownEffect(LabelRead)(there.get(label.path)).pipe(
        Effect.map(({ id }) =>
          pathOf(
            found.entry.path,
            { ...found, params: { ...found.params, label: String(id) } },
            write.body
          )
        ),
        Effect.mapError(
          () => new NotWhatWasApproved({ reason: "not_found", what: THING })
        )
      );
};

export const apiLive = implement(api, (write) =>
  Effect.gen(function* change() {
    yield* requirePersonApproval(api);
    const { account, body, method } = write;
    const found = matched(write);
    if (found === undefined) {
      // The contract lets no other through.
      return yield* Effect.die(new Error("a write outside the table"));
    }
    const { entry, params } = found;
    // The entry, by its template: no name a person gave anything.
    yield* note({
      entry: entry.path,
      group: params.group,
      method,
      project: params.project,
    });
    const there = yield* isNamedNow(found, write);
    const path = yield* whereTo(found, write, there);
    const at = { params, path: entry.path };
    const answer = yield* send(asRaw(path), { account, body, method }).pipe(
      tellingIfOpen(account, at)
    );
    const { status } = answer;
    // An error of GitLab's own leaves open whether it was done.
    if (status !== ALREADY_SO && !isRefusal(status)) {
      yield* wrote(account, at);
    }
    return entry.before === undefined
      ? answer
      : { ...answer, before: there.get(entry.before) };
  })
);
