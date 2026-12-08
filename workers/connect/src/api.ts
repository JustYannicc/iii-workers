// Requests to a service's API as one of its accounts. The token or key goes only to the
// service's own origin, and a refused token is renewed once before the answer is given up on.
import { Effect, Option, Predicate, Redacted } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";

import type { AccountRecord } from "./accounts.ts";
import {
  AnswerTooLarge,
  RequestRefused,
  ServiceUnavailable,
  SignInRequired,
} from "./contracts.ts";
import type { Service } from "./contracts.ts";
import { Credentials } from "./credentials.ts";
import { isLoopbackHttp } from "./oauth.ts";
import { settings } from "./settings.ts";

export interface ApiRequest {
  readonly method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  readonly path: string;
  /** The service's own identity address, in place of a path. Only connect sets it. */
  readonly url?: string;
  readonly query?: Readonly<Record<string, string>> | undefined;
  readonly body?: unknown;
  /** Bytes to send in place of `body`, base64-encoded, of type `content_type`. */
  readonly body_base64?: string | undefined;
  readonly content_type?: string | undefined;
  /** json (the default): parse JSON, pass text on. base64: pass the bytes on, base64-encoded. */
  readonly answer?: "json" | "base64" | undefined;
}

export interface ApiResponse {
  readonly status: number;
  /** Parsed JSON, or text, or null when the response was empty; base64 when asked for. */
  readonly body: unknown;
  readonly content_type: string | null;
}

const TIMEOUT = "30 seconds";

/** The address a request goes to, or why it may not go there. */
export const urlOf = (
  service: Service,
  request: ApiRequest
): Effect.Effect<URL, RequestRefused> =>
  Effect.gen(function* urlOfRequest() {
    if (request.url !== undefined) {
      // Only the identity address the description names; the caller checked it is the account's.
      return request.url === service.identity?.url
        ? new URL(request.url)
        : yield* new RequestRefused({
            reason: `${request.url} is not ${service.name}'s`,
          });
    }
    const { path } = request;
    if (!path.startsWith("/") || path.startsWith("//") || path.includes("\\")) {
      return yield* new RequestRefused({
        reason: `path must be a path under ${service.api.base_url}, such as /api/v1/tasks; got ${path}`,
      });
    }
    const base = new URL(service.api.base_url);
    const url = new URL(path, base);
    if (url.origin !== base.origin) {
      return yield* new RequestRefused({
        reason: `${path} leaves ${base.origin}, the only place ${service.name}'s token is sent`,
      });
    }
    for (const [name, value] of Object.entries(request.query ?? {})) {
      url.searchParams.set(name, value);
    }
    return url;
  });

// A field of an answer by its name, or by a dotted path such as user.emailAddress.
const field = (body: unknown, name: string): string | undefined => {
  let value: unknown = body;
  for (const part of name.split(".")) {
    value = Predicate.hasProperty(value, part) ? value[part] : undefined;
  }
  if (typeof value === "string" && value !== "") {
    return value;
  }
  return typeof value === "number" ? String(value) : undefined;
};

/** Who an answer to the service's identity request says is signed in. */
export const identityOf = (
  service: Service,
  body: unknown
): { readonly id: string; readonly name: string } | undefined => {
  if (service.identity === undefined) {
    return undefined;
  }
  const { id: idField, name: nameField } = service.identity;
  const id = field(body, idField);
  return id === undefined
    ? undefined
    : {
        id,
        name:
          (nameField === undefined ? undefined : field(body, nameField)) ?? id,
      };
};

/** The request that asks the service who is signed in, when it has one. */
export const identityRequest = (service: Service): ApiRequest | undefined => {
  const { identity } = service;
  if (identity?.url !== undefined) {
    return { method: "GET", path: "/", url: identity.url };
  }
  return identity?.path === undefined
    ? undefined
    : { method: "GET", path: identity.path };
};

/** The origin of the service's own identity address, when it has one. */
export const identityOrigin = (service: Service): string | undefined =>
  service.identity?.url === undefined
    ? undefined
    : new URL(service.identity.url).origin;

/** The identity address an account is bound to when it is connected, as a record's field. */
export const identityBinding = (
  service: Service
): { readonly identity_origin?: string } => {
  const origin = identityOrigin(service);
  return origin === undefined ? {} : { identity_origin: origin };
};

/**
 * Whether the service still asks who is signed in where the account was connected: an identity
 * address that moved gets no token until the person confirms by connecting again.
 */
export const identityBound = (service: Service, record: AccountRecord) =>
  identityOrigin(service) === record.identity_origin;

/**
 * Ask the service who the credential belongs to. None when the service has no way to ask; else
 * the answer's status and, when it says, who.
 */
export const whoIs = (service: Service, token: Redacted.Redacted) => {
  const asked = identityRequest(service);
  return asked === undefined
    ? Effect.succeed(Option.none<WhoAnswer>())
    : send(service, token, asked).pipe(
        Effect.map(({ body, status }) =>
          Option.some<WhoAnswer>({
            identity: status === 200 ? identityOf(service, body) : undefined,
            status,
          })
        )
      );
};

export interface WhoAnswer {
  readonly status: number;
  readonly identity: { readonly id: string; readonly name: string } | undefined;
}

/** The token as the service wants it: a bearer token, or a key in a header or the query. */
const credential = (
  service: Service,
  token: Redacted.Redacted
): ((
  request: HttpClientRequest.HttpClientRequest
) => HttpClientRequest.HttpClientRequest) => {
  const { auth } = service;
  if (auth.type === "oauth2") {
    return HttpClientRequest.bearerToken(token);
  }
  // For basic, the key comes as user:key, put together where the account is known. A user
  // never holds a colon, so the first one divides them.
  if (auth.in === "basic") {
    const both = Redacted.value(token);
    const at = both.indexOf(":");
    return HttpClientRequest.basicAuth(
      both.slice(0, at),
      Redacted.make(both.slice(at + 1))
    );
  }
  const name = auth.name ?? "Authorization";
  const value = Redacted.make(`${auth.prefix ?? ""}${Redacted.value(token)}`);
  return auth.in === "query"
    ? HttpClientRequest.setUrlParam(name, value)
    : HttpClientRequest.setHeader(name, Redacted.value(value));
};

const WITHHELD = "[withheld]";

/** A copy of an answer without the fields a service says never to pass on, at any depth. */
export const withhold = (body: unknown, fields: readonly string[]): unknown => {
  if (fields.length === 0 || typeof body !== "object" || body === null) {
    return body;
  }
  if (Array.isArray(body)) {
    return body.map((item: unknown) => withhold(item, fields));
  }
  return Object.fromEntries(
    Object.entries(body).map(([key, value]: [string, unknown]) => [
      key,
      fields.includes(key) ? WITHHELD : withhold(value, fields),
    ])
  );
};

const parse = (text: string, contentType: string | undefined): unknown => {
  if (text === "") {
    return null;
  }
  if (contentType?.includes("json") === true) {
    try {
      return JSON.parse(text) as unknown;
    } catch {
      return text;
    }
  }
  return text;
};

/** An answer that says the token was refused, from an API that says so with a 200 (Slack). */
const refusedToken = (service: Service, body: unknown): boolean => {
  const rule = service.api.token_refused;
  if (rule === undefined) {
    return false;
  }
  const value = field(body, rule.field);
  return value !== undefined && rule.values.includes(value);
};

const MOST_HOPS = 5;

// fetch follows redirects itself unless told not to, and would take the credential along.
const manual = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.provideService(effect, FetchHttpClient.RequestInit, {
    redirect: "manual",
  });
const REDIRECTS = new Set([301, 302, 303, 307, 308]);

/**
 * Send a request, following redirects here rather than in fetch. A redirect within the
 * service's own origin is followed with the credential; one to anywhere else is followed with
 * nothing of it, as a pre-signed download link expects. A redirect to plain HTTP is not followed.
 */
const follow = Effect.fnUntraced(function* follow(
  client: HttpClient.HttpClient,
  service: Service,
  token: Redacted.Redacted,
  request: ApiRequest,
  first: HttpClientRequest.HttpClientRequest
) {
  const own = new URL(service.api.base_url).origin;
  let response = yield* manual(client.execute(first));
  let at = new URL(first.url);
  for (
    let hop = 0;
    hop < MOST_HOPS && REDIRECTS.has(response.status);
    hop += 1
  ) {
    const { location } = response.headers;
    if (location === undefined || !URL.canParse(location, at.href)) {
      break;
    }
    const next = new URL(location, at);
    if (next.protocol !== "https:" && !isLoopbackHttp(next.href)) {
      break;
    }
    // 307 and 308 repeat the request; the others turn it into a GET without a body.
    const repeat = response.status === 307 || response.status === 308;
    const plain = HttpClientRequest.make(repeat ? request.method : "GET")(
      next
    ).pipe(HttpClientRequest.acceptJson);
    const withCredential =
      next.origin === own
        ? plain.pipe(
            HttpClientRequest.setHeaders(service.api.headers ?? {}),
            credential(service, token)
          )
        : plain;
    const again = repeat
      ? yield* withBody(withCredential, request)
      : withCredential;
    response = yield* manual(client.execute(again));
    at = next;
  }
  return response;
});

/** A text answer with the credential blanked out wherever the service echoed it. */
const scrub = (text: string, token: Redacted.Redacted): string => {
  const value = Redacted.value(token);
  // Too short to be told from ordinary text; no real credential is.
  if (value.length < 8) {
    return text;
  }
  return text
    .replaceAll(value, "[withheld]")
    .replaceAll(encodeURIComponent(value), "[withheld]");
};

/** The request with its body: JSON, or bytes as they are. Never both. */
const withBody = (
  base: HttpClientRequest.HttpClientRequest,
  request: ApiRequest
): Effect.Effect<HttpClientRequest.HttpClientRequest, RequestRefused> => {
  if (request.body_base64 === undefined) {
    return Effect.succeed(
      request.body === undefined
        ? base
        : HttpClientRequest.bodyJsonUnsafe(base, request.body)
    );
  }
  if (request.body !== undefined || request.content_type === undefined) {
    return Effect.fail(
      new RequestRefused({
        reason:
          "body_base64 goes with content_type and without body: send JSON or bytes, not both",
      })
    );
  }
  return Effect.succeed(
    HttpClientRequest.bodyUint8Array(
      base,
      Buffer.from(request.body_base64, "base64"),
      request.content_type
    )
  );
};

/** Send one request with the given token. Any HTTP status is an answer; only transport fails. */
export const send = Effect.fn("connect.send")(function* send(
  service: Service,
  token: Redacted.Redacted,
  request: ApiRequest
) {
  const client = yield* HttpClient.HttpClient;
  const url = yield* urlOf(service, request);
  const base = HttpClientRequest.make(request.method)(url).pipe(
    HttpClientRequest.setHeaders(service.api.headers ?? {}),
    credential(service, token),
    HttpClientRequest.acceptJson
  );
  const outgoing = yield* withBody(base, request);
  const { most_answer_megabytes: megabytes } = yield* settings.get;
  const most = Math.floor(megabytes * 1024 * 1024);
  const tooLarge = (bytes: number) =>
    new AnswerTooLarge({ bytes, most, service: service.id });
  return yield* Effect.gen(function* exchange() {
    const response = yield* follow(client, service, token, request, outgoing);
    const type = response.headers["content-type"] ?? null;
    // A size the service announces is refused before anything is read.
    const announced = Number(response.headers["content-length"] ?? Number.NaN);
    if (announced > most) {
      return yield* tooLarge(announced);
    }
    const bytes = new Uint8Array(yield* response.arrayBuffer);
    if (bytes.byteLength > most) {
      return yield* tooLarge(bytes.byteLength);
    }
    const body =
      request.answer === "base64"
        ? Buffer.from(bytes).toString("base64")
        : withhold(
            parse(
              scrub(new TextDecoder().decode(bytes), token),
              type ?? undefined
            ),
            service.api.withhold ?? []
          );
    return {
      body,
      content_type: type,
      status: refusedToken(service, body) ? 401 : response.status,
    } satisfies ApiResponse;
  }).pipe(
    Effect.timeout(TIMEOUT),
    Effect.catchIf(
      (failure) => failure._tag !== "AnswerTooLarge",
      (failure) =>
        Effect.fail(
          new ServiceUnavailable({
            reason: failure.message,
            service: service.id,
          })
        )
    )
  );
});

/**
 * Send a request as an account. A 401 means the token was refused: it is renewed once and the
 * request sent again, which is safe because a refused request did nothing. A second 401 on a
 * token that was just renewed means the sign-in itself is gone.
 */
export const sendAs = Effect.fn("connect.sendAs")(function* sendAs(
  service: Service,
  record: AccountRecord,
  request: ApiRequest
) {
  const credentials = yield* Credentials;
  const token = yield* credentials.token(service, record);
  const first = yield* send(service, token, request);
  if (first.status !== 401) {
    return first;
  }
  const renewed = yield* credentials.token(service, record, token);
  const second = yield* send(service, renewed, request);
  if (second.status !== 401) {
    return second;
  }
  const reason = `${service.name} refused a sign-in that had just been renewed.`;
  const url = yield* credentials.broken(service, record, reason);
  return yield* new SignInRequired({
    account: record.account,
    reason,
    service: record.service,
    sign_in_url: url,
  });
});
