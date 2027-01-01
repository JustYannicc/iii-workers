// Requests to a service's API as one of its accounts. The token or key goes only to the
// service's own origin, and a refused token is renewed once before the answer is given up on.
import {
  Effect,
  Equal,
  Option,
  Predicate,
  Redacted,
  Stream,
  Struct,
} from "effect";
import type { Types } from "effect";
import {
  FetchHttpClient,
  HttpClient,
  HttpClientError,
  HttpClientRequest,
  UrlParams,
} from "effect/http";
import type { HttpClientResponse } from "effect/http";
import * as Schema from "effect/Schema";

import {
  keyWorked,
  membersOf,
  modifyAccount,
  needsSignIn,
  neverShown,
  noteRefusal,
  now,
  pickService,
  sameAccount,
  sameKey,
  wasRefusedLately,
} from "./accounts.ts";
import type { AccountRecord, AccountsEnv } from "./accounts.ts";
import {
  isLoopbackHttp,
  publicAddress,
  publicHost,
  safeAddress,
} from "./addresses.ts";
import { AnswerNamesTrusted, readAnswerJson } from "./answer-json.ts";
import { neverLeft, nextNo, offline, reachedNobody } from "./check-retry.ts";
import { AnswerTooLarge } from "./contracts.ts";
import type {
  RequestRefused,
  Service,
  ServiceUnavailable,
  Withheld,
} from "./contracts.ts";
import { credentialOf } from "./credential-parts.ts";
import { Credentials } from "./credentials.ts";
import { Declared, declaredFor } from "./declared-entries.ts";
import {
  fromSaid,
  maybeMade,
  notSent,
  requestRefused,
  sentBefore,
  signInRequired,
  unavailable,
} from "./failures.ts";
import { answersFile, isSuccess } from "./file-answers.ts";
import { isFollowed, REDIRECTS } from "./http-redirects.ts";
import { safeIdentity } from "./identity-filter.ts";
import type { Identity } from "./identity-filter.ts";
import {
  afterAnswer,
  fillInputs,
  isUnderAnotherKey,
  takeOnce,
} from "./inputs.ts";
import { asksForChange } from "./left-open.ts";
import type { Answered as LimitAnswer } from "./limit-readings.ts";
import { limitObserver } from "./limits.ts";
import type { LimitObserver } from "./limits.ts";
import { allowsMediaOrigin, atMediaOrigin } from "./media.ts";
import { fillPath, shownTemplate } from "./path-template.ts";
import {
  bestToProve,
  canProve,
  costsToProve,
  heedsUse,
  isRed,
  proofKept,
} from "./proof.ts";
import { passedNames, sentHeaders } from "./request-headers.ts";
import { kindSaid, nameOf, say, sayingOf, statusSaid } from "./said.ts";
import type { Said } from "./said.ts";
import { isSecretPath } from "./secret-answers.ts";
import { RedirectHost } from "./service-contract.ts";
import { settings } from "./settings.ts";
import { identityAddress } from "./sites.ts";
import type { TokenStore } from "./token-store.ts";
import { beforeUse } from "./token-use.ts";
import { statusAttributes, traceWithoutUrl } from "./traced.ts";

export interface ApiRequest {
  readonly method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  /** A path under the base, or, with `params`, a template of one: `/users/{id}`. */
  readonly path: string;
  /** The values of the template's placeholders; without them, `path` is sent as it is. */
  readonly params?: Readonly<Record<string, string>> | undefined;
  /** The service's own identity address, in place of a path. Only connect sets it. */
  readonly url?: string;
  readonly query?: Readonly<Record<string, string>> | undefined;
  readonly body?: unknown;
  /** Bytes to send in place of `body`, base64-encoded, of type `content_type`. */
  readonly body_base64?: string | undefined;
  readonly content_type?: string | undefined;
  /** json (the default): parse JSON, pass text on. base64: pass the bytes on, base64-encoded. */
  readonly answer?: "json" | "base64" | undefined;
  /** The Accept header for this request, in place of the description's or JSON. */
  readonly accept?: string | undefined;
  /** Protocol headers the service's api.send_headers names, such as mcp-session-id. */
  readonly headers?: Readonly<Record<string, string>> | undefined;
  /** One of the service's api.media_origins, where the request goes in place of base_url. */
  readonly media?: { readonly origin: string } | undefined;
  /**
   * away: a redirect within the service is the answer. none: any redirect is. Else one within it is
   * followed (http-redirects.ts says which), and one out of it only for a GET with `answer: "base64"`:
   * a file may lie elsewhere, an answer that is read comes from the service.
   */
  readonly redirects?: "away" | "none" | undefined;
  /** On a POST that only reads: its failure leaves no change open. */
  readonly reads?: true | undefined;
}

export interface ApiResponse {
  readonly status: number;
  /**
   * Parsed JSON, or text, or null when the response was empty; base64 when asked for. null too for a
   * redirect that leaves the service.
   */
  readonly body: unknown;
  readonly content_type: string | null;
  /** For bytes: something in them was changed, so they are not those the service sent. */
  readonly blanked?: true;
  /** The answer's headers a caller may need: paging, redirects within the service, rate limits. */
  readonly headers: Readonly<Record<string, string>>;
  /** Whether the credentialed request was answered directly, without a redirect. */
  readonly credentialed?: boolean;
  /**
   * For a request with `redirects` away or none: the path and query within the service that the answer
   * redirects to, not followed; null when it redirects nowhere within it.
   */
  readonly redirect?: string | null;
  /**
   * For a request with `redirects: "none"`, and for a write whose redirect out of the service was not
   * followed: the host the answer redirects to when that is not the service's own; null when it
   * redirects to no other host, or to none that can be named.
   */
  readonly redirect_host?: string | null;
}

/** What send answers: the answer, and whether its body named a refusal. */
export interface SentAnswer extends ApiResponse {
  /**
   * The body named the token refused (api.token_refused) and the answer stands for a 401 by it.
   * On a caller's request this is a signal to check the token before acting on it.
   */
  readonly refusedInBody?: true;
  readonly keyCheck?: "accepted" | "refused";
  /** A caller's request went through with the account's own credential, answered directly. */
  readonly worked?: true;
  /** A 401 whose confirmation did not answer: whether the token or the request was refused is not known. */
  readonly unconfirmed?: true;
}

// Headers passed back to the caller. A link or a location may echo a key in the query, so their
// values are blanked like an answer's.
const PASSED =
  /^(?:link|location|retry-after|x-ratelimit-.+|ratelimit(?:-.+)?)$/u;

/** Headers that only ever hold a count, a time or a date: anything else in them is dropped. */
const COUNTED = /^(?:retry-after|x-ratelimit-.+|ratelimit(?:-.+)?)$/u;

/** What such a header may hold: a count or an HTTP date, or a short policy of small words and numbers. */
const COUNTS =
  /^(?:\d{1,12}|[A-Z][a-z]{2}, \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} GMT|[a-z0-9_";=,. :-]{1,128})$/u;

/** A run long enough to be a token, which no count or policy holds. */
const LONG_RUN = /[a-z0-9]{20,}/u;

/** The answer's headers a caller gets: connect's own and those the service declared. */
export const passedOn = (
  service: Service | undefined,
  headers: Readonly<Record<string, string>>,
  secrets: readonly Redacted.Redacted[],
  inputs: readonly Redacted.Redacted[] = []
) => {
  const declared =
    service === undefined ? new Set<string>() : passedNames(service);
  return Object.fromEntries(
    Object.entries(headers)
      .filter(
        ([name]) =>
          PASSED.test(name.toLowerCase()) || declared.has(name.toLowerCase())
      )
      .filter(
        ([name, value]) =>
          !COUNTED.test(name.toLowerCase()) ||
          (COUNTS.test(value) && !LONG_RUN.test(value))
      )
      .map(([name, value]) => [
        name,
        scrubAll(Buffer.from(value, "latin1"), secrets, inputs).toString(
          "latin1"
        ),
      ])
  );
};

/** A media type as a caller may rely on it: `type/subtype`, and a charset when one is given. */
const MEDIA_TYPE =
  /^[a-z0-9][a-z0-9!#$&^_.+-]{0,63}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,63}$/u;

/** The parameters of a media type that are passed on, each with the values it may hold. */
const MEDIA_PARAMETERS = new Map<string, RegExp>([
  ["boundary", /^[0-9A-Za-z'()+_,./:=?-]{1,70}$/u],
  ["charset", /^[a-z0-9_.:-]{1,40}$/u],
]);

/** A parameter as `name=value`, its value unquoted. */
const parameterOf = (part: string) => {
  const at = part.indexOf("=");
  const name = part.slice(0, at).trim().toLowerCase();
  const raw = part
    .slice(at + 1)
    .trim()
    .replaceAll(/^"|"$/gu, "");
  return { name, value: name === "charset" ? raw.toLowerCase() : raw };
};

/**
 * An answer's Content-Type as connect passes it on: its media type with its charset and multipart
 * boundary alone, since its other parameters are the service's words. One that is not a media type
 * is left out.
 */
export const contentTypeOf = (type: string | undefined): string | null => {
  const [media = "", ...rest] = (type ?? "").split(";");
  const kept = media.trim().toLowerCase();
  if (!MEDIA_TYPE.test(kept)) {
    return null;
  }
  const passed = rest
    .filter((part) => part.includes("="))
    .map(parameterOf)
    .filter(
      ({ name, value }) => MEDIA_PARAMETERS.get(name)?.test(value) === true
    )
    .map(({ name, value }) => `; ${name}=${value}`);
  return `${kept}${passed.join("")}`;
};

/** The Accept a request goes with: its own, the description's, or JSON. */
const accepting = (service: Service, request: ApiRequest) => {
  const fixed = Object.keys(service.api.headers ?? {}).some(
    (name) => name.toLowerCase() === "accept"
  );
  if (request.accept !== undefined) {
    return HttpClientRequest.setHeader("accept", request.accept);
  }
  return fixed
    ? (self: HttpClientRequest.HttpClientRequest) => self
    : HttpClientRequest.acceptJson;
};

const TIMEOUT = "30 seconds";

/** The address a request goes to, or why it may not go there. */
export const urlOf = (
  service: Service,
  request: ApiRequest
): Effect.Effect<URL, RequestRefused> =>
  Effect.gen(function* urlOfRequest() {
    if (request.url !== undefined) {
      // Only the identity address the description names; the caller checked it is the account's.
      return request.url === identityAddress(service)
        ? new URL(request.url)
        : yield* requestRefused(
            say("api.not-its-address", { service: nameOf(service) })
          );
    }
    // A templated path is checked filled in.
    const filled =
      request.params === undefined
        ? { ok: true as const, path: request.path }
        : fillPath(request.path, request.params);
    if (!filled.ok) {
      // Shown to agents: the service and why, in connect's words, never a value.
      return yield* requestRefused(
        say("api.path-refused", {
          reason: filled.said,
          service: nameOf(service),
        })
      );
    }
    const { path } = filled;
    // The path is the caller's, so it is not repeated.
    if (!path.startsWith("/") || path.startsWith("//") || path.includes("\\")) {
      return yield* requestRefused(
        say("api.not-a-path", { service: nameOf(service) })
      );
    }
    if (!safeAddress(service.api.base_url)) {
      return yield* requestRefused(
        say("api.base-not-https", { service: nameOf(service) })
      );
    }
    const base = new URL(service.api.base_url);
    const url = new URL(path, base);
    if (url.origin !== base.origin) {
      return yield* requestRefused(
        say("api.path-leaves", { service: nameOf(service) })
      );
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
    // Own properties only: errors.constructor.name names nothing the service wrote.
    value =
      Predicate.hasProperty(value, part) && Object.hasOwn(value, part)
        ? value[part]
        : undefined;
  }
  if (typeof value === "string" && value !== "") {
    return value;
  }
  return typeof value === "number" ? String(value) : undefined;
};

/** The longest identity connect keeps, as an email address may be. */
export const MOST_IDENTITY = 254;

/** A name as connect keeps it: no control characters, trimmed, and never longer than an email. */
const plainName = (text: string | undefined): string | undefined => {
  const kept = text?.replaceAll(/\p{Cc}/gu, "").trim();
  return kept === undefined || kept === "" || kept.length > MOST_IDENTITY
    ? undefined
    : kept;
};

/** Who an answer to the service's identity request says is signed in. */
export const identityOf = (
  service: Service,
  body: unknown
): Identity | undefined => {
  if (service.identity === undefined) {
    return undefined;
  }
  const { email: emailField, id: idField, name: nameField } = service.identity;
  const read = (name: string | undefined) =>
    name === undefined ? undefined : plainName(field(body, name));
  const id = read(idField);
  if (id === undefined) {
    return undefined;
  }
  const email = read(emailField);
  const who = { id, name: read(nameField) ?? id };
  return email === undefined ? who : { ...who, email };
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

/**
 * The request that shows an account works: who is signed in where the service says, else the small
 * read its description names (api.check).
 */
export const provingRequest = (service: Service): ApiRequest | undefined => {
  const { check } = service.api;
  return (
    identityRequest(service) ??
    (check === undefined
      ? undefined
      : {
          body: check.body,
          method: check.method ?? "GET",
          path: check.path,
          query: check.query,
          // Whatever its method: a check changes nothing.
          reads: true,
        })
  );
};

/** Whether a status is one the service answers a credential it does not know with (api.check.refused). */
export const unknownCredential = (service: Service, status: number): boolean =>
  identityRequest(service) === undefined &&
  service.api.check?.refused?.includes(status) === true;

type Accepted = NonNullable<NonNullable<Service["api"]["check"]>["accepted"]>;

/** Whether a body says that it went through, in any of the ways its description names. */
const saysOk = (
  accepted: Accepted,
  { judged }: Pick<Answered, "judged">
): boolean => {
  const ways = "field" in accepted ? [accepted] : accepted;
  return ways.some(({ field: path, values }) => {
    // What is there, where a * is any key: own properties only, as in `field`.
    let found: readonly unknown[] = [judged];
    for (const part of path.split(".")) {
      found = found.flatMap((value) =>
        Predicate.isObjectOrArray(value)
          ? Object.entries(value).flatMap(([key, held]): readonly unknown[] =>
              part === "*" || key === part ? [held] : []
            )
          : []
      );
    }
    return found.some((value) =>
      values === undefined
        ? value !== undefined && value !== null
        : (Predicate.isString(value) || Predicate.isNumber(value)) &&
          values.includes(String(value))
    );
  });
};

/** Whether the answer to that request says it went through: a 2xx, or api.check's status, and what it accepts. */
export const wentThrough = (
  service: Service,
  answer: Pick<ApiResponse, "body" | "status">
): boolean => {
  const { accepted, status } =
    (identityRequest(service) === undefined ? service.api.check : undefined) ??
    {};
  const passed =
    status === undefined
      ? answer.status >= 200 && answer.status < 300
      : answer.status === status;
  if (!passed) {
    return false;
  }
  return accepted === undefined || saysOk(accepted, { judged: answer.body });
};

/** The origin of the service's own identity address, when it has one. */
export const identityOrigin = (service: Service): string | undefined => {
  const address = identityAddress(service);
  return address === undefined ? undefined : new URL(address).origin;
};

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
 * The description with the client id in the header the API wants it in: the OAuth app's
 * (api.client_id_header), as Twitch wants Client-Id on every request, or the one connect made for
 * a sign-in by code (auth.client_header), as Plex wants X-Plex-Client-Identifier, with the
 * product's name beside it. A client id is no secret.
 */
export const withClientId = (
  service: Service,
  clientId: string | undefined
): Service => {
  if (service.auth.type === "pin" && clientId !== undefined) {
    return {
      ...service,
      api: {
        ...service.api,
        headers: {
          ...service.api.headers,
          [service.auth.client_header]: clientId,
          [service.auth.product_header]: service.auth.product,
        },
      },
    };
  }
  const name = service.api.client_id_header;
  return name === undefined || clientId === undefined
    ? service
    : {
        ...service,
        api: {
          ...service.api,
          headers: { ...service.api.headers, [name]: clientId },
        },
      };
};

/**
 * Ask the service who the credential belongs to. None when the service has no way to ask; else
 * the answer's status and, when it says, who.
 */
export const whoIs = (
  service: Service,
  token: Redacted.Redacted,
  clientId?: string
) => {
  const asked = identityRequest(service);
  return asked === undefined
    ? Effect.succeed(Option.none<WhoAnswer>())
    : send(
        withClientId(service, clientId),
        token,
        asked,
        undefined,
        undefined,
        undefined,
        "identity-check"
      ).pipe(
        Effect.map(({ body, refusedInBody, status }) => {
          const found = status === 200 ? identityOf(service, body) : undefined;
          const identity =
            found === undefined
              ? undefined
              : keptIdentity(service, found, token);
          const answer: WhoAnswer =
            found !== undefined && identity === undefined
              ? { identity, status, withheld: true }
              : { identity, status };
          // A refusal the body says (token_refused): its own status is not said, only that.
          return Option.some<WhoAnswer>(
            refusedInBody === true ? { ...answer, refusedInBody } : answer
          );
        })
      );
};

/**
 * What the small read a service's description names says of a credential no account holds yet:
 * proved, refused as the credential itself, or neither, when it did not answer or answered
 * something else. `unknown` too for a service that names none, and for a machine client's.
 */
export const tryProof = Effect.fnUntraced(function* tryProof(
  service: Service,
  token: Redacted.Redacted,
  clientId?: string
) {
  const asked =
    service.api.check === undefined ? undefined : provingRequest(service);
  if (asked === undefined) {
    return "unknown" as const;
  }
  const answer = yield* send(
    withClientId(service, clientId),
    token,
    asked,
    undefined,
    undefined,
    undefined,
    "identity-check"
  ).pipe(
    Effect.tapError(({ _tag }) =>
      Effect.logInfo(`the check of a new ${service.id} account got no answer`, {
        failure: _tag,
      })
    ),
    Effect.option
  );
  if (Option.isNone(answer)) {
    return "unknown" as const;
  }
  const { keyCheck, status } = answer.value;
  if (
    keyCheck === "refused" ||
    status === 401 ||
    unknownCredential(service, status)
  ) {
    return "refused" as const;
  }
  return wentThrough(service, answer.value)
    ? ("proved" as const)
    : ("unknown" as const);
});

export interface WhoAnswer {
  readonly status: number;
  /** The service said in the body that the token is refused (api.token_refused). */
  readonly refusedInBody?: true;
  readonly identity: Identity | undefined;
  /** The service named someone, but in words connect will not keep: the key, or one like it. */
  readonly withheld?: true;
}

/** What of a token is the secret: the key of a user:key pair, else all of it. */
const secretPart = (service: Service, token: string) =>
  (service.auth.type === "api_key" && service.auth.in === "basic") ||
  service.auth.type === "client_credentials"
    ? token.slice(token.indexOf(":") + 1)
    : token;

/** An opaque id may look like a key. It must still hold no piece of the actual key. */
export const keptIdentity = (
  service: Service,
  identity: Identity,
  token: Redacted.Redacted
): Identity | undefined =>
  safeIdentity(
    identity,
    [secretPart(service, Redacted.value(token))],
    service.identity?.opaque_id
  );

/**
 * The email a check's answer says of the person an account is already known to be: connect keeps it
 * for one connected before its service's description named the field. The answer reaches here with
 * the credential taken out of it.
 */
export const emailIn = (
  service: Service,
  personId: string,
  { body }: Pick<SentAnswer, "body">
): string | undefined => {
  const who =
    identityRequest(service) === undefined
      ? undefined
      : identityOf(service, body);
  return who?.id === personId
    ? safeIdentity(who, [], service.identity?.opaque_id)?.email
    : undefined;
};

/** The token as the service wants it: a bearer token, or a key in a header or the query. */
export const credential = (
  service: Service,
  token: Redacted.Redacted
): ((
  request: HttpClientRequest.HttpClientRequest
) => HttpClientRequest.HttpClientRequest) => {
  const { auth } = service;
  // Identity Center's portal takes its token in a header of its own.
  if (auth.type === "aws_identity_center") {
    return HttpClientRequest.setHeader(
      "x-amz-sso_bearer_token",
      Redacted.value(token)
    );
  }
  // A code's token goes in the header the service names, as it is.
  if (auth.type === "pin") {
    return HttpClientRequest.setHeader(auth.name, Redacted.value(token));
  }
  // An Amazon device's access token goes in the header its description names.
  if (auth.type === "amazon_device") {
    return HttpClientRequest.setHeader(auth.header, Redacted.value(token));
  }
  // A sign-in's token and a client's own token both go as a bearer token.
  if (auth.type !== "api_key") {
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

/**
 * Whether a redirect from `at` to `next` crosses between a path whose answer holds key material
 * and an ordinary one, each read as a path under the service's base_url as `api.secret_answers`
 * names them.
 */
const crossesSecretDoor = (service: Service, at: URL, next: URL): boolean => {
  const entries = service.api.secret_answers;
  if (entries === undefined || entries.length === 0) {
    return false;
  }
  const base = new URL(service.api.base_url).pathname.replace(/\/$/u, "");
  const under = (url: URL) =>
    url.pathname.startsWith(`${base}/`)
      ? url.pathname.slice(base.length)
      : url.pathname;
  return (
    isSecretPath(entries, under(at)) !== isSecretPath(entries, under(next))
  );
};

/**
 * The user a key is sent with, where the service's description says it belongs to the secret
 * (auth.user_is_secret). None elsewhere: a person's email stands in ordinary answers.
 */
export const secretUser = (
  { auth }: Service,
  token: Redacted.Redacted
): readonly Redacted.Redacted[] => {
  if (
    auth.type !== "api_key" ||
    auth.in !== "basic" ||
    auth.user_is_secret !== true
  ) {
    return [];
  }
  const both = Redacted.value(token);
  return [Redacted.make(both.slice(0, both.indexOf(":")))];
};

const WITHHELD = "[withheld]";

/**
 * A path's segments as the service reads them: dot segments resolved as the request URL resolves
 * them, and each segment decoded, so `/a/./b`, `/a/x/../b` and `/a/%62` all name `/a/b`.
 */
const segmentsOf = (path: string): string[] =>
  // check-public: allow-next-line a placeholder base, never fetched
  new URL(path, "http://path.invalid").pathname
    .split("/")
    .filter((part) => part !== "")
    .map((part) => {
      try {
        return decodeURIComponent(part);
      } catch {
        return part;
      }
    });

/** Whether a request path is one of the endpoints a withhold path names. */
const names = (pattern: string, path: string): boolean => {
  const wanted = segmentsOf(pattern);
  const asked = segmentsOf(path);
  return (
    asked.length >= wanted.length &&
    wanted.every((part, at) => part === "*" || part === asked[at])
  );
};

/** The fields withheld from the answer to a request for `path`. */
export const withheldAt = (
  entries: readonly Withheld[] | undefined,
  path: string
): string[] =>
  (entries ?? []).flatMap((entry) => {
    if (typeof entry === "string") {
      return [entry];
    }
    return names(entry.path, path) ? [...entry.fields] : [];
  });

/**
 * The fields withheld from the answer to a request for `path`: those the service names, and the
 * token field of its discovered items in the answer that lists them, which it need not name.
 */
/** A file extension at the end of a path, such as .json or .xml. */
const EXTENSION = /\.[a-z0-9]+$/iu;

/** A segment's parameters, from the first `;`. */
const PARAMETERS = /;.*$/u;

/** A path's segments as the list is recognised by: any case, no parameters, the last without an extension. */
const looseSegments = (path: string) => {
  // A segment's parameters (`resources;x`) are left out: a server may ignore them.
  const parts = segmentsOf(path).map((part) =>
    part.replace(PARAMETERS, "").toLowerCase()
  );
  const lastPart = parts.at(-1);
  return lastPart === undefined
    ? parts
    : [...parts.slice(0, -1), lastPart.replace(EXTENSION, "")];
};

/**
 * Whether a request path asks for the list of a service's discovered items, however it is
 * spelled: in another case, with an extension (.json, .xml), with more segments after it.
 */
export const asksForList = (service: Service, path: string): boolean => {
  const { discovered } = service.api;
  if (discovered === undefined) {
    return false;
  }
  const wanted = looseSegments(discovered.from.path);
  const asked = looseSegments(path);
  return (
    asked.length >= wanted.length &&
    wanted.every((part, index) => part === asked[index])
  );
};

/** Why a request for the list of discovered items cannot be sent as it is, if it cannot. */
export const whyNotList = (
  service: Service,
  request: ApiRequest
): Said | undefined =>
  asksForList(service, request.path) && request.accept !== undefined
    ? say("api.list-json-only", { service: nameOf(service) })
    : undefined;

export const withheldFor = (service: Service, path: string): string[] => {
  const fields = withheldAt(service.api.withhold, path);
  const { discovered } = service.api;
  if (discovered === undefined || !asksForList(service, path)) {
    return fields;
  }
  const tokenField = discovered.token
    .split("/")
    .at(-1)
    ?.replaceAll("~1", "/")
    .replaceAll("~0", "~");
  return tokenField === undefined || tokenField === ""
    ? fields
    : [...fields, tokenField];
};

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

/**
 * How an answer is judged: on connect's own identity check ("identity-check": a key's check when it
 * is linked, a sign-in's, and the scheduled check), on the API's own JSON answer to a request a
 * caller made ("request"), or on what a caller fetched that is not the API's own JSON ("content":
 * an answer whose type is not JSON, or one asked for as bytes). A "confirmation" uses only HTTP status.
 */
export type JudgedAs =
  | "request"
  | "identity-check"
  | "confirmation"
  | "content";

/**
 * The status an answer stands for. An API that answers everything with 200 (Slack) says in the
 * body that the token was refused (401) or that the request failed (400). For a request as an
 * account (`from` "request", the default) any other status is what it is: a 4xx whose body names
 * the token refused stays that 4xx, so no request a caller chooses can make connect take an account
 * for signed out. A 2xx is read as the token refused only where the body is the API's own JSON:
 * never for "content", so a document, a file or a page a caller fetched cannot either. Only
 * connect's own identity check reads such a 4xx (Cloudflare's 403 saying "Invalid access token")
 * as a 401 too.
 */
export const statusOf = (
  service: Service,
  body: unknown,
  status: number,
  from: JudgedAs = "request"
): number => {
  // A confirmation endpoint speaks only through its HTTP status.
  if (from === "confirmation") {
    return status;
  }
  const success = status >= 200 && status < 300;
  const readsRefusal =
    success || (from === "identity-check" && status >= 400 && status < 500);
  if (!readsRefusal) {
    return status;
  }
  const { failed, token_refused: refused } = service.api;
  // From "content", only a 2xx's failure is read below.
  const said = refused === undefined ? undefined : valueAt(body, refused.field);
  // Booleans and numbers count as they read: ok: false matches "false".
  if (
    from !== "content" &&
    refused !== undefined &&
    (typeof said === "string" ||
      typeof said === "number" ||
      typeof said === "boolean") &&
    refused.values.includes(String(said))
  ) {
    return 401;
  }
  return success &&
    failed !== undefined &&
    valueAt(body, failed.field) === failed.equals
    ? 400
    : status;
};

/** A field of an answer by its name, or by a dotted path such as user.emailAddress. */
const valueAt = (body: unknown, path: string): unknown => {
  let value: unknown = body;
  for (const part of path.split(".")) {
    // Own properties only: errors.constructor.name names nothing the service wrote.
    value =
      Predicate.hasProperty(value, part) && Object.hasOwn(value, part)
        ? value[part]
        : undefined;
  }
  return value;
};

/** What an answer that could not be read fails with, as Effect names it. */
const UNREADABLE = new Set([
  "DecodeError",
  "EmptyBodyError",
  "StatusCodeError",
]);

/**
 * What kind of failure an exchange was, in connect's words: never its message, which names the
 * URL it was sent to (a redirect's included) and the transport's own text.
 */
export const kindOf = (failure: { readonly _tag: string }): Said => {
  if (failure._tag === "TimeoutError") {
    return kindSaid("timeout");
  }
  return HttpClientError.isHttpClientError(failure) &&
    UNREADABLE.has(failure.reason._tag)
    ? kindSaid("unreadable")
    : kindSaid("transport");
};

/** The same for a request that may have arrived, of which nobody can say that it did not. */
export const kindOfOpen = (failure: { readonly _tag: string }): Said => {
  const kind = kindOf(failure);
  return kind.text === kindSaid("transport").text
    ? kindSaid("broken-off")
    : kind;
};

const MOST_HOPS = 5;

// fetch follows redirects itself unless told not to, and would take the credential along.
export const manual = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.provideService(effect, FetchHttpClient.RequestInit, {
    redirect: "manual",
  });

/** Where an answer from `at` redirects to; undefined for one that is no redirect or says no address. */
const leadsTo = (
  at: URL,
  status: number,
  location: string | undefined
): URL | undefined =>
  REDIRECTS.has(status) &&
  location !== undefined &&
  URL.canParse(location, at.href)
    ? new URL(location, at)
    : undefined;

/** Whether an answer from `at` redirects out of `own`, or came after a redirect that did. */
const leaves = (
  own: string,
  {
    at,
    carried = true,
    status,
  }: {
    readonly at: URL;
    readonly carried?: boolean;
    readonly status: number;
  },
  location: string | undefined
) =>
  status >= 300 &&
  status < 400 &&
  location !== undefined &&
  !(
    carried &&
    URL.canParse(location, at.href) &&
    new URL(location, at).origin === own
  );

/**
 * What goes on of an answer. One that redirects out of the service goes on without its `location` and
 * `link`, and without its body, where services write the address again. `own` is the origin that was asked;
 * `from` says where the answer came from, with the status it came with.
 */
export const withoutWayOut = <A extends Pick<ApiResponse, "body" | "headers">>(
  own: string,
  from: Parameters<typeof leaves>[1],
  answer: A
) =>
  leaves(own, from, answer.headers.location)
    ? {
        ...answer,
        body: null,
        headers: Struct.omit(answer.headers, ["link", "location"]),
      }
    : answer;

const isHost = Schema.is(RedirectHost);

/**
 * What a caller is told of a redirect that was not followed: for `away` and `none` its path and query
 * within the service, and for `none` and a write the host of one that leads to another host, when that
 * is a name on the internet. The rest of such an address is not told (`withoutWayOut`).
 */
export const redirectTold = (
  service: Service,
  at: URL,
  { method, redirects }: Pick<ApiRequest, "method" | "redirects">,
  status: number,
  location: string | undefined
): Pick<ApiResponse, "redirect" | "redirect_host"> => {
  const next = leadsTo(at, status, location);
  const own = new URL(service.api.base_url);
  const isWithin = next?.origin === own.origin;
  const told =
    redirects === "away" || redirects === "none"
      ? { redirect: isWithin ? `${next.pathname}${next.search}` : null }
      : {};
  const isLeaving = next !== undefined && !isWithin;
  if (redirects !== "none" && !(isLeaving && method !== "GET")) {
    return told;
  }
  // The service's own host, over plain HTTP or at another port, is no other host to name.
  const isNamed =
    isLeaving &&
    next.hostname !== own.hostname &&
    publicHost(next.hostname) &&
    isHost(next.hostname);
  return { ...told, redirect_host: isNamed ? next.hostname : null };
};

/**
 * Whether a redirect is the answer: one that does not say what became of a write (http-redirects.ts);
 * one within the service for a caller with rules of its own (`redirects: "away"`); and one out of it,
 * unless the caller fetches a file. What is read, as JSON or text, comes from the service it was asked
 * of, and so does a write's answer.
 */
const staysHere = (
  { answer, method, redirects }: ApiRequest,
  within: boolean,
  status: number
) => {
  if (!isFollowed(status, method)) {
    return true;
  }
  return within
    ? redirects === "away"
    : method !== "GET" || answer !== "base64";
};

/**
 * Send a request, following redirects here rather than in fetch. A redirect within the
 * service's own origin is followed with the credential. One to anywhere else is followed for a file
 * alone, with nothing of the credential, as a pre-signed download link expects. A redirect to plain
 * HTTP is not followed.
 * With `redirects: "away"` one within the origin is the answer: its caller holds it to its own rules.
 * So is any but a 307 or 308 to a request that changes something, wherever it leads
 * (http-redirects.ts).
 */
const follow = Effect.fnUntraced(function* follow(
  client: HttpClient.HttpClient,
  service: Service,
  token: Redacted.Redacted,
  request: ApiRequest,
  first: HttpClientRequest.HttpClientRequest,
  leaving: Effect.Effect<void, RequestRefused | ServiceUnavailable>,
  /** The caller's own headers: a condition such as If-Match holds for the same request again. */
  said: Readonly<Record<string, string>>
) {
  const own = new URL(service.api.base_url).origin;
  // A declared service never reaches a near host, a redirect to one over HTTPS included.
  const declared = (yield* declaredFor(service.id)) !== undefined;
  const { loopback } = yield* Declared;
  const initial = yield* manual(client.execute(first));
  let response = initial;
  let at = new URL(first.url);
  // Once a redirect has left the service, nothing of the credential goes out again, even if a
  // later one points back: the foreign host could steer an authenticated request anywhere.
  let carried = true;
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
    const isWithin: boolean = carried && next.origin === own;
    if (staysHere(request, isWithin, response.status)) {
      break;
    }
    // A redirect never crosses between an answer holding key material and an ordinary one: the
    // door the request came through was chosen for its first path, so the redirect is the answer.
    if (crossesSecretDoor(service, at, next)) {
      break;
    }
    // Plain HTTP only between addresses on this machine, for a service that is there itself.
    if (
      next.protocol !== "https:" &&
      !(isLoopbackHttp(next.href) && isLoopbackHttp(service.api.base_url))
    ) {
      break;
    }
    if (declared && !publicAddress(next.href, loopback)) {
      break;
    }
    carried = isWithin;
    const plain = HttpClientRequest.make(request.method)(next).pipe(
      accepting(service, request)
    );
    const withCredential = carried
      ? plain.pipe(
          HttpClientRequest.setHeaders(service.api.headers ?? {}),
          HttpClientRequest.setHeaders(said),
          credential(service, token)
        )
      : plain;
    const sent = yield* withBody(withCredential, request);
    if (carried) {
      yield* leaving;
    }
    // Where a redirect led is the service's answer: a failure there says only that it was one.
    response = yield* manual(client.execute(sent)).pipe(
      Effect.mapError((failure) =>
        unavailable(
          service.id,
          say("api.redirect-not-answered", {
            kind: kindOf(failure),
            redirected: kindSaid("redirected"),
            service: nameOf(service),
          })
        )
      )
    );
    at = next;
  }
  return {
    at,
    carried,
    redirected: response !== initial,
    response,
  };
});

// UTF-16: a code point past the basic plane is written as two units, high then low.
const LAST_BASIC = 0xff_ff;
const PAST_BASIC = 0x1_00_00;
const SURROGATE_SPAN = 0x4_00;
const HIGH_SURROGATE = 0xd8_00;
const LOW_SURROGATE = 0xdc_00;

/**
 * Each character past ASCII as JSON \\u escapes, one per UTF-16 unit (a pair for one past the
 * basic plane), its hex in capitals when `upper`.
 */
const escapedPastAscii = (json: string, upper: boolean) =>
  json.replaceAll(/[\u{80}-\u{10FFFF}]/gv, (char) => {
    const point = char.codePointAt(0) ?? 0;
    const units =
      point > LAST_BASIC
        ? [
            HIGH_SURROGATE + Math.floor((point - PAST_BASIC) / SURROGATE_SPAN),
            LOW_SURROGATE + ((point - PAST_BASIC) % SURROGATE_SPAN),
          ]
        : [point];
    return units
      .map((unit) => {
        const hex = unit.toString(16).padStart(4, "0");
        return `\\u${upper ? hex.toUpperCase() : hex}`;
      })
      .join("");
  });

/**
 * A value as a JSON string may write it, without its quotes: as JSON.stringify does, with every
 * character past ASCII escaped (either case of hex), and with / escaped.
 */
const jsonForms = (value: string): readonly string[] => {
  const plain = JSON.stringify(value).slice(1, -1);
  return [
    plain,
    escapedPastAscii(plain, false),
    escapedPastAscii(plain, true),
    plain.replaceAll("/", "\\/"),
  ];
};

/**
 * Every way an answer may hold `value`: as it is, URL-encoded, form-encoded, and as a JSON string
 * writes it. Longest first, so a form that holds another is blanked whole.
 */
const formsOf = (value: string): readonly string[] =>
  [
    ...new Set([
      value,
      encodeURIComponent(value),
      new URLSearchParams({ v: value }).toString().slice(2),
      ...jsonForms(value),
    ]),
  ].toSorted((a, b) => b.length - a.length);

/** Each form blanked in the bytes, on latin1 so a file holds it as much as text. */
const blanked = (bytes: Buffer, forms: readonly string[]): Buffer => {
  const latin = forms.map((form) =>
    Buffer.from(form, "utf-8").toString("latin1")
  );
  const text = bytes.toString("latin1");
  if (!latin.some((form) => text.includes(form))) {
    return bytes;
  }
  let scrubbed = text;
  for (const form of latin) {
    scrubbed = scrubbed.replaceAll(form, "[withheld]");
  }
  return Buffer.from(scrubbed, "latin1");
};

/**
 * What basic auth makes of user:key for its header, in every form formsOf names, and with the + as
 * some JSON writers escape it: as base64 and as base64url, each with and without the = at its end.
 * Longest first, so no = stays behind a blank.
 */
const basicForms = (pair: string): readonly string[] => {
  const header = Buffer.from(pair, "utf-8").toString("base64");
  return [header, header.replaceAll("+", "-").replaceAll("/", "_")]
    .flatMap((form) => [form, form.replaceAll("=", "")])
    .flatMap((form) => [
      ...formsOf(form),
      form.replaceAll("+", String.raw`\u002b`),
      form.replaceAll("+", String.raw`\u002B`),
    ])
    .toSorted((a, b) => b.length - a.length);
};

/**
 * An answer with the credential blanked out wherever the service echoed it, in any form formsOf
 * names, and a user:key pair as its header carries it too (basicForms). Done on the bytes, so it
 * holds for a file as much as for text: latin1 maps every byte to one character and back.
 */
const scrubBytes = (bytes: Buffer, token: Redacted.Redacted): Buffer => {
  const value = Redacted.value(token);
  // For basic auth the token is user:key; the key alone is a credential too.
  const parts = [value, value.slice(value.indexOf(":") + 1)].filter(
    // Too short to be told from ordinary bytes; no real credential is.
    (part) => part.length >= 8
  );
  const header = value.includes(":") ? basicForms(value) : [];
  return blanked(bytes, [...header, ...parts.flatMap(formsOf)]);
};

/**
 * Every one of these credentials blanked, each as scrubBytes blanks one, and every input a person
 * gave, and a user that is a secret, blanked whatever its length: a short password is still theirs.
 * An empty one holds nothing.
 */
export const scrubAll = (
  bytes: Buffer,
  secrets: readonly Redacted.Redacted[],
  inputs: readonly Redacted.Redacted[] = []
): Buffer => {
  let scrubbed = bytes;
  for (const secret of secrets) {
    scrubbed = scrubBytes(scrubbed, secret);
  }
  for (const input of inputs) {
    const value = Redacted.value(input);
    if (value !== "") {
      scrubbed = blanked(scrubbed, formsOf(value));
    }
  }
  return scrubbed;
};

// A content type that says JSON (application/json, anything +json) or a page (HTML, XHTML).
const JSON_OR_PAGE =
  /^(?:application\/(?:[\w.+-]*\+)?json|text\/html|application\/xhtml\+xml)\b/iu;
// JSON's first character after any byte order mark and space: an object or a list.
const JSON_START = /^\u{FEFF}?\s*[[{]/u;

/**
 * Whether an answer was meant as JSON or a page: its content type says so, or it begins as JSON
 * does, whatever its type says. Logs, raw files, archives, images and other downloads were not.
 */
const meantAsJsonOrPage = (text: string, type: string | null) =>
  JSON_OR_PAGE.test(type?.trim() ?? "") || JSON_START.test(text);

/**
 * What stands in for an answer meant as JSON or a page that is not JSON, where its endpoint
 * withholds a field.
 */
export const UNREAD_NOTE =
  "an answer that could not be read, so nothing of it is passed on";

/** What a call ends in when its answer is `untrusted`: nothing of it goes on. */
export const untrustedAnswer = (service: Service) =>
  unavailable(service.id, say("api.untrusted", { service: nameOf(service) }));

/** What answerOf makes of an answer. */
interface Answered {
  /** What the caller gets in place of the body. */
  readonly body: unknown;
  /** What a refusal in the body is judged on (statusOf). */
  readonly judged: unknown;
  /** The bytes to send back in place of the service's own, when they are not to go back. */
  readonly rewritten?: Buffer;
  /** The answer is not to be read: nothing of it goes on. */
  readonly untrusted?: true;
}

/**
 * What an answer says, whatever it was asked for as. JSON is parsed and has the fields the
 * service names withheld; where anything is withheld, the bytes written from the parsed answer
 * go in place of the originals, so a download cannot get around it. JSON whose field names connect cannot trust
 * (answer-json.ts) is `untrusted`, and its caller passes nothing of it on.
 */
export const answerOf = (
  service: Service,
  paths: readonly string[],
  bytes: Buffer,
  type: string | null,
  trusted?: boolean
): Answered => {
  const text = bytes.toString("utf-8");
  // An empty body holds nothing to withhold or read: it goes back as none.
  if (text === "") {
    return { body: null, judged: null };
  }
  // What the asked endpoint withholds, and the one a redirect within the service ended at.
  const fields = [
    ...new Set(paths.flatMap((path) => withheldFor(service, path))),
  ];
  // The list of discovered items holds their tokens: only JSON is passed on from it.
  const listing = paths.some((path) => asksForList(service, path));
  // JSON is read as JSON whatever type the service gave it, so a withheld field or a refusal in
  // the body is seen even under text/plain; text where nothing is withheld stays text.
  const read = readAnswerJson(text, trusted);
  if ("unread" in read) {
    if (read.unread === "untrusted") {
      return { body: null, judged: null, untrusted: true };
    }
    if (fields.length === 0 || (!listing && !meantAsJsonOrPage(text, type))) {
      return { body: text, judged: text };
    }
    // Where something is withheld, an answer meant as JSON or a page that is not JSON (truncated
    // JSON, an error page) cannot be searched with certainty for what to withhold, so nothing of
    // it goes on: a note and the body's length stand in its place, the service's status and
    // content type beside them.
    const unread = { bytes: bytes.length, note: UNREAD_NOTE };
    return {
      body: unread,
      judged: unread,
      rewritten: Buffer.from(JSON.stringify(unread), "utf-8"),
    };
  }
  const { json } = read;
  if (fields.length === 0) {
    return {
      body: type?.includes("json") === true ? json : text,
      judged: json,
    };
  }
  // Where something is withheld, what goes back is always written from the parsed value, never
  // the service's own bytes: those may hold a field twice, the first copy unwithheld, or a byte
  // order mark, and a comparison of the parsed values would not see either.
  const kept = withhold(json, fields);
  return {
    body: kept,
    judged: kept,
    rewritten: Buffer.from(JSON.stringify(kept), "utf-8"),
  };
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
    return Effect.fail(requestRefused(say("api.body-and-bytes")));
  }
  return Effect.succeed(
    HttpClientRequest.bodyUint8Array(
      base,
      Buffer.from(request.body_base64, "base64"),
      request.content_type
    )
  );
};

/** The protocol headers a request carries, or a refusal naming the first one not declared. */
export const protocolHeaders = (
  service: Service,
  request: ApiRequest
): Effect.Effect<Readonly<Record<string, string>>, RequestRefused> => {
  const sent = sentHeaders(service, request.headers);
  return sent.ok
    ? Effect.succeed(sent.headers)
    : Effect.fail(
        // The header's name is the caller's, so it is not repeated.
        requestRefused(
          say("api.header-not-taken", { service: nameOf(service) })
        )
      );
};

const EVERY_NAME = [/^/u];
const HTTP_PORT = 80;
const HTTPS_PORT = 443;
// Connect sends only to HTTPS, or to plain HTTP on this machine.
const defaultPort = (url: URL) =>
  url.protocol === "http:" ? HTTP_PORT : HTTPS_PORT;

/**
 * Where a request goes: an address its description declares (`declared`), or one a service's
 * answer listed (`listed`), as a discovered target's is. A listed address is the service's choice,
 * so no span records it.
 */
export type Destination = "declared" | "listed";

/**
 * A templated request's exchange, traced as Effect's HTTP client traces one but naming the
 * template: Effect's own client span, which would record the filled-in path, is off for it, and
 * this span records `url.template`, and `url.path` and `url.full` with the template in place of
 * the path and every query value redacted. Effect does the same for an `HttpApiClient` endpoint,
 * through a path redaction it keeps internal. A request to a listed address is traced without it.
 */
const traceTemplated = <A extends ApiResponse, E, R>(
  request: ApiRequest,
  url: URL,
  destination: Destination,
  exchange: Effect.Effect<A, E, R>
): Effect.Effect<A, E, R> => {
  const template = shownTemplate(request.path);
  if (destination === "listed") {
    return traceWithoutUrl(request.method, template, exchange);
  }
  const query = UrlParams.redactUrl(url.search, EVERY_NAME).slice(1);
  const always = {
    "http.request.method": request.method,
    "server.address": url.hostname,
    "server.port": url.port === "" ? defaultPort(url) : Number(url.port),
    "url.full": `${url.origin}${template}${query === "" ? "" : `?${query}`}`,
    "url.path": template,
    "url.scheme": url.protocol.slice(0, -1),
    "url.template": template,
  };
  const attributes = query === "" ? always : { ...always, "url.query": query };
  return exchange.pipe(
    Effect.tap((response) =>
      Effect.annotateCurrentSpan(statusAttributes(response.status))
    ),
    Effect.provideService(HttpClient.TracerDisabledWhen, () => true),
    Effect.withSpan(`${request.method} ${template}`, {
      attributes,
      kind: "client",
    })
  );
};

/**
 * An answer's body, read as it arrives, counted after decompression, and given up the moment it
 * is too much: a service that sends more than it announced, or announces nothing, is stopped all
 * the same.
 */
export const readCapped = Effect.fnUntraced(function* readCapped(
  response: Pick<HttpClientResponse.HttpClientResponse, "stream">,
  most: number,
  tooLarge: (bytes: number) => AnswerTooLarge
) {
  const chunks: Uint8Array[] = [];
  let size = 0;
  // An answer with no body at all (a delete's 204, a 304) is zero bytes: Effect refuses to
  // make a stream of it, which is not the service failing.
  yield* response.stream.pipe(
    Stream.runForEach((chunk) => {
      size += chunk.byteLength;
      chunks.push(chunk);
      return size > most ? Effect.fail(tooLarge(size)) : Effect.void;
    }),
    Effect.catchIf(
      (failure) =>
        failure._tag === "HttpClientError" &&
        failure.reason._tag === "EmptyBodyError",
      () => Effect.void
    )
  );
  return Buffer.concat(chunks);
});

// A content type that says JSON: application/json, or a type of its own ending in +json.
const JSON_TYPE = /^application\/(?:[\w.+-]*\+)?json(?:;|$)/u;

/**
 * Whether an answer is the API's own JSON: its content type says JSON and the caller did not ask
 * for it as bytes, as a download is.
 */
export const judgeRequest = (
  request: ApiRequest,
  type: string | null
): JudgedAs =>
  request.answer !== "base64" && JSON_TYPE.test(type ?? "")
    ? "request"
    : "content";

type KeyCheck = NonNullable<Service["api"]["key_check"]>;

/** Match a string, including in any one item of a list such as error.details[].reason. */
const matchesField = (
  answer: Answered,
  rule: NonNullable<KeyCheck["accepted"]>
) => {
  const at = rule.field.indexOf("[].");
  if (at === -1) {
    const value = valueAt(answer.judged, rule.field);
    return Predicate.isString(value) && rule.values.includes(value);
  }
  const items = valueAt(answer.judged, rule.field.slice(0, at));
  const path = rule.field.slice(at + 3);
  return (
    Array.isArray(items) &&
    items.some((item) => {
      const value = valueAt(item, path);
      return Predicate.isString(value) && rule.values.includes(value);
    })
  );
};

const refusesKey = (
  check: KeyCheck,
  raw: number,
  from: JudgedAs,
  answer: Answered
) => {
  const clientError = raw >= 400 && raw < 500;
  return (
    check.refused?.some((rule) =>
      Predicate.isNumber(rule)
        ? clientError && raw === rule
        : (from === "request" || from === "identity-check") &&
          (clientError || (raw >= 200 && raw < 300)) &&
          matchesField(answer, rule) &&
          (rule.when === undefined || matchesField(answer, rule.when))
    ) === true
  );
};

/** Only a direct answer from a declared endpoint can vouch for this key. */
const checkKey = (
  service: Service,
  path: string,
  raw: number,
  status: number,
  from: JudgedAs,
  answer: Answered
): Pick<SentAnswer, "keyCheck"> => {
  const check = service.api.key_check;
  if (
    service.auth.type !== "api_key" ||
    check === undefined ||
    !(check.paths.includes(path) || path === service.api.check?.path)
  ) {
    return {};
  }
  // Only a declared key-specific refusal: a generic token_refused body stays a 401 like any other.
  if (refusesKey(check, raw, from, answer)) {
    return { keyCheck: "refused" };
  }
  if (check.accepted !== undefined && !matchesField(answer, check.accepted)) {
    return {};
  }
  return from === "request" && status >= 200 && status < 300
    ? { keyCheck: "accepted" }
    : {};
};

/**
 * Whether a caller's request went through: a 2xx, and, from a service that answers failures with
 * 200, with what its description accepts. Read from the answer as it came, also where the caller
 * takes its bytes.
 */
const requestWorked = (
  service: Service,
  from: "request" | "identity-check" | "confirmation",
  status: number,
  read: Answered
): Pick<SentAnswer, "worked"> => {
  const { check, key_check: keyCheck } = service.api;
  return from === "request" &&
    status >= 200 &&
    status < 300 &&
    keyCheck?.accepted === undefined &&
    // What a check that is refused on purpose accepts says nothing of an ordinary answer.
    (check?.accepted === undefined ||
      check.status !== undefined ||
      saysOk(check.accepted, read))
    ? { worked: true }
    : {};
};

/**
 * Where an answer redirects to, for a caller that is told. It is read
 * from the header as it is passed on, so nothing blanked there comes back here. Once a redirect
 * has left the service, one back into it is no longer the service's own word.
 */
const toldWithin = (
  request: ApiRequest,
  carried: boolean,
  told: () => Pick<ApiResponse, "redirect" | "redirect_host">
): Pick<ApiResponse, "redirect" | "redirect_host"> => {
  if (carried) {
    return told();
  }
  return request.redirects === "away" ? { redirect: null } : {};
};

/**
 * What the caller gets as the body: what was read, or the bytes, a file's but for the credential.
 * `blanked` whenever those are not the bytes that `came`, once any Content-Encoding was undone.
 */
export const bodyOf = (
  request: ApiRequest,
  read: Answered,
  { bytes, came }: { readonly bytes: Buffer; readonly came: Buffer },
  { isFile, status }: { readonly isFile: boolean; readonly status: number }
): Pick<SentAnswer, "blanked" | "body"> => {
  if (request.answer !== "base64") {
    return { body: read.body };
  }
  // A refusal is no file, whatever says so: the service's status, or its body.
  const isWhole = isFile && isSuccess(status);
  const handedOn = isWhole ? bytes : (read.rewritten ?? bytes);
  const body = handedOn.toString("base64");
  return handedOn.equals(came) ? { body } : { blanked: true, body };
};

/** A 429 is kept as soon as its headers are there, whatever becomes of its body. */
const tellRefused = (
  limits: LimitObserver | undefined,
  status: number,
  retryAfter: string | undefined
) =>
  status === 429 && limits !== undefined
    ? limits.refused(retryAfter)
    : Effect.void;

/**
 * What an answer says is left. Another address's answer says nothing of the account's limits: one a
 * redirect ended at, or the one that says who is signed in, where that is not the API's own.
 */
const tellAnswered = (
  limits: LimitObserver | undefined,
  own: boolean,
  answer: LimitAnswer
) =>
  own && limits?.answered !== undefined ? limits.answered(answer) : Effect.void;

/** Send one request with the given token. Any HTTP status is an answer; only transport fails. */
export const send = Effect.fn("connect.send")(function* send(
  service: Service,
  token: Redacted.Redacted,
  request: ApiRequest,
  /** Secrets filled into the request beside the token: blanked in the answer, and no redirect. */
  filled: readonly Redacted.Redacted[] = [],
  /** Whether a redirect is followed: never with secrets filled in, and never where told not to. */
  redirects: boolean = filled.length === 0,
  /** Whether the address is the description's, or one a service's answer listed. */
  destination: Destination = "declared",
  /**
   * How the answer is judged (statusOf), on the body as it was read, JSON whatever its content
   * type: "request" for a caller, "identity-check" for Connect, "confirmation" for HTTP status alone.
   */
  from: "request" | "identity-check" | "confirmation" = "request",
  limits?: LimitObserver,
  /** What has to happen right before the request leaves, or stops it: nothing was sent then. */
  leaving: Effect.Effect<
    void,
    RequestRefused | ServiceUnavailable
  > = Effect.void
) {
  const secrets = [token];
  const blank = [...filled, ...secretUser(service, token)];
  const client = yield* HttpClient.HttpClient;
  const url = yield* urlOf(service, request);
  const sent = yield* protocolHeaders(service, request);
  const base = HttpClientRequest.make(request.method)(url).pipe(
    HttpClientRequest.setHeaders(service.api.headers ?? {}),
    HttpClientRequest.setHeaders(sent),
    credential(service, token),
    accepting(service, request)
  );
  const outgoing = yield* withBody(base, request);
  const { most_answer_megabytes: megabytes } = yield* settings.get;
  const most = Math.floor(megabytes * 1024 * 1024);
  const tooLarge = (bytes: number) =>
    new AnswerTooLarge({ bytes, most, service: service.id });
  // Withheld fields are matched on the path as given, or, for a template, on the URL it made.
  const sentPath = request.params === undefined ? request.path : url.pathname;
  // A failure's message names the URL it was sent to, a redirect's included: only the service
  // and the kind of failure are said, never an origin, a method, a path, a query or the
  // transport's text. connect's own failures are said again from the phrase they carry.
  const shown = (
    failure: { readonly _tag: string },
    kind: (failure: { readonly _tag: string }) => Said
  ): Said =>
    failure._tag === "ServiceUnavailable" || failure._tag === "RequestRefused"
      ? fromSaid(failure)
      : say("api.not-answered", {
          kind: kind(failure),
          service: nameOf(service),
        });
  const failed = (failure: { readonly _tag: string }) => {
    if (asksForChange(request) && !neverLeft(failure)) {
      return maybeMade(service.id, shown(failure, kindOfOpen));
    }
    return (reachedNobody(failure) ? notSent : unavailable)(
      service.id,
      offline(failure) ? say("check.offline") : shown(failure, kindOf)
    );
  };
  const exchanged = Effect.gen(function* exchange() {
    // Identity checks, requests carrying a person's input and those of a caller that wants no
    // redirect followed stop at the first response.
    const { at, carried, redirected, response } =
      redirects && from === "request" && request.redirects !== "none"
        ? yield* follow(
            client,
            service,
            token,
            request,
            outgoing,
            leaving,
            sent
          )
        : {
            at: url,
            carried: true,
            redirected: false,
            response: yield* manual(client.execute(outgoing)),
          };
    // Only a direct answer can speak for the account. Compare the URL as sent, including
    // any query parameters the credential added, without putting it in the failure.
    const direct =
      !redirected &&
      response.url ===
        Option.getOrUndefined(HttpClientRequest.toUrl(outgoing))?.href;
    if (from !== "request" && !direct) {
      return yield* untrustedAnswer(service);
    }
    const headers = passedOn(service, response.headers, secrets, blank);
    const within = toldWithin(request, carried, () =>
      redirectTold(service, at, request, response.status, headers.location)
    );
    yield* tellRefused(limits, response.status, headers["retry-after"]);
    const type = contentTypeOf(response.headers["content-type"]);
    // A size the service announces is refused before anything is read.
    const announced = Number(response.headers["content-length"] ?? Number.NaN);
    if (announced > most) {
      return yield* tooLarge(announced);
    }
    const came = yield* readCapped(response, most, tooLarge);
    const bytes = scrubAll(came, secrets, blank);
    const read = answerOf(
      service,
      [sentPath, `${at.pathname}${at.search}`],
      bytes,
      type,
      Option.getOrUndefined(yield* AnswerNamesTrusted)
    );
    // A file the description names goes on as it came, unless a redirect within the service ended
    // somewhere it does not name.
    const isFile = answersFile(service, request, {
      ended: at,
      isPlain: from === "request" && filled.length === 0,
      sent: url,
      status: response.status,
      untrusted: read.untrusted === true,
    });
    if (!isFile && read.untrusted === true) {
      return yield* untrustedAnswer(service);
    }
    // What a caller fetched that is not the API's own JSON is never read as the token refused.
    const judgedAs = from === "request" ? judgeRequest(request, type) : from;
    const status = statusOf(service, read.judged, response.status, judgedAs);
    const own = url.origin === new URL(service.api.base_url).origin;
    yield* tellAnswered(limits, direct && own, {
      body: read.judged,
      headers: response.headers,
      path: request.path,
      status,
    });
    // Only the identity check also needs to distinguish a plain HTTP 401 for the link message.
    const refusedInBody =
      status === 401 &&
      (from === "identity-check"
        ? statusOf(service, read.judged, 400, from) === 401
        : response.status !== 401);
    const evidence = direct
      ? {
          ...checkKey(
            service,
            request.path,
            response.status,
            status,
            judgedAs,
            read
          ),
          ...requestWorked(service, from, status, read),
        }
      : {};
    const answer = {
      ...bodyOf(request, read, { bytes, came }, { isFile, status }),
      content_type: type,
      headers,
      // Only a direct answer, which a redirect never is, speaks for the credential.
      credentialed: direct,
      ...evidence,
      ...within,
      status,
    } satisfies SentAnswer;
    const judged: SentAnswer & { readonly credentialed: boolean } =
      refusedInBody ? { ...answer, refusedInBody } : answer;
    return withoutWayOut(
      url.origin,
      { at, carried, status: response.status },
      judged
    );
  }).pipe(
    Effect.timeout(TIMEOUT),
    Effect.catchIf(
      (failure) => failure._tag !== "AnswerTooLarge",
      (failure) => Effect.fail(failed(failure))
    )
  );
  yield* leaving;
  // Effect's own client span is never used here: it would record a plain path, which may hold a
  // person's words, and the address and path of every redirect followed.
  return yield* request.params === undefined
    ? traceWithoutUrl(request.method, undefined, exchanged)
    : traceTemplated(request, url, destination, exchanged);
});

/**
 * A request that went through with the account's credential. For a key, at a path its description
 * names, it is a sign the key works, recorded once a day (keyWorked). Any other says nothing new of
 * an account in order: it takes back what its service said against one that is not, and shows that a
 * sign-in nothing proved yet works. It never shows that of a key, which a public address ignores:
 * one that never worked stays as it is, a refusal noted of it included.
 */
const workedOnce = (
  service: Service,
  record: AccountRecord,
  request: ApiRequest,
  response: SentAnswer
) =>
  response.keyCheck === "accepted" ||
  (response.worked === true &&
    request.media === undefined &&
    (heedsUse(record, service) || wasRefusedLately(record)))
    ? keyWorked(
        service,
        record,
        response.keyCheck === "accepted" || service.auth.type !== "api_key"
      )
    : Effect.void;

/**
 * What the service's own identity address, asked with the same credential, makes of a refusal: a 401
 * there confirms it, a 2xx says the credential works, and anything else, or no answer, leaves open
 * which of the two was refused.
 */
const confirmedBy = (
  service: Service,
  check: SentAnswer | undefined,
  keyRefused: boolean,
  response: SentAnswer
) => {
  const confirmed = check?.status === 401 || check?.keyCheck === "refused";
  // A key's own check is judged as one. Who is signed in answers in a form of its own.
  const works =
    check !== undefined &&
    (service.auth.type === "api_key"
      ? wentThrough(service, check)
      : check.status >= 200 && check.status < 300);
  return {
    keyRefused: keyRefused && confirmed,
    refused: confirmed,
    response:
      confirmed || works
        ? response
        : { ...response, unconfirmed: true as const },
  };
};

/** ID token services can confirm a direct HTTP 401 without using the reply for identity. */
const confirmationRequest = (
  service: Service,
  request: ApiRequest,
  response: SentAnswer
): ApiRequest | undefined => {
  if (service.identity?.from !== "id_token") {
    // A key has nothing to renew, so one request's 401 would end it: its own check is asked first,
    // where that is free. A refusal its description names as the key's own needs no second word.
    const byCheck =
      service.auth.type === "api_key" &&
      response.keyCheck !== "refused" &&
      // That very call says the same again.
      request.path !== service.api.check?.path &&
      !costsToProve(service);
    return byCheck ? provingRequest(service) : identityRequest(service);
  }
  const url = service.identity.confirm_url;
  return url === undefined || response.refusedInBody === true
    ? undefined
    : { method: "GET", path: "/", url };
};

/** What an account's record says after the first 401 to a request, until its suite's check says more. */
const refusedOnce = (service: Service) =>
  sayingOf(
    say("check.answered", { answer: statusSaid(401), service: nameOf(service) })
  );

/**
 * Asks the free check of an account's suite whether its key is known, before a refusal elsewhere ends
 * it, and answers whether that ended it. check.ts, which makes every check and imports this file,
 * hands it over as it loads; without it nobody confirms a refusal, and the key stays.
 */
type AskSuite = (
  record: AccountRecord
) => Effect.Effect<
  boolean,
  never,
  | AccountsEnv
  | Credentials
  | HttpClient.HttpClient
  | TokenStore
  | Effect.Services<typeof settings.get>
>;
let askSuite: AskSuite | undefined;
export const asksSuiteWith = (ask: AskSuite) => {
  askSuite = ask;
};

/**
 * Whether a plain 401 to a request with a key is one no among others: its service has no identity
 * address and no check of its own to ask, so one that passes looks as one that lasts.
 */
const canPass = (service: Service) =>
  service.auth.type === "api_key" && provingRequest(service) === undefined;

/**
 * Notes such a 401, and answers whether it ended the key, as its first use or as a second no. Only a
 * second one counts, minutes after the first (nextNo) with nothing that worked in between, and where
 * a check of its suite is free, only what that check says there and then ends the key. Not on a key's
 * first use, at a path that would have shown it to work: that one counts at once, as when a key is
 * given. All of it is judged on the record as it is stored now: another request may have shown
 * meanwhile that the key works.
 */
const saidNoTo = Effect.fnUntraced(function* saidNoTo(
  service: Service,
  record: AccountRecord,
  request: ApiRequest
) {
  const at = yield* now;
  const members = yield* membersOf(record.service);
  const checked = Option.getOrElse(
    pickService(bestToProve(members), record),
    () => service
  );
  const looked = service.api.key_check?.paths.includes(request.path) === true;
  const judge = (stored: AccountRecord) => {
    const no = nextNo(stored.first_no, "credential", at, service);
    const firstUse = looked && neverShown(stored);
    return { ...no, counts: no.counts || firstUse, firstUse };
  };
  const free = canProve(checked) && !costsToProve(checked);
  let counts = false;
  let firstUse = false;
  yield* modifyAccount(record, (stored) => {
    counts = false;
    if (
      stored.status !== "connected" ||
      !sameAccount(stored, record) ||
      !sameKey(stored, record) ||
      credentialOf(stored) !== credentialOf(record)
    ) {
      return Option.none();
    }
    const no = judge(stored);
    const { first, second } = no;
    ({ counts, firstUse } = no);
    noteRefusal(stored);
    if (counts || Equal.equals(first, stored.first_no)) {
      return Option.none();
    }
    const noted: Types.Mutable<AccountRecord> = {
      ...stored,
      ...proofKept(stored, checked),
      first_no: first,
    };
    // Said on its row only where a check follows by itself and takes it back: nothing else would.
    if (free) {
      // What stands against it already is not taken back by a no that may pass.
      if (!isRed(stored)) {
        noted.last_error = refusedOnce(service);
      }
      noted.check_retry = {
        attempts: 1,
        early: true,
        next: second,
        store: false,
      };
    }
    return Option.some(noted);
  });
  // A request that worked while this was written found nothing to take back, and forgot it.
  noteRefusal(record);
  if (!counts) {
    return "kept" as const;
  }
  if (free && !firstUse) {
    const ended = askSuite === undefined ? false : yield* askSuite(record);
    return ended ? ("ended" as const) : ("kept" as const);
  }
  // Ended here and not by whoever is told, since only here is it known what would take it back: a
  // request that worked since the refusal was judged keeps the key.
  let worked = false;
  yield* needsSignIn(
    record,
    service.name,
    say(
      firstUse
        ? "credentials.key-refused-first-use"
        : "credentials.key-refused",
      { service: nameOf(service) }
    ),
    undefined,
    (stored) => {
      worked = !judge(stored).counts;
      return !worked && sameKey(stored, record);
    }
  );
  if (worked) {
    return "kept" as const;
  }
  return firstUse ? ("first_use" as const) : ("ended" as const);
});

/** The description with an Amazon device sign-in's store in place of api.base_url, when one is named. */
const atStore = (service: Service, store: string | undefined): Service =>
  store === undefined
    ? service
    : { ...service, api: { ...service.api, base_url: store } };

/**
 * Send a request as an account. Where the service has an identity endpoint, confirm a refusal there.
 * A second such refusal on the renewed token means the sign-in itself is gone.
 */
export const sendAs = Effect.fn("connect.sendAs")(function* sendAs(
  given: Service,
  record: AccountRecord,
  request: ApiRequest,
  /**
   * For an Amazon device sign-in: the store's origin the request goes to, one its list holds, in
   * place of api.base_url. The token is still the account's, renewed where it signed in.
   */
  store?: string,
  /** Credentials to blank from the answer beside the token: the list's item tokens. */
  blank: readonly Redacted.Redacted[] = [],
  /**
   * Whether a redirect is followed when nothing is blanked: never for a service that lists
   * discovered items, whose answer is only what its worker declared, a redirect's included.
   */
  redirects?: boolean,
  /**
   * How the answer is judged (statusOf): "request" for a request a caller makes, where a 4xx stays
   * that 4xx; "identity-check" for connect's own scheduled check, where a 4xx whose body names the
   * token refused is a 401, renewed once and then broken as any 401 is.
   */
  from: "request" | "identity-check" = "request",
  /**
   * The caller named this one account and its host (exact-account.ts): the sign-in must say it is
   * the account's, each time it is read, nothing goes to another host, and no trace names the host.
   */
  exact?: boolean
) {
  const service = withClientId(given, record.client_id);
  const credentials = yield* Credentials;
  const { media } = request;
  // A media origin is only ever one the description lists, judged again here before any token is
  // read; the origin is the caller's until it matches, so it is not repeated.
  if (media !== undefined && !allowsMediaOrigin(service, media.origin)) {
    return yield* requestRefused(
      say("media.no-such-origin", { service: nameOf(service) })
    );
  }
  // Where the request goes and the credential with it: a media origin, the store, else the
  // service's own address.
  const target =
    media === undefined
      ? atStore(service, store)
      : atMediaOrigin(service, media.origin);
  // The person's inputs the body names, filled in here or refused before anything is sent. A
  // request to a media origin carries none and captures nothing: it fetches bytes.
  const filled =
    media === undefined
      ? yield* fillInputs(service, record, request)
      : { once: [], request, secrets: [] };
  const answered = (response: ApiResponse) =>
    media === undefined
      ? afterAnswer(service, record, request.path, response).pipe(
          Effect.map((body) => ({ ...response, body }))
        )
      : Effect.succeed(response);
  // An exact account's address is no more recorded than a listed one.
  const destination: Destination = exact === true ? "listed" : "declared";
  const token = yield* credentials.token(service, record, undefined, exact);
  // Item tokens to blank ride with the person's inputs: blanked whatever their length, and with
  // them no redirect is followed. Nor from a media origin: its redirect is the answer.
  const secrets = [...filled.secrets, ...blank];
  const following =
    (redirects ?? true) && secrets.length === 0 && media === undefined;
  // One decision for every refusal: a 401 that carried the credential, or a declared key check's
  // refusal of this key. Where the service has an identity endpoint, only that endpoint refusing
  // the very same credential confirms it; a healthy or unreadable answer there leaves the account
  // as it was and hands the caller the original refusal.
  // A media origin is another address, which counts apart.
  const limits = yield* limitObserver(
    record,
    service,
    media === undefined && store === undefined
  );
  // Once for the request, though a renewed credential sends it again.
  const env = yield* Effect.context<AccountsEnv | TokenStore>();
  const once = yield* Effect.cached(
    takeOnce(service, record, filled.once).pipe(Effect.provide(env))
  );
  // A retry or a redirect takes no input twice, but checks the choice each time.
  const checkWay = beforeUse(record).pipe(Effect.provide(env));
  const leaving = once.pipe(Effect.andThen(checkWay));
  const attempt = Effect.fnUntraced(function* attempt(used: Redacted.Redacted) {
    const response = yield* send(
      target,
      used,
      filled.request,
      secrets,
      following,
      destination,
      from,
      limits,
      leaving
    );
    const keyRefused = response.keyCheck === "refused";
    const tokenRefused = response.status === 401 && response.credentialed;
    if (!(keyRefused || tokenRefused)) {
      return { keyRefused: false, refused: false, response };
    }
    const asked = confirmationRequest(service, request, response);
    // Connect's own request speaks for itself, except where only another address of the service
    // can tell a refused token from an API that refuses for a reason of its own (confirm_url).
    if (
      from === "identity-check" &&
      (service.identity?.from !== "id_token" || asked === undefined)
    ) {
      return { keyRefused, refused: true, response };
    }
    // A caller's path can echo its input. Only the account's own identity request, with
    // the very same token, can confirm this refusal before a renewal or a sign-in ends.
    if (asked === undefined) {
      // Some sign-ins (Amazon devices, Identity Center, Maps keys) have no identity endpoint:
      // a declared key-specific refusal speaks, and a plain 401 does, but not a refusal read
      // from a body alone. Where a 401 may pass, only its second does.
      if (!keyRefused && response.refusedInBody !== true && canPass(service)) {
        const became = yield* saidNoTo(service, record, request);
        return {
          // Said as any refused key's, and not asked for again: only a first use has its own words.
          keyRefused: became === "ended",
          refused: became !== "kept",
          response,
        };
      }
      return {
        keyRefused,
        refused: keyRefused || !response.refusedInBody,
        response,
      };
    }
    const asksAt = identityOrigin(service);
    const elsewhere =
      exact === true &&
      asksAt !== undefined &&
      asksAt !== new URL(target.api.base_url).origin;
    if (elsewhere || !identityBound(service, record)) {
      return { keyRefused: false, refused: false, response };
    }
    const check = yield* send(
      service,
      used,
      asked,
      undefined,
      undefined,
      destination,
      service.identity?.from === "id_token" ? "confirmation" : "identity-check",
      limits,
      checkWay
    ).pipe(
      // Swallowed on purpose: a failed identity check cannot confirm a refusal. The caller still gets the original response.
      Effect.option
    );
    return confirmedBy(
      service,
      Option.getOrUndefined(check),
      keyRefused,
      response
    );
  });
  const brokenAs = Effect.fnUntraced(function* brokenAs(key: boolean) {
    const reason = key
      ? say("credentials.key-refused", { service: nameOf(service) })
      : say("api.renewed-refused", { service: nameOf(service) });
    const url = yield* credentials.broken(
      service,
      record,
      reason,
      undefined,
      exact
    );
    return yield* signInRequired({
      account: record.account,
      reason,
      service: record.service,
      sign_in_url: url,
    });
  });
  const first = yield* attempt(token);
  if (!first.refused) {
    yield* workedOnce(service, record, request, first.response);
    return yield* answered(first.response);
  }
  // A key the service refused by name is not renewed: renewing hands back the same key.
  if (first.keyRefused) {
    return yield* brokenAs(true);
  }
  const renewed = yield* credentials.token(service, record, token, exact);
  // A client's secret can have been replaced meanwhile: what is for one person does not go out with that.
  const isOver = yield* isUnderAnotherKey(service, record, filled.once).pipe(
    // Swallowed on purpose: the first try went out, so its answer is told, not that the store was silent.
    Effect.catchTag("RequestRefused", () => Effect.succeed(true))
  );
  if (isOver) {
    return yield* answered(first.response);
  }
  const second = yield* attempt(renewed).pipe(Effect.mapError(sentBefore));
  if (!second.refused) {
    yield* workedOnce(service, record, request, second.response);
    return yield* answered(second.response);
  }
  return yield* brokenAs(second.keyRefused);
});
