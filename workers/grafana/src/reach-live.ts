// The handlers of reach.ts: any endpoint, a drawn dashboard, and the planned routes.
import type { RedirectedTo } from "connect/service";
import { Effect, Schema } from "effect";
import { constFalse } from "effect/Function";
import { EvlogLogger, implement } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";
import { refusing, requirePersonApproval } from "person-approval";

import { datasourceIn, decoded } from "./api-reads.ts";
import { isListed, plain } from "./api-table.ts";
import { matched, namedIn } from "./api-writes.ts";
import { exactly, heldTo, isDatasource, notFound } from "./held.ts";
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
import { contactPointWithout, isList, isRow, withoutKeys } from "./secrets.ts";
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
 * What a GET of the caller's own path answers, without its secrets. A redirect within Grafana is
 * followed only where `mayGo` lets it, and its answer is blanked as that of the path it leads to.
 */
const answerOf = Effect.fnUntraced(function* answerOf(
  {
    account,
    path,
    query,
  }: Pick<typeof apiGet.input.Type, "account" | "path" | "query">,
  mayGo: (to: RedirectedTo) => boolean
) {
  let reached = path;
  const answer = yield* grafana
    .sendHeld({ account, method: "GET", ...asRaw(path), query }, (to) => {
      if (!mayGo(to)) {
        return;
      }
      reached = to.path;
      return asRaw(to.path);
    })
    .pipe(grafana.as(Schema.Json));
  return { body: withoutKeys(decoded(reached), answer) };
});

export const apiGetLive = implement(apiGet, (input) =>
  answerOf(input, mayRead)
);

export const apiGetThroughLive = implement(apiGetThrough, (input) =>
  Effect.gen(function* apiGetThroughHandler() {
    yield* requirePersonApproval(apiGetThrough);
    const { account, datasourceName, path } = input;
    const through = datasourceIn(path);
    if (through !== undefined && datasourceName !== undefined) {
      yield* isDatasource(account, through, datasourceName);
    }
    // The person approved this address: nobody can say that where a redirect within Grafana leads is it.
    return yield* answerOf(input, constFalse);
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
    const read = (template: string) =>
      exactly({
        account,
        method: "GET",
        ...asRaw(filledIn(template, ids)),
      }).pipe(grafana.as(Schema.Json));
    yield* Effect.forEach(
      names,
      ({ by, id, in: key, path, replacedBy, thing }) =>
        read(path).pipe(
          Effect.flatMap((answer) => {
            const there = thingIn(
              key === undefined ? answer : (fieldAt(answer, key) ?? null),
              ids[id] ?? ""
            );
            const name = fieldAt(there, by);
            if (replacedBy !== undefined && name !== undefined) {
              return heldTo(
                "thing its path names",
                isListed(now[thing] ?? "", name)
              );
            }
            return name === undefined || name === null
              ? notFound("thing its path names")
              : heldTo("thing its path names", plain(name) === now[thing]);
          })
        ),
      { discard: true }
    );
    const before =
      entry.before === undefined
        ? undefined
        : thingIn(yield* read(entry.before), ids.uid ?? "");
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
      method: entry.method,
      ...asRaw(input.path),
    });
    // The write takes what is there whole; what is handed back leaves its secrets out.
    return before === undefined
      ? { body }
      : {
          before: contactPointWithout(withoutKeys(entry.before ?? "", before)),
          body,
        };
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
    return {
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
