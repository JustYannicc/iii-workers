// The handlers of reach.ts: any endpoint, a drawn dashboard, and the planned routes.
import { given } from "connect/service";
import type { RedirectedTo } from "connect/service";
import { Effect, Schema } from "effect";
import { constFalse } from "effect/Function";
import { EvlogLogger, implement } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";
import { refusing, requirePersonApproval } from "person-approval";

import { datasourceIn } from "./api-reads.ts";
import { plain } from "./api-table.ts";
import type { Entry, Named } from "./api-table.ts";
import { matched, namedIn } from "./api-writes.ts";
import { asRead } from "./blanking.ts";
import { handedOver } from "./handed-over.ts";
import { exactly, fromAFile, heldTo, isDatasource, notFound } from "./held.ts";
import { knownAt } from "./known-answers.ts";
import type { Kept } from "./known-answers.ts";
import { isListed } from "./lists.ts";
import { KNOWN } from "./query-fields.ts";
import {
  apiGet,
  apiGetThrough,
  apiSend,
  BROWSER,
  mayRead,
  NeedsAnotherRoute,
  PLANNED,
  renderDashboard,
  installPlugin,
  listChecks,
  listLoadTests,
  listServerUsers,
  listStacks,
  whoIsOnCall,
  askAssistant,
} from "./reach.ts";
import { contactPointWithout, isList, isRow } from "./secrets.ts";
import { grafana } from "./service.ts";

const API = "/api/";
const APIS = "/apis/";

// What `{+raw}` takes only encoded: what a URL encodes in a path itself (letters beyond ASCII, `"`,
// `<`, `{`, …), and `[`, `]`, `|`, `^`, which a URL leaves bare and Grafana decodes to the same
// path. A `%` stays as given, since it starts the caller's own encoding; a `\` stays too, and
// connect refuses it, as it refuses a bare `%`.
const NOT_PATH = /[^A-Za-z0-9\-._~!$&'()*+,;=:@/%\\]/gu;

/**
 * A path the caller gave whole as `{+raw}` after the API's prefix: connect puts it in byte for
 * byte and records it as `<raw path>`. The contract lets through only these two prefixes. A
 * trailing slash stays in the template, since `{+raw}` takes no empty segment; the prefix alone,
 * such as /apis/, is a plain path with nothing to fill.
 */
const asRaw = (path: string) => {
  const prefix = path.startsWith(APIS) ? APIS : API;
  const rest = path
    .slice(prefix.length)
    .toWellFormed()
    .replaceAll(NOT_PATH, (character) => encodeURIComponent(character));
  if (rest === "") {
    return { path: prefix };
  }
  return rest.endsWith("/")
    ? { params: { raw: rest.slice(0, -1) }, path: `${prefix}{+raw}/` }
    : { params: { raw: rest }, path: `${prefix}{+raw}` };
};

/**
 * What a GET of the caller's own path answers, without its secrets. A redirect is followed only
 * within Grafana and only where `mayGo` lets it.
 */
const answerOf = Effect.fnUntraced(function* answerOf(
  {
    account,
    path,
    query,
  }: Pick<typeof apiGet.input.Type, "account" | "path" | "query">,
  mayGo: (to: RedirectedTo) => boolean,
  known: {
    readonly isData?: boolean;
    readonly keeps: Kept;
    readonly kind?: string;
  }
) {
  const answer = yield* grafana
    .sendHeld(
      { account, method: "GET", redirects: "none", ...asRaw(path), query },
      (to) => (mayGo(to) ? asRaw(to.path) : undefined)
    )
    .pipe(grafana.as(known.keeps));
  // What a data source of a known kind holds comes as it is, as a query's rows do.
  return known.isData === true
    ? { body: answer }
    : yield* handedOver(apiGet, { body: answer }, known.kind);
});

export const apiGetLive = implement(apiGet, (input) =>
  answerOf(input, mayRead, { keeps: Schema.Json })
);

export const apiGetThroughLive = implement(apiGetThrough, (input) =>
  Effect.gen(function* apiGetThroughHandler() {
    yield* requirePersonApproval(apiGetThrough);
    const { account, datasourceName, path } = input;
    const known = knownAt(path);
    if (known === undefined) {
      return yield* notFound("thing its path names");
    }
    const through = datasourceIn(path);
    if (through !== undefined && datasourceName !== undefined) {
      yield* isDatasource(account, through, datasourceName, known.kinds);
    }
    // The person approved this address: nobody can say that where a redirect leads is it.
    return yield* answerOf(input, constFalse, {
      isData: known.kinds !== undefined,
      keeps: known.keeps,
      kind: KNOWN,
    });
  })
);

type Json = typeof Schema.Json.Type;

/** A field of an answer, dotted for one inside another. */
const fieldAt = (value: Json | undefined, dotted: string): Json | undefined => {
  let inner = value;
  for (const key of dotted.split(".")) {
    inner = isRow(inner) ? inner[key] : undefined;
  }
  return inner;
};

/** The one thing of an id in an answer: the answer itself, or its row in a list. */
const thingIn = (answer: Json, id: string): Json | undefined =>
  isList(answer) ? answer.find((each) => fieldAt(each, "uid") === id) : answer;

/** A template of the table with its ids filled in, each as one segment of a path. */
const filledIn = (template: string, ids: Readonly<Record<string, string>>) =>
  template.replaceAll(/\{(?<name>\w+)\}/gu, (_, name: string) =>
    encodeURIComponent(ids[name] ?? "")
  );

/** The thing of an id is called what the person read, or holds the list they read. */
const isCalled = (
  { by, from, id, in: key, replacedBy, thing }: Named,
  answer: Json,
  ids: Readonly<Record<string, string>>,
  now: Readonly<Record<string, string>>
) => {
  const what = "thing its path names";
  const there = thingIn(
    key === undefined ? answer : (fieldAt(answer, key) ?? null),
    ids[id] ?? ""
  );
  const name =
    from === undefined || there === undefined
      ? fieldAt(there, by)
      : from(there);
  if (replacedBy !== undefined && name !== undefined) {
    return heldTo(what, isListed(now[thing] ?? "", name));
  }
  return name === undefined || name === null
    ? notFound(what)
    : heldTo(
        what,
        [plain(name), asRead(plain(name))].includes(now[thing] ?? "")
      );
};

const PROVISIONING = "/api/v1/provisioning/";
/** On a request there, Grafana leaves what it changes to be edited on its pages. */
const UNLOCKED = { "x-disable-provenance": "true" };
const isTextOrNone = Schema.is(Schema.UndefinedOr(Schema.String));

/**
 * The header a write of alerting carries. Without it Grafana marks what is changed as provisioned, and
 * nobody can edit it on its pages any more. So it goes along where nothing is marked, which Grafana says
 * by leaving `provenance` out; what is marked is sent without it, and stays marked. What comes from a
 * file is left alone, since the file is written over a change:
 * https://github.com/grafana/grafana/blob/v12.0.0/pkg/services/ngalert/api/api_provisioning.go
 */
const markedAs = Effect.fnUntraced(function* markedAs(
  { before: read, path }: Entry,
  before: Json | undefined
) {
  if (!path.startsWith(PROVISIONING)) {
    return;
  }
  if (read === undefined) {
    // It is new: nothing is marked.
    return UNLOCKED;
  }
  const provenance = fieldAt(before, "provenance");
  if (!isRow(before) || !isTextOrNone(provenance)) {
    return yield* notFound("thing its path names");
  }
  if (provenance === "file") {
    return yield* fromAFile("thing its path names");
  }
  return (provenance ?? "") === "" ? UNLOCKED : undefined;
});

export const apiSendLive = implement(apiSend, (input) =>
  Effect.gen(function* apiSendHandler() {
    yield* requirePersonApproval(apiSend);
    const log = yield* EvlogLogger;
    const { account, fields = {}, now = {} } = input;
    const found = matched(input);
    if (found === undefined) {
      return yield* notFound("thing its path names");
    }
    const { entry, params } = found;
    log.set({ grafana: { entry: entry.path, method: entry.method } });
    const names = namedIn(found, fields);
    const ids = {
      ...params,
      ...Object.fromEntries(
        names
          .filter(({ id }) => Object.hasOwn(fields, id))
          .map(({ id }) => [id, plain(fields[id] ?? null)])
      ),
    };
    // Each once: what is compared with what the person read is what the change is laid over.
    const answers = new Map<string, Json>();
    const named = names.map(({ path }) => path);
    const reads = entry.before === undefined ? named : [...named, entry.before];
    for (const path of new Set(reads.map((each) => filledIn(each, ids)))) {
      const answer = yield* exactly({
        account,
        method: "GET",
        ...asRaw(path),
      }).pipe(grafana.as(Schema.Json));
      answers.set(path, answer);
    }
    const answerAt = (template: string) =>
      answers.get(filledIn(template, ids)) ?? null;
    for (const one of names) {
      yield* isCalled(one, answerAt(one.path), ids, now);
    }
    const before =
      entry.before === undefined
        ? undefined
        : thingIn(answerAt(entry.before), ids.uid ?? "");
    // Newer Grafanas read a name in a path as a uid too: it has to be the one that was named.
    if (params.name !== undefined) {
      yield* heldTo(
        "thing its path names",
        fieldAt(before, "name") === params.name
      );
    }
    const body = yield* exactly({
      account,
      body: entry.body?.(fields, isRow(before) ? before : undefined),
      headers: yield* markedAs(entry, before),
      method: entry.method,
      ...asRaw(input.path),
    });
    // The write takes what is there whole; what is handed back leaves its secrets out.
    return yield* handedOver(
      apiSend,
      before === undefined
        ? { body }
        : { before: contactPointWithout(before), body }
    );
  })
);

// Without its image renderer Grafana still answers /render, with a picture saying the renderer
// is missing, so the worker asks first.
const Frontend = Schema.Struct({
  rendererAvailable: Schema.optionalKey(Schema.Boolean),
});

const RENDER_SECONDS = 25;

export const renderDashboardLive = implement(renderDashboard, (input) =>
  Effect.gen(function* renderDashboardHandler() {
    const log = yield* EvlogLogger;
    const { rendererAvailable } = yield* grafana
      .send({
        account: input.account,
        method: "GET",
        path: "/api/frontend/settings",
      })
      .pipe(grafana.as(Frontend));
    log.set({
      grafana: { dashboard: input.uid, panel: input.panel, rendererAvailable },
    });
    if (rendererAvailable !== true) {
      return yield* new NeedsAnotherRoute({
        capability:
          "a dashboard drawn as a picture, on a Grafana without its image renderer",
        route: BROWSER,
      });
    }
    // The slug after the uid is for people; Grafana finds the dashboard by uid alone.
    const image = yield* grafana.download({
      account: input.account,
      accept: "image/png",
      method: "GET",
      params: { uid: input.uid },
      path:
        input.panel === undefined
          ? "/render/d/{uid}/_"
          : "/render/d-solo/{uid}/_",
      query: {
        from: input.from,
        // -1 is how Grafana's renderer is asked for the whole page.
        height: input.whole === true ? -1 : input.height,
        panelId: input.panel,
        theme: input.theme,
        // Under connect's own 30 seconds, so a slow drawing ends as Grafana's refusal, not a
        // timeout with nothing said.
        timeout: RENDER_SECONDS,
        to: input.to,
        width: input.width,
      },
    });
    log.set({ grafana: { file_changed: image.blanked === true } });
    return {
      ...given({ blanked: image.blanked }),
      base64: image.base64,
      content_type: image.content_type ?? "image/png",
    };
  })
);

/** Why each waits, by its id. */
const waits = (id: string) =>
  new NeedsAnotherRoute(
    PLANNED.get(id) ?? { capability: id, route: "none named" }
  );

/** A read that waits for another route: `refuses` is for what would act. */
const refuse = <I, O, E>(contract: FunctionSpec<I, O, E | NeedsAnotherRoute>) =>
  implement(contract, () =>
    Effect.gen(function* refuseHandler() {
      const log = yield* EvlogLogger;
      log.set({ grafana: { planned: contract.id } });
      return yield* waits(contract.id);
    })
  );

/**
 * Every function that waits for another route, served beside the others. Listed one by one: a
 * map would lose each one's own types, which serve needs.
 */
export const routesLive = [
  refuse(listStacks),
  refuse(whoIsOnCall),
  refuse(listServerUsers),
  refuse(listChecks),
  refuse(listLoadTests),
  implement(
    askAssistant,
    refusing(askAssistant, () => waits(askAssistant.id))
  ),
  implement(
    installPlugin,
    refusing(installPlugin, () => waits(installPlugin.id))
  ),
] as const;
