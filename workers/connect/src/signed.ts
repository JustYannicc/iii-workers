// Requests signed as an AWS role. An Identity Center account's token gets a role's temporary
// keys from the access portal (GetRoleCredentials); connect keeps them in memory, per sign-in,
// account and role, until shortly before they run out, signs one request with them (SigV4, by
// aws4fetch), and blanks them in whatever comes back. They are never stored or returned.
import { AwsV4Signer } from "aws4fetch";
import {
  Clock,
  Context,
  Effect,
  Layer,
  Option,
  Redacted,
  Schema,
} from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";

import { findService } from "./accounts.ts";
import type { AccountRecord, AccountsEnv } from "./accounts.ts";
import { isRegion, safeAddress } from "./addresses.ts";
import { AnswerNamesTrusted } from "./answer-json.ts";
import {
  answerOf,
  contentTypeOf,
  passedOn,
  protocolHeaders,
  readCapped,
  scrubAll,
  untrustedAnswer,
  statusOf,
  urlOf,
} from "./api.ts";
import type { ApiRequest, ApiResponse } from "./api.ts";
import {
  AnswerTooLarge,
  isCenter,
  RequestRefused,
  ServiceUnavailable,
  SignInRequired,
} from "./contracts.ts";
import type { Service, SignedOrigin } from "./contracts.ts";
import { Credentials } from "./credentials.ts";
import { IdentityCenter } from "./identity-center.ts";
import type { RoleKeys } from "./identity-center.ts";
import { namedInputs } from "./inputs.ts";
import { settings } from "./settings.ts";
import type { CurrentSettings } from "./settings.ts";
import { atSite } from "./sites.ts";

const readJson = Schema.decodeUnknownOption(Schema.Json);

/** What a call names to have its request signed. */
export interface Sign {
  readonly origin: string;
  readonly account_id: string;
  readonly role: string;
  readonly wait_seconds: number;
}

/** Keys are used until this long before AWS says they run out. */
const AHEAD_MS = 5 * 60_000;

/** Why a description's signed origins cannot be taken, if they cannot. */
export const whyNotSigned = ({ api, auth }: Service): string | undefined => {
  const signed = api.signed ?? [];
  if (signed.length > 0 && auth.type !== "aws_identity_center") {
    return "api.signed is for an Identity Center sign-in, whose roles sign requests";
  }
  const names = new Set<string>();
  for (const origin of signed) {
    if (names.has(origin.name)) {
      return `api.signed names ${origin.name} twice`;
    }
    names.add(origin.name);
    if (
      !URL.canParse(origin.base_url) ||
      new URL(origin.base_url).origin !== origin.base_url ||
      !safeAddress(origin.base_url)
    ) {
      return `api.signed takes HTTPS origins only (scheme and host), not ${origin.base_url}`;
    }
    if (!isRegion(origin.region)) {
      return `${origin.region} is not an AWS region`;
    }
  }
  return undefined;
};

/** The signed origin a request names, or connect's refusal: none such, or a service with no roles. */
export const originFor = (
  service: Service,
  name: string
): Effect.Effect<SignedOrigin, RequestRefused> => {
  const origin = (service.api.signed ?? []).find((each) => each.name === name);
  return origin === undefined || !isCenter(service)
    ? Effect.fail(
        new RequestRefused({
          reason: `${service.name} signs no requests for ${name}`,
        })
      )
    : Effect.succeed(origin);
};

/** The cache's name for a role's keys: one sign-in, as connected, one account, one role. */
const keyOf = (record: AccountRecord, accountId: string, role: string) =>
  [record.service, record.account, record.connected_at, accountId, role].join(
    "|"
  );

type Held = RoleKeys | { readonly status: number; readonly message: string };

export interface RolesCalls {
  /** The role's keys, or the portal's refusal of the role. */
  readonly keys: (
    service: Service,
    record: AccountRecord,
    accountId: string,
    role: string
  ) => Effect.Effect<
    Held,
    SignInRequired | ServiceUnavailable,
    AccountsEnv | CurrentSettings
  >;
  /** Drop every role's keys of an account: it was removed or signed out. */
  readonly forget: (service: string, account: string) => Effect.Effect<void>;
  /**
   * For an account of an Identity Center service: sign it out at AWS (the portal's Logout) and
   * drop its roles' keys. Anything else is left alone. Never fails: removal goes on regardless.
   */
  readonly signOut: (
    service: string,
    record: AccountRecord
  ) => Effect.Effect<void, never, AccountsEnv | CurrentSettings>;
}

export class Roles extends Context.Service<Roles, RolesCalls>()(
  "connect/Roles"
) {}

export const rolesLive: Layer.Layer<
  Roles,
  never,
  Credentials | IdentityCenter
> = Layer.effect(
  Roles,
  Effect.gen(function* roles() {
    const credentials = yield* Credentials;
    const center = yield* IdentityCenter;
    const held = new Map<string, RoleKeys>();

    const ask = Effect.fnUntraced(function* ask(
      service: Service,
      token: Redacted.Redacted,
      accountId: string,
      role: string
    ) {
      return yield* center
        .role({ accountId, portal: service.api.base_url, role, token })
        .pipe(
          Effect.mapError(
            ({ reason }) =>
              new ServiceUnavailable({ reason, service: service.id })
          )
        );
    });

    const forget = (service: string, account: string) =>
      Effect.sync(() => {
        const prefix = `${service}|${account}|`;
        for (const name of held.keys()) {
          if (name.startsWith(prefix)) {
            held.delete(name);
          }
        }
      });

    return Roles.of({
      forget,
      signOut: (id, record) =>
        Effect.gen(function* signOut() {
          const service = yield* findService(id);
          if (!isCenter(service)) {
            return;
          }
          yield* forget(id, record.account);
          const at = atSite(service, record.site, record.region);
          const token = yield* credentials.token(at, record);
          yield* center.logout({ portal: at.api.base_url, token });
          yield* Effect.logInfo(`signed ${record.account} out at AWS`);
        }).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("not signed out at AWS", cause)
          )
        ),
      keys: Effect.fnUntraced(function* keys(service, record, accountId, role) {
        const name = keyOf(record, accountId, role);
        const at = yield* Clock.currentTimeMillis;
        const known = held.get(name);
        if (known !== undefined && known.expiresAt - AHEAD_MS > at) {
          return known;
        }
        held.delete(name);
        // A refused token is renewed once, as for any request; refused again, the sign-in is gone.
        const token = yield* credentials.token(service, record);
        let answer = yield* ask(service, token, accountId, role);
        if (answer._tag === "Refused" && answer.status === 401) {
          const renewed = yield* credentials.token(service, record, token);
          answer = yield* ask(service, renewed, accountId, role);
        }
        if (answer._tag === "Refused" && answer.status === 401) {
          const reason = `${service.name} refused a sign-in that had just been renewed.`;
          return yield* new SignInRequired({
            account: record.account,
            reason,
            service: record.service,
            sign_in_url: yield* credentials.broken(service, record, reason),
          });
        }
        if (answer._tag === "Refused") {
          return { message: answer.message, status: answer.status };
        }
        // Keys that ran out are dropped as new ones come in, so the cache holds live ones only.
        for (const [kept, old] of held) {
          if (old.expiresAt <= at) {
            held.delete(kept);
          }
        }
        held.set(name, answer.keys);
        return answer.keys;
      }),
    });
  })
);

/** The body as it is signed and sent: the same bytes both times. */
const bodyOf = (
  request: ApiRequest
): Effect.Effect<
  { readonly bytes?: Uint8Array; readonly type?: string },
  RequestRefused
> => {
  if (request.body_base64 !== undefined) {
    return request.body === undefined && request.content_type !== undefined
      ? Effect.succeed({
          bytes: Buffer.from(request.body_base64, "base64"),
          type: request.content_type,
        })
      : Effect.fail(
          new RequestRefused({
            reason:
              "body_base64 goes with content_type and without body: send JSON or bytes, not both",
          })
        );
  }
  return Effect.succeed(
    request.body === undefined
      ? {}
      : {
          bytes: Buffer.from(JSON.stringify(request.body), "utf-8"),
          type: "application/json",
        }
  );
};

const SECOND = 1000;

/**
 * Send one request to a signed origin as a role. Any HTTP status is an answer, and so is the
 * portal refusing the role (403). Nothing is sent again by itself: a request that went out may
 * have run.
 */
export const sendSigned = Effect.fn("connect.sendSigned")(function* sendSigned(
  service: Service,
  record: AccountRecord,
  request: ApiRequest,
  sign: Sign
) {
  const origin = yield* originFor(service, sign.origin);
  // A person's input goes only to the service's own API, never to a signed origin.
  if (namedInputs(Option.getOrUndefined(readJson(request.body))).length > 0) {
    return yield* new RequestRefused({
      reason: `${service.name}: an input goes only to the service's API, not to ${origin.name}`,
    });
  }
  const url = yield* urlOf(
    { ...service, api: { ...service.api, base_url: origin.base_url } },
    request
  );
  const sent = yield* protocolHeaders(service, request);
  const body = yield* bodyOf(request);
  const held = yield* (yield* Roles).keys(
    service,
    record,
    sign.account_id,
    sign.role
  );
  if (!("accessKeyId" in held)) {
    return {
      body: { message: held.message },
      content_type: "application/json",
      headers: {},
      status: 403,
    } satisfies ApiResponse;
  }
  const secrets = [
    Redacted.make(held.accessKeyId),
    held.secretAccessKey,
    held.sessionToken,
  ];
  const headers = new Headers(sent);
  headers.set("accept", request.accept ?? "application/json");
  if (body.type !== undefined) {
    headers.set("content-type", body.type);
  }
  const signed = yield* Effect.tryPromise({
    catch: () =>
      new ServiceUnavailable({
        reason: "the request could not be signed",
        service: service.id,
      }),
    try: async () =>
      await new AwsV4Signer({
        accessKeyId: held.accessKeyId,
        body: body.bytes ?? null,
        headers,
        method: request.method,
        region: origin.region,
        secretAccessKey: Redacted.value(held.secretAccessKey),
        service: origin.service,
        sessionToken: Redacted.value(held.sessionToken),
        url: url.href,
      }).sign(),
  });
  const outgoing = HttpClientRequest.make(request.method)(url).pipe(
    HttpClientRequest.setHeaders(Object.fromEntries(signed.headers)),
    (base) =>
      body.bytes === undefined
        ? base
        : HttpClientRequest.bodyUint8Array(base, body.bytes, body.type)
  );
  const { most_answer_megabytes: megabytes } = yield* settings.get;
  const most = Math.floor(megabytes * 1024 * 1024);
  const tooLarge = (bytes: number) =>
    new AnswerTooLarge({ bytes, most, service: service.id });
  const client = yield* HttpClient.HttpClient;
  return yield* Effect.gen(function* exchange() {
    const response = yield* client.execute(outgoing);
    const type = contentTypeOf(response.headers["content-type"]);
    const bytes = scrubAll(
      yield* readCapped(response, most, tooLarge),
      secrets
    );
    const read = answerOf(
      service,
      [url.pathname],
      bytes,
      type,
      Option.getOrUndefined(yield* AnswerNamesTrusted)
    );
    if (read.untrusted === true) {
      return yield* untrustedAnswer(service);
    }
    return {
      body:
        request.answer === "base64"
          ? (read.rewritten ?? bytes).toString("base64")
          : read.body,
      content_type: type,
      headers: passedOn(service, response.headers, secrets),
      status: statusOf(service, read.judged, response.status),
    } satisfies ApiResponse;
  }).pipe(
    Effect.timeout(sign.wait_seconds * SECOND),
    // A redirect would take a signature somewhere it was not made for: it is the answer.
    Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
    // The path may hold a caller's words; this span names the origin only.
    Effect.provideService(HttpClient.TracerDisabledWhen, () => true),
    Effect.catchIf(
      (failure) => failure._tag !== "AnswerTooLarge",
      (failure) =>
        Effect.fail(
          new ServiceUnavailable({
            reason: `${service.name} did not answer ${request.method} at ${origin.name}: ${failure._tag}`,
            service: service.id,
          })
        )
    ),
    Effect.withSpan(`signed ${request.method} ${origin.name}`, {
      attributes: { "connect.origin": origin.name },
      kind: "client",
    })
  );
});
