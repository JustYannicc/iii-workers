// Requests to a service's API as one of its accounts. The token goes only to the service's own
// origin, and a refused token is renewed once before the answer is given up on.
import { Effect, Predicate } from "effect";
import type { Redacted } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";

import type { AccountRecord } from "./accounts.ts";
import {
  RequestRefused,
  ServiceUnavailable,
  SignInRequired,
} from "./contracts.ts";
import type { Service } from "./contracts.ts";
import { Credentials } from "./credentials.ts";

export interface ApiRequest {
  readonly method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  readonly path: string;
  readonly query?: Readonly<Record<string, string>> | undefined;
  readonly body?: unknown;
}

export interface ApiResponse {
  readonly status: number;
  /** Parsed JSON, or text, or null when the response was empty. */
  readonly body: unknown;
}

const TIMEOUT = "30 seconds";

/** The address a request goes to, or why it may not go there. */
export const urlOf = (
  service: Service,
  request: ApiRequest
): Effect.Effect<URL, RequestRefused> =>
  Effect.gen(function* urlOfRequest() {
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

const field = (body: unknown, name: string): string | undefined => {
  const value = Predicate.hasProperty(body, name) ? body[name] : undefined;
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
  const id = field(body, service.identity.id);
  return id === undefined
    ? undefined
    : { id, name: field(body, service.identity.name) ?? id };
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

/** Send one request with the given token. Any HTTP status is an answer; only transport fails. */
export const send = Effect.fn("connect.send")(function* send(
  service: Service,
  token: Redacted.Redacted,
  request: ApiRequest
) {
  const client = yield* HttpClient.HttpClient;
  const url = yield* urlOf(service, request);
  const base = HttpClientRequest.make(request.method)(url).pipe(
    HttpClientRequest.bearerToken(token),
    HttpClientRequest.acceptJson
  );
  const outgoing =
    request.body === undefined
      ? base
      : HttpClientRequest.bodyJsonUnsafe(base, request.body);
  return yield* Effect.gen(function* exchange() {
    const response = yield* client.execute(outgoing);
    const text = yield* response.text;
    return {
      body: withhold(
        parse(text, response.headers["content-type"]),
        service.api.withhold ?? []
      ),
      status: response.status,
    } satisfies ApiResponse;
  }).pipe(
    Effect.timeout(TIMEOUT),
    Effect.mapError(
      (failure) =>
        new ServiceUnavailable({ reason: failure.message, service: service.id })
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
