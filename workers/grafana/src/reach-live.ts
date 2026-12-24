// The handlers of reach.ts: any endpoint, a drawn dashboard, and the planned routes.
import type { RedirectedTo } from "connect/service";
import { Effect, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";

import {
  apiGet,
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

/** A redirect within Grafana is followed only where the contract would let the caller go. */
const held = ({ path, query }: RedirectedTo) =>
  mayRead(path, query) ? asRaw(path) : undefined;

export const apiGetLive = implement(apiGet, ({ account, path, query }) =>
  Effect.gen(function* apiGetHandler() {
    const log = yield* EvlogLogger;
    log.set({ grafana: { path } });
    const body = yield* grafana.sendHeld(
      { account, method: "GET", ...asRaw(path), query },
      held
    );
    return { body };
  })
);

export const apiSendLive = implement(
  apiSend,
  ({ account, body, method, path, query }) =>
    Effect.gen(function* apiSendHandler() {
      const log = yield* EvlogLogger;
      log.set({ grafana: { method, path } });
      const answer = yield* grafana.sendHeld(
        { account, body, method, ...asRaw(path), query },
        held
      );
      return { body: answer };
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

const refuse = <I, O, E>(contract: FunctionSpec<I, O, E | NeedsAnotherRoute>) =>
  implement(contract, () =>
    Effect.gen(function* refuseHandler() {
      const log = yield* EvlogLogger;
      log.set({ grafana: { planned: contract.id } });
      return yield* new NeedsAnotherRoute(
        PLANNED.get(contract.id) ?? {
          capability: contract.id,
          route: "none named",
        }
      );
    })
  );

/**
 * Every function that waits for another route, served beside the others. Listed one by one: a
 * map would lose each one's own types, which serve needs.
 */
export const routesLive = [
  refuse(listStacks),
  refuse(whoIsOnCall),
  refuse(askAssistant),
  refuse(listServerUsers),
  refuse(listChecks),
  refuse(listLoadTests),
  refuse(installPlugin),
] as const;
