// An Effect HttpApi or HttpRouter app served through iii's http worker instead of a port of its
// own: one iii function and one `http::on-request` route per endpoint, each request one invocation.
import {
  Cause,
  Effect,
  ErrorReporter,
  Exit,
  Layer,
  Option,
  Ref,
  Schema,
} from "effect";
import { constVoid } from "effect/Function";
import {
  HttpEffect,
  HttpRouter,
  HttpServer,
  HttpServerRequest,
  HttpServerRespondable,
  HttpServerResponse,
  HttpTraceContext,
} from "effect/http";
import { HttpApi, HttpApiBuilder, OpenApi } from "effect/http-api";
import type { HttpApiGroup } from "effect/http-api";
import {
  defineFunction,
  EvlogLogger,
  implement,
  observe,
  serve,
} from "iii-effect";

import type { HttpRequest } from "./http-payload.ts";
import {
  documentedRequest,
  HttpReply,
  reply,
  toWebRequest,
} from "./http-payload.ts";

export { HttpReply, HttpRequest } from "./http-payload.ts";

/** One route of an app: the method and path the http worker matches, and the iii function serving it. */
export interface HttpRoute {
  readonly method: string;
  /** A path with `:name` segments only: the http worker has no wildcards or optional segments. */
  readonly path: string;
  /** The function id, in iii's `thing::verb` form. */
  readonly id: string;
  readonly description: string;
  /** The payload schema; its JSON Schema is the function's `request_format`. Decoding is the app's. */
  readonly input: typeof HttpRequest;
}

// Failures Effect answers by itself (a bad body's 400, a Respondable error, a response raised as
// a defect, anything marked ignored) are answers. The rest is what Effect reports as a server error.
const isAnswered = (reason: Cause.Reason<unknown>): boolean => {
  if (Cause.isInterruptReason(reason)) {
    return true;
  }
  if (Cause.isDieReason(reason)) {
    return (
      HttpServerResponse.isHttpServerResponse(reason.defect) ||
      ErrorReporter.isIgnored(reason.defect)
    );
  }
  const { error } = reason;
  return (
    HttpServerRespondable.isRespondable(error) ||
    Schema.isSchemaError(error) ||
    Cause.isNoSuchElementError(error) ||
    ErrorReporter.isIgnored(error)
  );
};

const firstLine = (cause: Cause.Cause<unknown>) =>
  Cause.pretty(cause).split("\n", 1)[0] ?? "";

const currentTraceparent = Effect.currentSpan.pipe(
  Effect.map((span) => HttpTraceContext.toHeaders(span).traceparent),
  Effect.option,
  Effect.map(Option.getOrUndefined)
);

/** One request through the app, inside the current invocation. */
const respond = <E, R>(
  app: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
  input: typeof HttpRequest.Type
) =>
  Effect.gen(function* respondToRequest() {
    const log = yield* EvlogLogger;
    log.set({ http: { method: input.method, route: input.path } });
    const answer = yield* Ref.make(Option.none<typeof HttpReply.Type>());
    const serverError = yield* Ref.make(Option.none<Cause.Cause<unknown>>());
    const request = HttpServerRequest.fromWeb(
      toWebRequest(input, yield* currentTraceparent)
    );
    const watched = Effect.tapCause(app, (cause) => {
      const unanswered = cause.reasons.filter((reason) => !isAnswered(reason));
      return unanswered.length === 0
        ? Effect.void
        : Ref.set(serverError, Option.some(Cause.fromReasons(unanswered)));
    });
    const exit = yield* HttpEffect.toHandled(watched, (_request, response) =>
      Effect.gen(function* send() {
        log.set({ http: { status: response.status } });
        // A server error fails the invocation instead: answering too would race the two.
        if (Option.isNone(yield* Ref.get(serverError))) {
          const sent = yield* reply(response, input.response);
          yield* Ref.set(answer, Option.some(sent));
        }
      })
    ).pipe(
      Effect.provideService(HttpServerRequest.HttpServerRequest, request),
      Effect.exit
    );
    const failed = yield* Ref.get(serverError);
    if (Option.isSome(failed)) {
      return yield* Effect.die(Cause.squash(failed.value));
    }
    // toHandled fails with the original cause after it answered a failure (a bad body, a typed
    // error): the answer stands, and the cause goes on the wide event.
    if (Exit.isFailure(exit)) {
      log.set({ http: { cause: firstLine(exit.cause) } });
    }
    const sent = yield* Ref.get(answer);
    if (Option.isSome(sent)) {
      return sent.value;
    }
    return yield* Effect.die(
      Exit.isFailure(exit)
        ? Cause.squash(exit.cause)
        : new Error("the app sent no response")
    );
  });

// The http worker takes a segment that starts with `:` as a parameter and any other literally,
// so a `:` further into a segment would never match a request.
const isRoutable = (route: HttpRoute) =>
  route.method !== "*" &&
  route.path.startsWith("/") &&
  !/[*?]/u.test(route.path) &&
  route.path.split("/").every((segment) => segment.indexOf(":") <= 0);

/**
 * The observer id of a route: stable, so a worker that restarts under the same name within the
 * engine's grace takes its routes back as the same observers.
 */
export const routeObserverId = (route: HttpRoute) => `${route.id}#route`;

const serveRoutes = <E, R>(
  app: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
  routes: readonly HttpRoute[]
) =>
  Effect.gen(function* serveAppRoutes() {
    const unroutable = routes
      .filter((route) => !isRoutable(route))
      .map((route) => `${route.method} ${route.path}`);
    if (unroutable.length > 0) {
      return yield* Effect.die(
        new Error(
          `the http worker routes one method and :name segments only: ${unroutable.join(", ")}`
        )
      );
    }
    const implementations = routes.map((route) =>
      implement(
        defineFunction({
          description: route.description,
          id: route.id,
          input: route.input,
          output: HttpReply,
          takesMore:
            "iii's http worker calls it with a whole request, and a new one may send more.",
        }),
        (input) => respond(app, input)
      )
    );
    yield* Layer.build(serve(...implementations));
    // Routes only after their functions exist, so the first request finds its target.
    for (const route of routes) {
      yield* observe(
        {
          args: { method: route.method, path: route.path },
          function_id: "http::on-request",
        },
        route.id,
        { id: routeObserverId(route) }
      );
    }
  });

/**
 * Serve an HttpRouter app (routes added with `HttpRouter.add`, middleware) through the engine's
 * http worker. A router cannot be listed, so `routes` names each one and the function serving
 * it; give each `input: HttpRequest`. Behaves as `serveHttpApi` does in everything else.
 */
export const serveHttpRouter = <A, E, R>(
  app: Layer.Layer<A, E, R>,
  routes: readonly HttpRoute[]
) =>
  Layer.effectDiscard(
    Effect.gen(function* serveRouter() {
      const handler = yield* HttpRouter.toHttpEffect(
        app.pipe(Layer.provide(HttpServer.layerServices))
      );
      yield* serveRoutes(handler, routes);
    })
  );

export interface ServeHttpApiOptions {
  /** The `thing` of every function id: `<prefix>::<group>-<endpoint>`, kebab-cased. */
  readonly prefix: string;
}

const kebab = (name: string) =>
  name
    .replaceAll(/(?<lower>[a-z0-9])(?<upper>[A-Z])/gu, "$<lower>-$<upper>")
    .replaceAll(/[^A-Za-z0-9]+/gu, "-")
    .replaceAll(/^-|-$/gu, "")
    .toLowerCase();

const METHOD_NAMES: ReadonlySet<string> =
  new Set<OpenApi.OpenAPISpecMethodName>([
    "delete",
    "get",
    "head",
    "options",
    "patch",
    "post",
    "put",
    "trace",
  ]);
const isMethodName = (
  method: string
): method is OpenApi.OpenAPISpecMethodName => METHOD_NAMES.has(method);

/** The routes `serveHttpApi` serves for `api`: method, path, function id, description and input. */
export const httpApiRoutes = <
  Id extends string,
  Groups extends HttpApiGroup.Constraint,
>(
  api: HttpApi.HttpApi<Id, Groups>,
  options: ServeHttpApiOptions
): readonly HttpRoute[] => {
  const spec = OpenApi.fromApi(api);
  const routes: HttpRoute[] = [];
  HttpApi.reflect(api, {
    onEndpoint: ({ endpoint, group }) => {
      const item =
        spec.paths[endpoint.path.replaceAll(/:(?<name>[^/?]+)/gu, "{$<name>}")];
      const method = endpoint.method.toLowerCase();
      const operation =
        item === undefined || !isMethodName(method) ? undefined : item[method];
      const about = operation?.summary ?? operation?.description;
      routes.push({
        description: `${endpoint.method} ${endpoint.path}${about === undefined ? "" : `: ${about}`}`,
        id: `${options.prefix}::${kebab(group.identifier)}-${kebab(endpoint.identifier)}`,
        input: documentedRequest(operation, spec.components.schemas),
        method: endpoint.method,
        path: endpoint.path,
      });
    },
    onGroup: constVoid,
  });
  return routes;
};

/**
 * Serve `api` through the engine's http worker instead of a port of its own. Each endpoint is one
 * function, `<prefix>::<group>-<endpoint>`, routed by one `http::on-request` observer with its
 * method and path; each request runs the app inside that function's invocation, so it is one wide
 * event (with `http.method`, `http.route`, `http.status`) and one trace. Provide the group
 * implementations (`HttpApiBuilder.group`) and `IIIWorker` to the layer.
 *
 * - An answer the app gives, 4xx and 5xx included, is a successful invocation: failing it would make
 *   the http worker replace the app's response with its own. A defect or an unhandled failure fails
 *   the invocation, and the http worker answers 500 with the failure's message: the worker takes
 *   its host paths out, but the rest of a defect's message reaches the HTTP client as written, so
 *   a message that carries internals hands them to whoever sent the request.
 * - UTF-8 text and JSON answers go back buffered; binary, other charsets, empty-without-content-type
 *   and streamed ones (SSE) through the response stream, for as long as the stream runs. A stream
 *   that fails after it started ends the response early, and the client cannot tell it from a
 *   complete one; a client that leaves mid-stream interrupts the handler and fails the invocation.
 * - The http worker refuses bodies over 16 MiB, has no websockets, passes only the last value of a
 *   repeated query key or request header, answers HEAD with 405, and matches whole `:name`
 *   segments only: a wildcard, an optional segment or a `:` inside a segment stops the layer.
 * - The app sees the request at the fixed origin `http://localhost` (`originalUrl`); build links
 *   from the `Host` and `X-Forwarded-*` headers, which the client chose, or from configuration.
 * - Each route is observed under a stable id (`routeObserverId`), so a worker that restarts under
 *   the same name takes its routes back as the same observers; requests in between get 404. A
 *   second worker on the same method and path fails its layer: `HTTP_ROUTE_CONFLICT`, or
 *   `OBSERVER_ID_CONFLICT` when it also has the same prefix. Routes cannot be load-balanced.
 * - Inside handlers, write to the wide event with `Effect.log*` or evlog's `set`: the groups are
 *   built once, outside any invocation, so they cannot require `EvlogLogger`.
 */
export const serveHttpApi = <
  Id extends string,
  Groups extends HttpApiGroup.Constraint,
>(
  api: HttpApi.HttpApi<Id, Groups>,
  options: ServeHttpApiOptions
) =>
  Layer.effectDiscard(
    Effect.gen(function* serveApi() {
      const routes = httpApiRoutes(api, options);
      if (new Set(routes.map((route) => route.id)).size < routes.length) {
        return yield* Effect.die(
          new Error(`two endpoints of ${api.identifier} map to one function id`)
        );
      }
      const app = yield* HttpRouter.toHttpEffect(
        HttpApiBuilder.layer(api).pipe(Layer.provide(HttpServer.layerServices))
      );
      yield* serveRoutes(app, routes);
    })
  );
