/* oxlint-disable max-classes-per-file -- three one-line failures beside the service that raises them. */
// OAuth 2 against a service's authorization server: discovery, client registration, the
// authorization link, the code exchange and renewal. The protocol itself is oauth4webapi's.
import {
  Clock,
  Context,
  Effect,
  Layer,
  Option,
  Predicate,
  Redacted,
  Schema,
} from "effect";
import type { IIIWorker } from "iii-effect";
import * as oauth from "oauth4webapi";

import { signedInAt, suiteOf } from "./accounts.ts";
import { isLoopbackHttp } from "./addresses.ts";
import { readAnswerJson } from "./answer-json.ts";
import { appSuite, sharesApp } from "./apart.ts";
import { limitsCallers, offline } from "./check-retry.ts";
import { clientSecretMayGo } from "./client-secrets.ts";
import type { MachineService, OAuthService as Service } from "./contracts.ts";
import {
  fromSaid,
  oauthRejected,
  oauthUnavailable,
  refusedAtStart,
  renewalRefused,
} from "./failures.ts";
import { askedOnly } from "./grant.ts";
import { tokenIdentity } from "./id-token.ts";
import {
  byClientId,
  byRef,
  bindPlace,
  clientServes,
  clientsOf,
  pickFor,
} from "./oauth-clients.ts";
import type { Client } from "./oauth-clients.ts";
import type { OAuthRejected } from "./oauth-rejected.ts";
import type { OAuthUnavailable } from "./oauth-unavailable.ts";
import { collection } from "./records.ts";
import { FINAL, judgeRenewal } from "./renewal-answer.ts";
import {
  codeOf,
  codeSaid,
  nameOf,
  say,
  statusSaid,
  suiteNameOf,
} from "./said.ts";
import { noAnswer, saidNo, startRequest } from "./start-requests.ts";
import type { StartFailure, StartStep } from "./start-requests.ts";
import { deniedRead, keyName, TokenStore } from "./token-store.ts";
import { withingsTransport } from "./withings-oauth.ts";

/** Nobody can sign in yet: the service needs an OAuth app from whoever runs the engine. */
export class OAuthNotSetUp extends Schema.TaggedError<OAuthNotSetUp>()(
  "OAuthNotSetUp",
  {
    suite: Schema.String,
    /** The client asked for by ref, when that one is not set here: no other is used instead. */
    client_ref: Schema.optionalKey(Schema.String),
  }
) {}

/** What a token endpoint hands out. */
export interface Tokens {
  /** Only the filtered identity. Absent on an optional omission, null when validation failed. */
  readonly identity?: { readonly id: string; readonly name: string } | null;
  /** Scopes the ID token shows were granted, whether or not the answer's `scopes` list them. */
  readonly shown?: readonly string[];
  readonly accessToken: Redacted.Redacted;
  readonly refreshToken: Option.Option<Redacted.Redacted>;
  /** Seconds the access token lasts, when the server says. */
  readonly expiresIn: Option.Option<number>;
  /** Seconds the refresh token lives, where the service says (Zendesk; Google in Testing). */
  readonly refreshExpiresIn?: number | undefined;
  readonly scopes: Option.Option<readonly string[]>;
}

export interface OAuthShape {
  /** The same declared or discovered endpoint authorize uses. */
  readonly authorizationEndpoint: (
    service: Service
  ) => Effect.Effect<string | undefined, OAuthRejected | OAuthUnavailable>;
  /** The link that sends a person to the service's consent page, and the client it was built for. */
  readonly authorize: (input: {
    readonly service: Service;
    /** What to ask for: the scopes of every service this sign-in is to cover. */
    readonly scopes: readonly string[];
    /** Asked for too, where the service gave them to a client that registered itself. */
    readonly more?: readonly string[];
    readonly redirectUri: string;
    readonly state: string;
    readonly verifier: string;
    readonly appName: string;
    /** The client to sign in with, by connect's ref: left out, the one a new sign-in uses. */
    readonly clientRef?: string | undefined;
    /** Who is signing in, as the service names them, when a sign-in just said so (login_hint). */
    readonly hint?: string | undefined;
  }) => Effect.Effect<
    {
      readonly url: string;
      readonly clientId: string;
      /** The operator's client it was built for; none for a client the worker registered itself. */
      readonly clientRef: string | undefined;
      /** What the link asks for. */
      readonly scopes: readonly string[];
    },
    OAuthRejected | OAuthUnavailable | OAuthNotSetUp,
    IIIWorker
  >;
  /** Trade the code the service sent back for tokens. */
  readonly exchange: (input: {
    readonly service: Service;
    readonly clientId: string;
    /** The operator's client the sign-in started with: its secret, and no other client's. */
    readonly clientRef?: string | undefined;
    readonly redirectUri: string;
    readonly params: URLSearchParams;
    readonly state: string;
    readonly verifier: string;
  }) => Effect.Effect<Tokens, OAuthRejected | OAuthUnavailable, IIIWorker>;
  /** A token for a client of the person's own, asked for with its secret (client credentials). */
  readonly machine: (input: {
    readonly service: MachineService;
    readonly clientId: string;
    readonly clientSecret: Redacted.Redacted;
  }) => Effect.Effect<Tokens, OAuthRejected | OAuthUnavailable>;
  /** Trade a refresh token for new tokens. `OAuthRejected` means the grant is dead. */
  readonly refresh: (input: {
    readonly service: Service;
    readonly clientId: string;
    /** The operator's client the account is bound to: its secret, and no other client's. */
    readonly clientRef?: string | undefined;
    readonly refreshToken: Redacted.Redacted;
  }) => Effect.Effect<Tokens, OAuthRejected | OAuthUnavailable, IIIWorker>;
}

export class OAuth extends Context.Service<OAuth, OAuthShape>()(
  "connect/OAuth"
) {}

/** A client this worker registered with a service, kept so every sign-in reuses it. */
const RegisteredClient = Schema.Struct({
  client_id: Schema.String,
  /** The name it registered under; none in a record from before it was kept. */
  client_name: Schema.optionalKey(Schema.String),
  issuer: Schema.String,
  redirect_uri: Schema.String,
  scopes: Schema.String,
  /** The scopes the service answered it gave the client, when it said. */
  given: Schema.optionalKey(Schema.Array(Schema.String)),
});
const clients = collection("connect.clients", RegisteredClient);

/** Which of a suite's clients is meant: by connect's ref, by the service's client id, or the one a new sign-in uses. */
export interface ClientPick {
  readonly ref?: string | undefined;
  readonly clientId?: string | undefined;
}

/**
 * The client a pick names that serves where a service signs in. Reads only, so a list or a page
 * that shows it binds nothing; `operatorFor` binds it.
 */
export const operatorAt = Effect.fnUntraced(function* operatorAt(
  service: Service,
  pick: ClientPick
) {
  const view = yield* clientsOf(suiteOf(service));
  const at = signedInAt(service);
  if (pick.ref !== undefined) {
    const client = byRef(view, pick.ref);
    return client !== undefined && clientServes(client, at)
      ? Option.some(client)
      : Option.none<Client>();
  }
  return Option.fromNullishOr(
    pick.clientId === undefined
      ? pickFor(view, at)
      : byClientId(view, pick.clientId, at)
  );
});

/**
 * Whether a client is set that a new sign-in would use: at where the service signs in, or, for a
 * service whose sign-in is each account's own, at some site.
 */
export const operatorSet = Effect.fnUntraced(function* operatorSet(
  service: Service
) {
  if (service.site !== undefined) {
    return (yield* clientsOf(suiteOf(service))).clients.length > 0;
  }
  return Option.isSome(yield* operatorAt(service, {}));
});

/**
 * The client a pick names, to sign in or renew with. A client set before where it signs in was
 * kept is bound here, as an account is at its first renewal, by compare-and-set: a client changed
 * meanwhile is read again and is what this uses.
 */
export const operatorFor = Effect.fnUntraced(function* operatorFor(
  service: Service,
  pick: ClientPick = {}
) {
  const operator = yield* operatorAt(service, pick);
  const at = signedInAt(service);
  if (
    Option.isNone(operator) ||
    operator.value.signs_in_at !== undefined ||
    at === undefined
  ) {
    return operator;
  }
  yield* bindPlace(suiteOf(service), operator.value.client_ref, at);
  return yield* operatorAt(service, pick);
});

const TIMEOUT_MS = 20_000;

const transport = (issuer: string, signal: AbortSignal) => {
  const loopback = isLoopbackHttp(issuer);
  // oxlint-disable-next-line typescript/no-deprecated -- deprecated to stand out; loopback only
  return { signal, [oauth.allowInsecureRequests]: loopback };
};

/**
 * A token answer read the way oauth4webapi expects it. A token endpoint that puts the person's
 * token under a key of its own (Slack: authed_user) has it lifted to the top, and sent as a
 * bearer token whatever the service calls it. One that refuses with 200 and an error in the body
 * (Slack, GitHub) is turned into the 400 the standard asks for, so a refused renewal ends the
 * sign-in instead of reading as an outage.
 */
const carries = (value: unknown) =>
  typeof value === "object" &&
  value !== null &&
  typeof Reflect.get(value, "access_token") === "string";

/**
 * A token is a token whatever 2xx it comes with (Zendesk answers 201). oauth4webapi takes 200
 * only, so such an answer is handed on as 200.
 */
const asOk = (
  response: Response,
  body: unknown,
  nested: unknown
): Response | ResponseInit =>
  response.status > 200 &&
  response.status < 300 &&
  (carries(body) || carries(nested))
    ? { headers: response.headers, status: 200, statusText: "OK" }
    : response;

/**
 * A token answer's scope as OAuth has it, a space-separated string, where a service sends a list
 * (Twitch): the library refuses a list, and connect reads the granted scopes from the string.
 */
const spacedScope = (body: object): object => {
  const scope: unknown = Reflect.get(body, "scope");
  return Array.isArray(scope) &&
    scope.every((each): each is string => typeof each === "string")
    ? { ...body, scope: scope.join(" ") }
    : body;
};

/**
 * A token answer connect did not read: text that is not JSON goes on for oauth4webapi to refuse,
 * and one connect cannot read with certainty (field names it may misread, or nested too deep) is
 * no token: a refusal to try again later, which leaves the sign-in as it was.
 */
const unreadTokenAnswer = (
  unread: "not_json" | "untrusted",
  read: string,
  response: Response
) =>
  unread === "not_json"
    ? new Response(read, response)
    : Response.json(
        { error: "unreadable_answer" },
        // A body of its own, so none of the service's headers (its length, its encoding) go with it.
        { status: 400 }
      );

type TokenRequest = (
  url: string,
  options: oauth.CustomFetchOptions<"POST", URLSearchParams>
) => Promise<Response>;
export const TokenFetch = Context.Reference<TokenRequest>(
  "connect/TokenFetch",
  {
    defaultValue: () => fetch,
  }
);

const isTokenObject = Schema.is(Schema.Record(Schema.String, Schema.Unknown));

// oauth4webapi expects iss to equal the discovery URL. For a declared claim issuer
// validate it separately, leaving the rest of the token response to the library.
const separateIdentity = (
  answer: typeof Schema.Json.Type,
  take: ((value: string | null) => void) | undefined,
  url: string,
  response: Response
) => {
  const parsed: unknown = answer;
  if (
    take === undefined ||
    !isTokenObject(parsed) ||
    !Object.hasOwn(parsed, "id_token")
  ) {
    return parsed;
  }
  const { id_token: idToken, ...rest } = parsed;
  take(
    new URL(url).protocol === "https:" &&
      !response.redirected &&
      Predicate.isString(idToken) &&
      idToken !== rest.access_token &&
      idToken !== rest.refresh_token
      ? idToken
      : null
  );
  return rest;
};

/** Whether a refused renewal says, as the description names it, that the sign-in is over. */
const saysOver = (
  over: Service["auth"]["renewal_refused"],
  { status }: Pick<Response, "status">,
  answer: Schema.Json
): boolean =>
  over !== undefined &&
  status >= 400 &&
  status < 500 &&
  isTokenObject(answer) &&
  over.values.some((value) => value === answer[over.field]);

const tokenAnswer =
  (
    send: TokenRequest,
    path: string | undefined,
    takeIdentity?: (value: string | null) => void,
    over?: Service["auth"]["renewal_refused"]
  ) =>
  async (
    url: string,
    options: oauth.CustomFetchOptions<"POST", URLSearchParams>
  ) => {
    const response = await send(url, options);
    const read = await response.text();
    const answer = readAnswerJson(read);
    if ("unread" in answer) {
      return unreadTokenAnswer(answer.unread, read, response);
    }
    const parsed = separateIdentity(answer.json, takeIdentity, url, response);
    if (typeof parsed !== "object" || parsed === null) {
      return new Response(read, response);
    }
    if (saysOver(over, response, answer.json)) {
      // A body of its own, as below: none of the service's words or headers go on.
      return Response.json({ error: "invalid_grant" }, { status: 400 });
    }
    const body = spacedScope(parsed);
    const text = body === answer.json ? read : JSON.stringify(body);
    const inside: unknown =
      path === undefined ? undefined : Reflect.get(body, path);
    const nested: unknown =
      typeof inside === "object" && inside !== null
        ? spacedScope(inside)
        : inside;
    const answered = asOk(response, body, nested);
    if (
      typeof nested === "object" &&
      nested !== null &&
      typeof Reflect.get(nested, "access_token") === "string"
    ) {
      // The person's token alone: a bot's refresh token beside it must not become theirs.
      return Response.json({ ...nested, token_type: "bearer" }, answered);
    }
    // The place for the person's token is there but holds none: never take a token beside it,
    // which would be the app's own.
    if (typeof nested === "object" && nested !== null) {
      return Response.json(
        { error: "no_person_token" },
        // A body of its own, so none of the service's headers (its length, its encoding) go with it.
        { status: 400 }
      );
    }
    // A renewal answered at the top, as Slack does for a person's token, still says "user".
    if (
      path !== undefined &&
      typeof Reflect.get(body, "access_token") === "string"
    ) {
      return Response.json({ ...body, token_type: "bearer" }, answered);
    }
    const error: unknown = Reflect.get(body, "error");
    if (
      typeof error === "string" &&
      // The library reads a challenge header before the body, and with it no error the body names.
      (response.status === 200 || FINAL.has(codeOf(error))) &&
      typeof Reflect.get(body, "access_token") !== "string"
    ) {
      // Its code alone: a description is the service's words, which may carry a code or a token.
      return Response.json(
        { error },
        // A body of its own, so none of the service's headers (its length, its encoding) go with it.
        { status: 400 }
      );
    }
    return new Response(text, answered);
  };

/** The scopes an accepted ID token shows were granted, by what it carries (OIDC Core 5.4). */
const shownBy = (
  asked: NonNullable<Service["identity"]>,
  found: NonNullable<Tokens["identity"]>
): readonly string[] =>
  // A token without the claim named the account by its id instead.
  asked.name === "email" && found.name !== found.id
    ? ["openid", "email"]
    : ["openid"];

/** A reader per request. Only the filtered identity leaves the token exchange. */
const tokenTransport = (
  send: TokenRequest,
  service: Service,
  clientId: string,
  previous?: Redacted.Redacted
) => {
  const { identity } = service;
  if (identity?.from === "withings") {
    const reader = withingsTransport(send);
    return {
      options: (issuer: string, signal: AbortSignal) => ({
        ...transport(issuer, signal),
        additionalParameters: { action: "requesttoken" },
        [oauth.customFetch]: reader.request,
      }),
      finish: (tokens: Tokens): Tokens => ({
        ...tokens,
        identity: reader.identity(),
      }),
    };
  }
  let received: Redacted.Redacted | null | undefined;
  const take = (value: string | null) => {
    received = value === null ? null : Redacted.make(value);
  };
  return {
    options: (issuer: string, signal: AbortSignal) => ({
      ...transport(issuer, signal),
      [oauth.customFetch]: tokenAnswer(
        send,
        service.auth.token_path,
        identity?.from === "id_token" ? take : undefined,
        // Only a renewal carries the refresh token before.
        previous === undefined ? undefined : service.auth.renewal_refused
      ),
    }),
    finish: (tokens: Tokens, now: number): Tokens => {
      if (identity?.from !== "id_token" || received === undefined) {
        return tokens;
      }
      const found =
        received === null
          ? undefined
          : tokenIdentity(
              identity,
              Redacted.value(received),
              clientId,
              now,
              tokens,
              previous
            );
      return found === undefined
        ? { ...tokens, identity: null }
        : {
            ...tokens,
            identity: found,
            shown: shownBy(identity, found),
          };
    },
  };
};

/** The token endpoint's answer behind a failure of oauth4webapi's, when it answered. */
const refusedWith = (error: unknown): Response | undefined => {
  if (
    error instanceof oauth.ResponseBodyError ||
    error instanceof oauth.WWWAuthenticateChallengeError
  ) {
    return error.response;
  }
  return error instanceof oauth.OperationProcessingError &&
    error.cause instanceof Response
    ? error.cause
    : undefined;
};

const isChallenges = Schema.is(
  Schema.Array(
    Schema.Struct({
      parameters: Schema.Struct({ error: Schema.optionalKey(Schema.String) }),
    })
  )
);

/** The OAuth error a refusal names in its challenge header, when it is one that ends a sign-in. */
const finalChallenge = ({
  cause,
}: oauth.WWWAuthenticateChallengeError): string | undefined =>
  isChallenges(cause)
    ? cause
        .flatMap(({ parameters }) => parameters.error ?? [])
        .find((code) => FINAL.has(codeOf(code)))
    : undefined;

/**
 * The codes that end a sign-in at its callback. The last two say nothing about a refresh grant: the
 * callback is not one of the app's, or a right asked for is refused.
 */
const ENDS_ATTEMPT = new Set<string>([
  ...FINAL,
  "redirect_uri_mismatch",
  "invalid_scope",
]);

const classify = (error: unknown): OAuthRejected | OAuthUnavailable => {
  if (error instanceof oauth.AuthorizationResponseError) {
    const code = codeOf(error.error);
    const reason = codeSaid(code);
    return ENDS_ATTEMPT.has(code)
      ? oauthRejected(code, reason)
      : oauthUnavailable(say("oauth.coded", { code, reason }));
  }
  const answer = refusedWith(error);
  if (answer === undefined && error instanceof Error && offline(error)) {
    return oauthUnavailable(say("check.offline"));
  }
  if (answer !== undefined && answer.status >= 400 && answer.status < 500) {
    const { status } = answer;
    // In its body, or in its challenge header.
    let named: string | undefined;
    if (error instanceof oauth.ResponseBodyError) {
      named = error.error;
    } else if (error instanceof oauth.WWWAuthenticateChallengeError) {
      named = finalChallenge(error);
    }
    const refusal = judgeRenewal({
      error: named,
      limited: limitsCallers(Object.fromEntries(answer.headers)),
      status,
    });
    // The code alone, in connect's words: a description may echo a code or a token. A client refused
    // with a 401 may say it with a challenge header (RFC 6749 5.2) or with no body to read.
    const code = codeOf(
      named ?? (status === 401 ? "invalid_client" : undefined)
    );
    const reason = codeSaid(code);
    if (named === undefined) {
      return renewalRefused(
        refusal,
        code,
        say("oauth.token-endpoint-answered", { status })
      );
    }
    return renewalRefused(
      refusal,
      code,
      refusal === "ended" ? reason : say("oauth.coded", { code, reason })
    );
  }
  // Its kind and status only: an exception's message may hold what the answer held.
  const given = Predicate.hasProperty(error, "code") ? error.code : undefined;
  const fallback = error instanceof Error ? error.name : undefined;
  // A code codeOf kept: one connect knows, or `unknown`.
  const code = codeOf(Predicate.isString(given) ? given : fallback);
  return oauthUnavailable(
    answer === undefined
      ? say("oauth.not-finished", { code })
      : say("oauth.not-finished-status", {
          answer: statusSaid(answer.status),
          code,
        })
  );
};

const ask = <A>(run: (signal: AbortSignal) => Promise<A>) =>
  Effect.tryPromise({
    catch: classify,
    try: async (signal) =>
      await run(AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)])),
  });

/** A request of a sign-in's start (start-requests.ts). */
const askAtStart = <A>(
  step: StartStep,
  run: (signal: AbortSignal) => Promise<A>
) =>
  startRequest(
    step,
    Effect.tryPromise({
      catch: (error): StartFailure => {
        const status = refusedWith(error)?.status;
        const failure = classify(error);
        return {
          code: failure._tag === "OAuthRejected" ? failure.code : undefined,
          failure: saidNo({ failure }) ? refusedAtStart(failure) : failure,
          status,
          unanswered:
            status === undefined && error instanceof Error
              ? noAnswer(error)
              : undefined,
        };
      },
      try: async (signal) =>
        await run(AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)])),
    })
  );

/** The two names services give the refresh token's life in seconds; no standard names it. */
const refreshLife = (response: oauth.TokenEndpointResponse) =>
  [response.refresh_token_expires_in, response.refresh_expires_in].find(
    (life): life is number =>
      Schema.is(Schema.Finite)(life) && life > 0 && life < 10 * 365 * 86_400
  );

const tokensOf = (response: oauth.TokenEndpointResponse): Tokens => ({
  accessToken: Redacted.make(response.access_token),
  expiresIn: Option.fromNullishOr(response.expires_in),
  refreshExpiresIn: refreshLife(response),
  refreshToken: Option.map(
    Option.fromNullishOr(response.refresh_token),
    Redacted.make
  ),
  scopes: Option.map(Option.fromNullishOr(response.scope), (scope) =>
    scope.split(/[\s,]+/u).filter((part) => part !== "")
  ),
});

/** What a sign-in through a shared app asks for differently: its own grant, and no second choosing. */
const askApart = (
  params: URLSearchParams,
  service: Service,
  hint: string | undefined
) => {
  // Kept apart, a grant holds only what was asked for it: never what the app was given before.
  if (sharesApp(suiteOf(service)) && params.has("include_granted_scopes")) {
    params.set("include_granted_scopes", "false");
  }
  // The person was just signed in: the provider asks for consent, not again for the account.
  if (hint !== undefined) {
    params.set("login_hint", hint);
    if (params.get("prompt")?.includes("consent") === true) {
      params.set("prompt", "consent");
    }
  }
};

export const oauthLive: Layer.Layer<OAuth, never, TokenStore> = Layer.effect(
  OAuth,
  Effect.gen(function* oauthService() {
    const store = yield* TokenStore;
    const send = yield* TokenFetch;
    const servers = new Map<string, oauth.AuthorizationServer>();

    const server = Effect.fnUntraced(function* server(service: Service) {
      const { auth } = service;
      if (
        auth.authorization_endpoint !== undefined &&
        auth.token_endpoint !== undefined
      ) {
        return {
          authorization_endpoint: auth.authorization_endpoint,
          issuer: auth.issuer,
          ...(auth.registration_endpoint === undefined
            ? {}
            : { registration_endpoint: auth.registration_endpoint }),
          token_endpoint: auth.token_endpoint,
        } satisfies oauth.AuthorizationServer;
      }
      const known = servers.get(auth.issuer);
      if (known !== undefined) {
        return known;
      }
      const issuer = new URL(auth.issuer);
      const found = yield* askAtStart("addresses", async (signal) => {
        const response = await oauth.discoveryRequest(issuer, {
          algorithm: "oauth2",
          ...transport(auth.issuer, signal),
        });
        return await oauth.processDiscoveryResponse(issuer, response);
      }).pipe(
        // Where a server's addresses are kept is no word on a sign-in, however often it refuses.
        Effect.mapError((failure) =>
          failure._tag === "OAuthRejected" || failure.at_start === true
            ? refusedAtStart(failure)
            : oauthUnavailable(fromSaid(failure))
        )
      );
      servers.set(auth.issuer, found);
      return found;
    });

    // The operator's client proves itself with its secret; one this worker registered is public,
    // and so is an account's older client from before the operator set one. A client named by ref
    // is that client or nothing: its secret never goes with another client's id.
    const proof = Effect.fnUntraced(function* proof(
      service: Service,
      clientId: string,
      clientRef: string | undefined
    ) {
      const operator = yield* operatorFor(
        service,
        clientRef === undefined ? { clientId } : { ref: clientRef }
      );
      if (
        clientRef !== undefined &&
        (Option.isNone(operator) || operator.value.client_id !== clientId)
      ) {
        return yield* oauthRejected(
          codeOf("invalid_client"),
          say("oauth.client-gone", { suite: suiteNameOf(service) })
        );
      }
      const reference =
        Option.isSome(operator) && operator.value.client_id === clientId
          ? operator.value.client_secret
          : undefined;
      if (reference === undefined) {
        return oauth.None();
      }
      const name = keyName(reference);
      // A sign-in is never read as a client secret, whatever the reference says.
      if (name === undefined) {
        return yield* oauthUnavailable(
          say("oauth.secret-is-sign-in", { suite: suiteNameOf(service) })
        );
      }
      // Only a secret kept as this app's client secret, for exactly where it signs in, is read.
      const mayGo = yield* clientSecretMayGo(
        name,
        {
          signsInAt: signedInAt(service) ?? "",
          sited: service.site !== undefined,
          suite: appSuite(suiteOf(service)),
        },
        Option.isSome(operator) ? operator.value.signs_in_at : undefined
      );
      if (!mayGo) {
        return yield* oauthUnavailable(
          say("oauth.secret-not-kept-here", { suite: suiteNameOf(service) })
        );
      }
      const secret = yield* store.read(name).pipe(
        // The store's own message is iii's secrets worker's text, so only the fact is said.
        Effect.mapError((failure) =>
          oauthUnavailable(
            deniedRead(failure)
              ? say("token-store.read-denied")
              : say("oauth.store-silent")
          )
        )
      );
      if (Option.isNone(secret)) {
        return yield* oauthUnavailable(
          say("oauth.secret-missing", { suite: suiteNameOf(service) })
        );
      }
      return oauth.ClientSecretPost(Redacted.value(secret.value));
    });

    const register = Effect.fnUntraced(function* register(
      service: Service,
      as: oauth.AuthorizationServer,
      redirectUri: string,
      appName: string,
      asked: readonly string[]
    ) {
      const scopes = asked.join(" ");
      const saved = yield* clients.get(suiteOf(service));
      if (
        Option.isSome(saved) &&
        saved.value.client_name === appName &&
        saved.value.issuer === as.issuer &&
        saved.value.redirect_uri === redirectUri &&
        saved.value.scopes === scopes
      ) {
        return saved.value;
      }
      const registered = yield* askAtStart("registration", async (signal) => {
        const response = await oauth.dynamicClientRegistrationRequest(
          as,
          {
            client_name: appName,
            grant_types: ["authorization_code", "refresh_token"],
            redirect_uris: [redirectUri],
            response_types: ["code"],
            scope: scopes,
            token_endpoint_auth_method: "none",
          },
          transport(as.issuer, signal)
        );
        return await oauth.processDynamicClientRegistrationResponse(response);
      });
      const client: typeof RegisteredClient.Type = {
        client_id: registered.client_id,
        client_name: appName,
        issuer: as.issuer,
        redirect_uri: redirectUri,
        scopes,
      };
      const { scope } = registered;
      const kept = Schema.is(Schema.String)(scope)
        ? { ...client, given: askedOnly(scope.split(/[\s,]+/u), asked) }
        : client;
      yield* clients.set(suiteOf(service), kept);
      return kept;
    });

    return OAuth.of({
      authorizationEndpoint: (service) =>
        server(service).pipe(
          Effect.map((found) => found.authorization_endpoint)
        ),
      machine: Effect.fn("oauth.machine")(function* machine(input) {
        const { auth } = input.service;
        const as: oauth.AuthorizationServer = {
          issuer: new URL(auth.token_endpoint).origin,
          token_endpoint: auth.token_endpoint,
        };
        const client = { client_id: input.clientId };
        const secret = Redacted.value(input.clientSecret);
        const clientProof =
          auth.auth_method === "post"
            ? oauth.ClientSecretPost(secret)
            : oauth.ClientSecretBasic(secret);
        const parameters = new URLSearchParams(
          auth.scopes === undefined
            ? {}
            : { scope: auth.scopes.join(auth.scope_separator ?? " ") }
        );
        return yield* ask(async (signal) => {
          const response = await oauth.clientCredentialsGrantRequest(
            as,
            client,
            clientProof,
            parameters,
            {
              ...transport(as.issuer, signal),
              [oauth.customFetch]: tokenAnswer(send, undefined),
            }
          );
          return tokensOf(
            await oauth.processClientCredentialsResponse(as, client, response)
          );
        });
      }),
      authorize: Effect.fn("oauth.authorize")(function* authorize(input) {
        const { service } = input;
        const as = yield* server(service);
        if (as.authorization_endpoint === undefined) {
          return yield* oauthUnavailable(
            say("oauth.no-authorization-endpoint", { service: nameOf(service) })
          );
        }
        // The client asked for, or the operator's client a new sign-in uses when there is one;
        // else the worker registers itself where the service allows it; else nobody can sign in
        // yet. A client asked for that is not here is never replaced by another.
        const operator = yield* operatorFor(service, { ref: input.clientRef });
        if (Option.isNone(operator) && input.clientRef !== undefined) {
          return yield* new OAuthNotSetUp({
            client_ref: input.clientRef,
            suite: suiteOf(service),
          });
        }
        if (
          (Option.isNone(operator) && service.auth.client.type !== "dynamic") ||
          (service.identity?.from === "withings" &&
            (Option.isNone(operator) ||
              operator.value.client_secret === undefined))
        ) {
          return yield* new OAuthNotSetUp({ suite: suiteOf(service) });
        }
        const more = input.more ?? [];
        const client: Pick<
          typeof RegisteredClient.Type,
          "client_id" | "given"
        > = Option.isSome(operator)
          ? { client_id: operator.value.client_id }
          : yield* register(service, as, input.redirectUri, input.appName, [
              ...input.scopes,
              ...more,
            ]);
        const { client_id: clientId, given } = client;
        // A scope the service did not give the client would end the whole sign-in, so one the
        // services can do without is not asked for then.
        const scopes = [
          ...input.scopes,
          ...more.filter(
            (scope) => given === undefined || given.includes(scope)
          ),
        ];
        const challenge = yield* Effect.promise(
          async () => await oauth.calculatePKCECodeChallenge(input.verifier)
        );
        const url = new URL(as.authorization_endpoint);
        for (const [name, value] of Object.entries(
          service.auth.authorization_params ?? {}
        )) {
          url.searchParams.set(name, value);
        }
        askApart(url.searchParams, service, input.hint);
        url.searchParams.set("response_type", "code");
        url.searchParams.set("client_id", clientId);
        url.searchParams.set("redirect_uri", input.redirectUri);
        url.searchParams.set(
          service.auth.scope_param ?? "scope",
          scopes.join(service.auth.scope_separator ?? " ")
        );
        url.searchParams.set("state", input.state);
        url.searchParams.set("code_challenge", challenge);
        url.searchParams.set("code_challenge_method", "S256");
        return {
          clientId,
          clientRef: Option.isSome(operator)
            ? operator.value.client_ref
            : undefined,
          scopes,
          url: url.href,
        };
      }),
      exchange: Effect.fn("oauth.exchange")(function* exchange(input) {
        const as = yield* server(input.service);
        const client = { client_id: input.clientId };
        const auth = yield* proof(
          input.service,
          input.clientId,
          input.clientRef
        );
        const reader = tokenTransport(send, input.service, input.clientId);
        const tokens = yield* ask(async (signal) => {
          const params = oauth.validateAuthResponse(
            as,
            client,
            input.params,
            input.state
          );
          const response = await oauth.authorizationCodeGrantRequest(
            as,
            client,
            auth,
            params,
            input.redirectUri,
            input.verifier,
            reader.options(as.issuer, signal)
          );
          return tokensOf(
            await oauth.processAuthorizationCodeResponse(as, client, response)
          );
        });
        return reader.finish(tokens, yield* Clock.currentTimeMillis);
      }),
      refresh: Effect.fn("oauth.refresh")(function* refresh(input) {
        const as = yield* server(input.service);
        const client = { client_id: input.clientId };
        const auth = yield* proof(
          input.service,
          input.clientId,
          input.clientRef
        );
        const reader = tokenTransport(
          send,
          input.service,
          input.clientId,
          input.refreshToken
        );
        const tokens = yield* ask(async (signal) => {
          const response = await oauth.refreshTokenGrantRequest(
            as,
            client,
            auth,
            Redacted.value(input.refreshToken),
            reader.options(as.issuer, signal)
          );
          return tokensOf(
            await oauth.processRefreshTokenResponse(as, client, response)
          );
        });
        return reader.finish(tokens, yield* Clock.currentTimeMillis);
      }),
    });
  })
);
