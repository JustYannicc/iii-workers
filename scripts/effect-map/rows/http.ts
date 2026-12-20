import type { Area } from "../types.ts";

// The http worker on the engine the workers run on listens on loopback only, and nothing inside
// that engine reaches it: `web::fetch` refuses loopback there, and `http::on-request` is private.
const SCRATCH =
  "HTTP requests ran on a scratch engine (iii 0.27.1, http 0.23.6) with Effect 4.2.1: the engine the workers run on has the same versions, and its http worker answers on loopback only, which nothing inside that engine reaches (`web::fetch` refuses loopback there, `http::on-request` is private to the http worker).";

export const area: Area = {
  title: "HTTP",
  rows: [
    {
      id: "httpapi-with-httpapibuilder-group",
      capability: "`HttpApi` with `HttpApiBuilder.group`",
      onIii:
        "Each endpoint is an iii function routed by an `http::on-request` observer, so every request is an invocation with a wide event and a trace.",
      backedBy:
        "`http::on-request`, `engine::channels::create` (by the http worker)",
      adapter: "`iii-effect-adapters/http-api` `serveHttpApi(api, { prefix })`",
      status: "adapter",
      evidence: {
        engine: [
          "packages/iii-effect-adapters/live/http-api.ts",
          "packages/iii-effect-adapters/live/map-http-engine.ts",
        ],
        test: ["packages/iii-effect-adapters/tests/http-api.test.ts"],
        note: `${SCRATCH} The part of \`live/map-http-engine.ts\` that needs no HTTP (the endpoint's function and \`request_schema\`) ran on the engine the workers run on too.`,
      },
    },
    {
      id: "an-httprouter-app",
      capability: "An `HttpRouter` app",
      onIii:
        "The same, with each route named by hand, because a router cannot be listed.",
      backedBy: "`http::on-request`",
      adapter:
        "`iii-effect-adapters/http-api` `serveHttpRouter(appLayer, routes)`",
      status: "adapter",
      evidence: {
        engine: [
          "packages/iii-effect-adapters/live/http-api.ts",
          "packages/iii-effect-adapters/live/map-http-engine.ts",
        ],
        test: [
          "packages/iii-effect-adapters/tests/http-api.test.ts",
          "packages/iii-effect-adapters/tests/map-http-server.test.ts",
        ],
        note: SCRATCH,
      },
    },
    {
      id: "openapi-fromapi",
      capability: "`OpenApi.fromApi`",
      onIii:
        "Each endpoint's params, query, headers and JSON body are documented in its `request_format`, which `engine::functions::info` returns as `request_schema`. Decoding stays the API's own.",
      backedBy: "the engine's function registry",
      adapter: "`iii-effect-adapters/http-api`",
      status: "adapter",
      evidence: {
        engine: ["packages/iii-effect-adapters/live/map-http-engine.ts"],
        test: ["packages/iii-effect-adapters/tests/http-api.test.ts"],
        note: "Ran on the engine the workers run on: the endpoint's documentation is the one entry of `allOf` in `request_schema`, beside the payload's own fields.",
      },
    },
    {
      id: "httpserverresponse-stream-server-sent-events",
      capability: "`HttpServerResponse.stream`, server-sent events",
      onIii:
        "Chunks go out through the http worker's response stream as they are made.",
      backedBy: "`http::on-request` response stream",
      adapter: "`iii-effect-adapters/http-api`",
      status: "adapter",
      evidence: {
        engine: ["packages/iii-effect-adapters/live/http-api.ts"],
        test: ["packages/iii-effect-adapters/tests/http-api.test.ts"],
        note: SCRATCH,
      },
    },
    {
      id: "binary-bodies-multipart-httpserverresponse-setcookie",
      capability: "Binary bodies, `Multipart`, `HttpServerResponse.setCookie`",
      onIii:
        "Request bodies arrive as the exact bytes, binary answers go through the stream, and repeated `Set-Cookie` survives on buffered answers. A streamed multipart payload (`asMultipartStream`) needs nothing more; a buffered one (`asMultipart`) writes its files to disk and needs a `FileSystem` in the layer (`NodeServices.layer`), without which each such request fails its invocation with `Service not found: effect/FileSystem`.",
      backedBy: "`http::on-request` request and response streams",
      adapter: "`iii-effect-adapters/http-api`",
      status: "adapter",
      evidence: {
        engine: [
          "packages/iii-effect-adapters/live/http-api.ts",
          "packages/iii-effect-adapters/live/map-http-engine.ts",
        ],
        test: [
          "packages/iii-effect-adapters/tests/http-api.test.ts",
          "packages/iii-effect-adapters/tests/map-http-server.test.ts",
        ],
        source: [
          "effect/src/http/Multipart.ts",
          "effect/src/http/HttpServer.ts",
        ],
        note: `${SCRATCH} \`HttpServer.layerServices\`, which the adapter builds the app with, has a no-op \`FileSystem\`; the handler reads the invocation's own services, so the worker's layer must provide one.`,
      },
    },
    {
      id: "httpmiddleware-httpapimiddleware",
      capability: "`HttpMiddleware`, `HttpApiMiddleware`",
      onIii:
        "Middleware runs inside the invocation as usual: a security middleware's refusal is the app's answer (401, a successful invocation), the service it provides reaches the handler, and router middleware, a route's own or a global one, shapes the answer.",
      backedBy: "`http::on-request`",
      adapter: "none beyond the `HttpApi` adapter",
      status: "works",
      evidence: {
        engine: ["packages/iii-effect-adapters/live/map-http-engine.ts"],
        test: ["packages/iii-effect-adapters/tests/map-http-server.test.ts"],
        note: `${SCRATCH} The engine run covers the security middleware; router middleware is in the test only.`,
      },
    },
    {
      id: "httprouter-towebhandler-httpeffect-towebhandler",
      capability: "`HttpRouter.toWebHandler`, `HttpEffect.toWebHandler`",
      onIii: "A web `Request` to `Response` function with no port, for tests.",
      backedBy: "nothing: in-process",
      adapter: "none",
      status: "works",
      evidence: {
        test: [
          "packages/iii-effect-adapters/tests/map-http-in-process.test.ts",
        ],
      },
    },
    {
      id: "httpserver-with-nodehttpserver-layer",
      capability: "`HttpServer` with `NodeHttpServer.layer`",
      onIii:
        "A port of the worker's own, which the engine does not see: its requests are not invocations and leave no wide event. `NodeHttpServer` is in `@effect/platform-node`, a dev dependency of `iii-effect-adapters` only; a worker that serves a port adds it.",
      backedBy: "nothing",
      adapter: "none",
      status: "works",
      evidence: {
        test: [
          "packages/iii-effect-adapters/tests/map-http-in-process.test.ts",
        ],
        unverified:
          "Not run in a worker on an engine: the port is the worker's machine's, which the engine has no part in.",
      },
    },
    {
      id: "httpclient-with-fetchhttpclient-layer-and-clients",
      capability:
        "`HttpClient` with `FetchHttpClient.layer`, and clients on it (`HttpApiClient`, `GraphQLClient` over `GraphQLProtocol.layerHttp`)",
      onIii:
        "Outbound HTTP from the worker's host. A request carries no trace header (`traceparent`, `b3`, `baggage`): `iii-effect`'s `layer()` turns Effect's trace propagation off, so no outside service learns which requests one call chain made. `FetchHttpClient` is in `effect` and needs no platform package.",
      backedBy: "nothing",
      adapter: "none",
      status: "works",
      evidence: {
        engine: ["packages/iii-effect-adapters/live/map-http-outbound.ts"],
        test: ["packages/iii-effect-adapters/tests/map-http-client.test.ts"],
        source: [
          "effect/src/http-api/HttpApiClient.ts",
          "effect/src/graphql/GraphQLProtocol.ts",
          "workers/gateway/src/index.ts",
        ],
        unverified:
          "`GraphQLClient` not run: `GraphQLProtocol.layerHttp` sends queries and mutations with the `HttpClient` in context.",
        note: "The engine run (on the engine the workers run on, OpenTelemetry on) sent `HttpClient` from an invocation to a public echo service; `HttpApiClient` ran in the test only. `layer()` also keeps the iii SDK's global `fetch` patch off in every worker, which would record each request's full URL in its traces and add the caller's `traceparent` and `baggage` to it.",
      },
    },
    {
      id: "httpclient-over-web-fetch",
      capability: "`HttpClient` over `web::fetch`",
      onIii:
        "Requests would leave from the engine's host through its SSRF guard, one call per request. `web::fetch` buffers the whole answer and cuts it at `max_bytes` (still `ok: true`), sends a string body as UTF-8 (no binary request body), takes a header map (no repeated request header), joins repeated response headers with `, ` (`Set-Cookie` too), accepts seven methods, and sends no `traceparent` on.",
      backedBy: "`web::fetch`",
      adapter: "`layerWebFetch`",
      status: "designed",
      evidence: {
        engine: ["packages/iii-effect-adapters/live/map-http-outbound.ts"],
        source: ["workers/reader/src/upstream-contracts.ts"],
        unverified:
          "No `HttpClient` over it was built or run: the engine script measures `web::fetch` itself.",
        note: "Measured on the engine the workers run on (web 1.3.3), against a public echo service; read in the web worker's source at its main (`web/src/fetch.rs`, `web/src/ssrf.rs`, unchanged since 1.3.3). Loopback is allowed by default (`allow_loopback`) and refused there. `reader` calls `web::fetch` directly with a contract of its own.",
      },
    },
    {
      id: "websockets",
      capability:
        "WebSockets (`upgrade` on an `HttpServerRequest`, a `SocketServer`)",
      onIii:
        "The http worker has no upgrade path: it reads the whole request and gives one answer or one stream. A request asking for a websocket reaches the app as an ordinary one, whose `upgrade` fails, and the app answers 400.",
      backedBy: "nothing",
      adapter: "none",
      status: "does-not-fit",
      evidence: {
        engine: ["packages/iii-effect-adapters/live/map-http-engine.ts"],
        test: ["packages/iii-effect-adapters/tests/map-http-server.test.ts"],
        source: ["effect/src/http/HttpServerRequest.ts"],
        note: `${SCRATCH} Read in the http worker's source at 0.23.6 and main (\`http/src/handler.rs\`): the body is read in full before the call, and nothing answers 101.`,
      },
    },
  ],
};
