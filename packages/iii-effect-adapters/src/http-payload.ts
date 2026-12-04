// What iii's http worker hands a route's target and reads back, as schemas, what the console shows
// of it, and the conversion between those payloads and the web `Request` and `Response`.
import { Effect, Predicate, Schema } from "effect";
import { constUndefined } from "effect/Function";
import { HttpServerResponse } from "effect/http";
import type { OpenApi } from "effect/http-api";
import type { InputStream, OutputStream } from "iii-sdk";

const hasMethods = (value: unknown, ...names: readonly string[]) =>
  names.every(
    (name) =>
      Predicate.hasProperty(value, name) && typeof value[name] === "function"
  );

// The SDK turns the payload's channel refs into stream objects. Checked by shape, not class: a
// second copy of iii-sdk in the tree would make `instanceof` refuse every request.
const isInputStream = (value: unknown): value is InputStream =>
  hasMethods(value, "toWebStream", "text");
const isOutputStream = (value: unknown): value is OutputStream =>
  hasMethods(value, "toWebStream", "send");

// A JSON codec would refuse the stream objects, so their JSON codec is the identity.
const channel = <T>(is: (value: unknown) => value is T, description: string) =>
  Schema.declare(is, { description, toCodecJson: constUndefined });

const Values = Schema.Record(
  Schema.String,
  Schema.Union([Schema.String, Schema.Array(Schema.String)])
);

/**
 * What a target of `http::on-request` receives, as `engine::functions::info` describes it on
 * iii 0.27.1. `request_body` and `response` are absent when the function is called directly
 * instead of through the http worker: `body` is then the request body, and the answer is always
 * buffered.
 */
export const HttpRequest = Schema.Struct({
  body: Schema.Json.annotate({
    description: "The body parsed as JSON; null when empty or not JSON",
  }),
  headers: Values,
  method: Schema.String,
  path: Schema.String.annotate({
    description: "The matched route's template, such as /orders/:id",
  }),
  path_params: Schema.Record(Schema.String, Schema.String),
  query_params: Values,
  request_body: Schema.optionalKey(
    channel(isInputStream, "The exact request bytes, as a stream")
  ),
  response: Schema.optionalKey(
    channel(isOutputStream, "Where a streamed response is written")
  ),
});
type Incoming = typeof HttpRequest.Type;

/** A buffered answer the http worker turns into the response; `null` after streaming it to `response`. */
export const HttpReply = Schema.NullOr(
  Schema.Struct({
    body: Schema.String,
    headers: Schema.Array(Schema.String).annotate({
      description:
        '"Name: value" lines; a list keeps repeated headers such as Set-Cookie',
    }),
    status_code: Schema.Int,
  })
);
type Answer = typeof HttpReply.Type;

const COMPONENT = "#/components/schemas/";

// request_format must stand alone, so OpenAPI's component references are inlined. A recursive
// schema is cut at its second appearance.
const inline = (
  value: unknown,
  components: Readonly<Record<string, unknown>>,
  seen: ReadonlySet<string> = new Set()
): unknown => {
  if (Array.isArray(value)) {
    return value.map((item) => inline(item, components, seen));
  }
  if (!Predicate.isObject(value)) {
    return value;
  }
  const ref = Predicate.hasProperty(value, "$ref") ? value.$ref : undefined;
  if (typeof ref === "string" && ref.startsWith(COMPONENT)) {
    const name = ref.slice(COMPONENT.length);
    return seen.has(name)
      ? { description: name }
      : inline(components[name] ?? {}, components, new Set([...seen, name]));
  }
  return Object.fromEntries(
    Object.entries(value).map(([key, inner]) => [
      key,
      inline(inner, components, seen),
    ])
  );
};

/**
 * `HttpRequest`, with the endpoint's documented params, query, headers and body added to its JSON
 * Schema. Documentation only: decoding stays lenient, so the app answers a bad request itself.
 */
export const documentedRequest = (
  operation: OpenApi.OpenAPISpecOperation | undefined,
  components: Readonly<Record<string, unknown>>
) => {
  const parameters = operation?.parameters ?? [];
  const section = (where: OpenApi.OpenAPISpecParameter["in"]) => {
    const own = parameters.filter((parameter) => parameter.in === where);
    return {
      properties: Object.fromEntries(
        own.map((p) => [p.name, inline(p.schema, components)])
      ),
      required: own.filter((p) => p.required).map((p) => p.name),
      type: "object",
    };
  };
  const content = operation?.requestBody?.content ?? {};
  const body = (content["application/json"] ?? Object.values(content)[0])
    ?.schema;
  const properties = {
    path_params: section("path"),
    query_params: section("query"),
    ...(parameters.some((p) => p.in === "header")
      ? { headers: section("header") }
      : {}),
    ...(body === undefined ? {} : { body: inline(body, components) }),
  };
  return HttpRequest.check(
    Schema.makeFilter(() => true, { toJsonSchema: () => ({ properties }) })
  );
};

const each = (value: string | readonly string[]) =>
  typeof value === "string" ? [value] : value;

const withoutBody = new Set(["GET", "HEAD"]);

/**
 * The web Request the payload describes. `traceparent` replaces the client's, so the app's server
 * span nests under the invocation instead of beside it.
 */
export const toWebRequest = (
  input: Incoming,
  traceparent: string | undefined
): Request => {
  // The http worker passes segments as they were in the URL, still percent-encoded.
  const path = input.path.replaceAll(
    /:(?<name>[^/]+)/gu,
    (_match, name: string) => input.path_params[name] ?? ""
  );
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(input.query_params)) {
    for (const one of each(value)) {
      query.append(key, one);
    }
  }
  const headers = new Headers();
  for (const [key, value] of Object.entries(input.headers)) {
    for (const one of each(value)) {
      headers.append(key, one);
    }
  }
  if (traceparent !== undefined) {
    headers.set("traceparent", traceparent);
  }
  const search = query.size > 0 ? `?${query.toString()}` : "";
  // A fixed origin: the Host header is the client's to choose and must not break the URL.
  const url = `http://localhost${path}${search}`;
  if (withoutBody.has(input.method.toUpperCase())) {
    return new Request(url, { headers, method: input.method });
  }
  if (input.request_body !== undefined) {
    // The exact bytes, so multipart, text and binary bodies work, not only JSON.
    return new Request(url, {
      body: input.request_body.toWebStream(),
      duplex: "half",
      headers,
      method: input.method,
    });
  }
  if (!headers.has("content-type")) {
    headers.set("content-type", "application/json");
  }
  return new Request(url, {
    headers,
    method: input.method,
    ...(input.body === null ? {} : { body: JSON.stringify(input.body) }),
  });
};

// Bodies the http worker passes on unchanged when they arrive as a string with a content type.
const TEXTUAL =
  /^(?:text\/(?!event-stream)|application\/(?:json|xml|javascript|x-www-form-urlencoded)|application\/[\w.-]+\+(?:json|xml))/iu;
// A buffered body is a string, read as UTF-8 and sent as UTF-8: any other charset would arrive
// mangled, and cut short by the app's own content-length.
const OTHER_CHARSET = /;\s*charset=(?!"?(?:utf-?8|us-ascii)\b)/iu;
const isBufferable = (contentType: string) =>
  TEXTUAL.test(contentType) && !OTHER_CHARSET.test(contentType);

// Statuses that carry no content: the http worker sends them empty whatever the body says.
const isContentless = (status: number) =>
  status < 200 || status === 204 || status === 205 || status === 304;

const headerLines = (headers: Headers) => [
  ...[...headers]
    .filter(([name]) => name !== "set-cookie")
    .map(([name, value]) => `${name}: ${value}`),
  ...headers.getSetCookie().map((cookie) => `set-cookie: ${cookie}`),
];

/**
 * Hand the app's response to the http worker. UTF-8 text with a content type goes back buffered,
 * every header line kept. Anything else (binary, text in another charset, streams, SSE, an empty
 * body without a content type, which a buffered answer would turn into JSON) goes through the
 * response stream. Without a response stream (a direct call) everything is buffered as UTF-8 text.
 */
export const reply = (
  response: HttpServerResponse.HttpServerResponse,
  out: OutputStream | undefined
): Effect.Effect<Answer> =>
  Effect.promise(async (): Promise<Answer> => {
    const web = HttpServerResponse.toWeb(response);
    const buffered =
      out === undefined ||
      isContentless(web.status) ||
      (response.body._tag !== "Stream" &&
        isBufferable(web.headers.get("content-type") ?? ""));
    if (buffered) {
      return {
        body: await web.text(),
        headers: headerLines(web.headers),
        status_code: web.status,
      };
    }
    await out.send({ status_code: web.status, type: "set_status" });
    // The control frame takes a map: of repeated headers (Set-Cookie) only the last one arrives.
    await out.send({
      headers: Object.fromEntries(web.headers),
      type: "set_headers",
    });
    await (web.body === null
      ? out.close()
      : web.body.pipeTo(out.toWebStream()));
    return null;
  });
