import { Context, Effect, Layer, Option, Redacted, Schema } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";

import { isRegion } from "./addresses.ts";
import { readAnswerJson } from "./answer-json.ts";
import { deviceLink, isUserCode, leftOut, refusedLink } from "./aws-link.ts";
import { offline, limitsCallers } from "./check-retry.ts";
import { oauthRejected, oauthUnavailable, renewalRefused } from "./failures.ts";
import type { RateLimitObserver } from "./limits.ts";
import type { OAuthRejected } from "./oauth-rejected.ts";
import type { OAuthUnavailable } from "./oauth-unavailable.ts";
import type { Tokens } from "./oauth.ts";
import { errorName, judgeRenewal } from "./renewal-answer.ts";
import { codeOf, codeSaid, kindSaid, say, statusSaid } from "./said.ts";
import type { Said } from "./said.ts";
// AWS IAM Identity Center as connect speaks to it: the device sign-in at its OIDC endpoint
// (RegisterClient, StartDeviceAuthorization, CreateToken), renewal, and the access portal's
// GetRoleCredentials and Logout. Plain JSON over HTTPS, as AWS defines those APIs. The client
// secret, the tokens and a role's keys go to these two hosts of the account's region only.
import { traceWithoutUrl } from "./traced.ts";

/** Where Identity Center's OIDC API is for a region: AWS's own, or a stand-in's in a test. */
export const awsOidc = (region: string) =>
  `https://oidc.${region}.amazonaws.com`;

const DEVICE_GRANT = "urn:ietf:params:oauth:grant-type:device_code";
const TIMEOUT = "30 seconds";

/** A JSON answer read with its schema; none when it is not that. */
/** An AWS answer read as `schema`, through connect's reader of service answers: none when it cannot be. */
const reading = <A>(schema: Schema.Codec<A, A>) => {
  const decode = Schema.decodeUnknownOption(schema);
  return (text: string): Option.Option<A> => {
    const answer = readAnswerJson(text);
    return "unread" in answer ? Option.none() : decode(answer.json);
  };
};

const readRegistered = reading(
  Schema.Struct({
    clientId: Schema.String,
    clientSecret: Schema.String,
    clientSecretExpiresAt: Schema.Finite,
  })
);
const readStarted = reading(
  Schema.Struct({
    deviceCode: Schema.String,
    expiresIn: Schema.Finite,
    interval: Schema.optionalKey(Schema.Finite),
    userCode: Schema.String,
    verificationUri: Schema.String,
    verificationUriComplete: Schema.optionalKey(Schema.String),
  })
);
const readCreated = reading(
  Schema.Struct({
    accessToken: Schema.String,
    expiresIn: Schema.optionalKey(Schema.Finite),
    refreshToken: Schema.optionalKey(Schema.String),
  })
);
const readRefusal = reading(
  Schema.Struct({
    // The exception's name: a limit and a timeout are said here alone, with a 400 and a 408.
    __type: Schema.optionalKey(Schema.String),
    error: Schema.optionalKey(Schema.String),
  })
);
/** A refusal over the organization's own encryption key, such as `KMS_DisabledException`. */
const readKeyFault = reading(
  Schema.Struct({ reason: Schema.TemplateLiteral(["KMS_", Schema.String]) })
);
const readRole = reading(
  Schema.Struct({
    roleCredentials: Schema.Struct({
      accessKeyId: Schema.String,
      expiration: Schema.Finite,
      secretAccessKey: Schema.String,
      sessionToken: Schema.String,
    }),
  })
);

/** The public client connect registered for one sign-in. */
export interface Client {
  readonly id: string;
  readonly secret: Redacted.Redacted;
  /** Milliseconds since the epoch; after it the person signs in again. */
  readonly expiresAt: number;
}

/** A device authorization waiting for the person. */
export interface Device {
  readonly client: Client;
  readonly deviceCode: Redacted.Redacted;
  readonly userCode: string;
  /** AWS's page for the person, with the code filled in when AWS gives one. */
  readonly link: string;
  readonly expiresInSeconds: number;
  readonly intervalSeconds: number;
}

export type Polled =
  | { readonly _tag: "Pending"; readonly slower: boolean }
  | { readonly _tag: "Done"; readonly tokens: Tokens };

/** A role's temporary keys. */
export interface RoleKeys {
  readonly accessKeyId: string;
  readonly secretAccessKey: Redacted.Redacted;
  readonly sessionToken: Redacted.Redacted;
  /** Milliseconds since the epoch. */
  readonly expiresAt: number;
}

export type RoleAnswer =
  | { readonly _tag: "Keys"; readonly keys: RoleKeys }
  /** The portal said no: 401 is the token, anything else the role or account. */
  | {
      readonly _tag: "Refused";
      readonly status: number;
      readonly message: string;
    };

type Failure = OAuthRejected | OAuthUnavailable;

export interface IdentityCenterCalls {
  readonly start: (input: {
    readonly region: string;
    readonly startUrl: string;
    readonly clientName: string;
    readonly scopes: readonly string[];
  }) => Effect.Effect<Device, Failure>;
  readonly poll: (input: {
    readonly region: string;
    readonly client: Client;
    readonly deviceCode: Redacted.Redacted;
  }) => Effect.Effect<Polled, Failure>;
  readonly refresh: (input: {
    readonly region: string;
    readonly clientId: string;
    readonly clientSecret: Redacted.Redacted;
    readonly refreshToken: Redacted.Redacted;
  }) => Effect.Effect<Tokens, Failure>;
  /** The portal's GetRoleCredentials, at the account's portal address. */
  readonly role: (input: {
    readonly portal: string;
    readonly token: Redacted.Redacted;
    readonly accountId: string;
    readonly role: string;
    readonly onRateLimit?: RateLimitObserver;
  }) => Effect.Effect<RoleAnswer, OAuthUnavailable>;
  /** The portal's Logout: the token stops working at AWS. */
  readonly logout: (input: {
    readonly portal: string;
    readonly token: Redacted.Redacted;
  }) => Effect.Effect<void, OAuthUnavailable>;
}

export class IdentityCenter extends Context.Service<
  IdentityCenter,
  IdentityCenterCalls
>()("connect/IdentityCenter") {}

const tokensOf = (created: {
  readonly accessToken: string;
  readonly expiresIn?: number;
  readonly refreshToken?: string;
}): Tokens => ({
  accessToken: Redacted.make(created.accessToken),
  expiresIn: Option.fromUndefinedOr(created.expiresIn),
  refreshToken: Option.map(
    Option.fromUndefinedOr(created.refreshToken),
    Redacted.make
  ),
  scopes: Option.none(),
});

/** The error AWS's refusal names, as AWS writes it. */
const nameIn = (text: string): string | undefined => {
  const refusal = Option.getOrUndefined(readRefusal(text));
  return refusal?.error ?? refusal?.__type;
};

/**
 * The error AWS's refusal of a renewal names, none where it gives a KMS reason: that is about the
 * organization's own encryption key, which can be put right, and not about the session.
 * https://pkg.go.dev/github.com/aws/aws-sdk-go-v2/service/ssooidc/types#InvalidRequestExceptionReason
 */
const nameOfRenewal = (text: string): string | undefined =>
  Option.isSome(readKeyFault(text)) ? undefined : nameIn(text);

const codeNamed = (name: string | undefined) =>
  codeOf(name === undefined ? undefined : errorName(name));

/** What AWS's refusal says, by its code alone: its description and message are AWS's words. */
const refusalOf = (text: string) => {
  const code = codeNamed(nameIn(text));
  return { code, reason: codeSaid(code) };
};

const BAD_REQUEST = 400;
const SERVER_ERROR = 500;
const TOO_MANY = 429;

/** A refusal of the OIDC API as connect's own: lasting for a 4xx, passing otherwise. */
const failed = (status: number, text: string): Failure => {
  const { code, reason } = refusalOf(text);
  // AWS asks for a slower pace with a 400 too.
  return status >= SERVER_ERROR || status === TOO_MANY || code === "slow_down"
    ? oauthUnavailable(
        say("identity-center.answered", {
          answer: statusSaid(status),
          reason,
        })
      )
    : oauthRejected(code, reason);
};

/**
 * A refusal while starting a sign-in. Only `invalid_request` to the call that carries the portal is
 * about what the person entered; AWS answers a portal it does not have in the region with it.
 */
const startFailed = (
  status: number,
  text: string,
  carriesPortal: boolean
): Failure => {
  const failure = failed(status, text);
  const isEntered =
    carriesPortal &&
    failure._tag === "OAuthRejected" &&
    failure.code === "invalid_request";
  return isEntered || failure._tag === "OAuthUnavailable"
    ? failure
    : oauthUnavailable(
        say("identity-center.request-refused", {
          answer: statusSaid(status),
          reason: refusalOf(text).reason,
        })
      );
};

const unreadable = (what: Said) =>
  oauthUnavailable(say("identity-center.unreadable", { what }));

/** Connect's Identity Center client; `oidc` says where a region's OIDC API is. */
export const identityCenterLayer = (
  oidc: (region: string) => string = awsOidc
): Layer.Layer<IdentityCenter, never, HttpClient.HttpClient> =>
  Layer.effect(
    IdentityCenter,
    Effect.gen(function* identityCenter() {
      const client = yield* HttpClient.HttpClient;

      /** One exchange: its status and text, or why there was none. Redirects are not followed. */
      // Its addresses may carry what the service listed (an account, a role): Effect's own span,
      // which records them, is off.
      const exchange = (
        request: HttpClientRequest.HttpClientRequest,
        onRateLimit?: RateLimitObserver
      ) =>
        traceWithoutUrl(
          request.method,
          undefined,
          client.execute(request)
        ).pipe(
          Effect.tap((response) =>
            response.status === TOO_MANY && onRateLimit !== undefined
              ? onRateLimit(response.headers["retry-after"])
              : Effect.void
          ),
          Effect.flatMap((response) =>
            response.text.pipe(
              Effect.map((text) => ({
                limited: limitsCallers(response.headers),
                status: response.status,
                text,
              }))
            )
          ),
          Effect.timeout(TIMEOUT),
          Effect.provideService(FetchHttpClient.RequestInit, {
            redirect: "manual",
          }),
          // The portal's addresses name the account and role; nothing here is traced by URL.
          Effect.provideService(HttpClient.TracerDisabledWhen, () => true),
          // The transport's own message names the address and its text, so only the kind is said.
          Effect.mapError((failure) =>
            oauthUnavailable(
              offline(failure)
                ? say("check.offline")
                : say("identity-center.not-answered", {
                    why: kindSaid(
                      failure._tag === "TimeoutError" ? "timeout" : "transport"
                    ),
                  })
            )
          )
        );

      const at = Effect.fnUntraced(function* at(region: string, path: string) {
        if (!isRegion(region)) {
          return yield* oauthRejected(
            codeOf("invalid_region"),
            say("identity-center.not-a-region")
          );
        }
        return `${oidc(region)}${path}`;
      });

      const post = Effect.fnUntraced(function* post(
        region: string,
        path: string,
        body: Readonly<Record<string, string | readonly string[]>>
      ) {
        const url = yield* at(region, path);
        return yield* exchange(
          HttpClientRequest.post(url).pipe(
            HttpClientRequest.acceptJson,
            HttpClientRequest.bodyJsonUnsafe(body)
          )
        );
      });

      return IdentityCenter.of({
        logout: Effect.fnUntraced(function* logout({ portal, token }) {
          yield* exchange(
            HttpClientRequest.post(`${portal}/logout`).pipe(
              HttpClientRequest.setHeader(
                "x-amz-sso_bearer_token",
                Redacted.value(token)
              )
            )
          );
        }),
        poll: Effect.fnUntraced(function* poll({
          client: app,
          deviceCode,
          region,
        }) {
          const { status, text } = yield* post(region, "/token", {
            clientId: app.id,
            clientSecret: Redacted.value(app.secret),
            deviceCode: Redacted.value(deviceCode),
            grantType: DEVICE_GRANT,
          });
          if (status === 200) {
            const created = readCreated(text);
            return Option.isSome(created)
              ? ({ _tag: "Done", tokens: tokensOf(created.value) } as const)
              : yield* unreadable(say("identity-center.what.token"));
          }
          const { code } = refusalOf(text);
          if (code === "authorization_pending" || code === "slow_down") {
            return { _tag: "Pending", slower: code === "slow_down" } as const;
          }
          return yield* failed(status, text);
        }),
        refresh: Effect.fnUntraced(function* refresh(input) {
          const { limited, status, text } = yield* post(
            input.region,
            "/token",
            {
              clientId: input.clientId,
              clientSecret: Redacted.value(input.clientSecret),
              grantType: "refresh_token",
              refreshToken: Redacted.value(input.refreshToken),
            }
          );
          if (status !== 200) {
            const error = nameOfRenewal(text);
            const code = codeNamed(error);
            const judged = judgeRenewal({ error, limited, status });
            // AWS has been seen to answer so for a session that was over, and connect's request is
            // whole: https://github.com/aws/credential-daemon/issues/36
            const isOver =
              judged === "refused" &&
              status === BAD_REQUEST &&
              code === "invalid_request";
            return yield* renewalRefused(
              isOver ? "ended" : judged,
              code,
              say("identity-center.answered", {
                answer: statusSaid(status),
                reason: codeSaid(code),
              })
            );
          }
          const created = readCreated(text);
          return Option.isSome(created)
            ? tokensOf(created.value)
            : yield* unreadable(say("identity-center.what.token"));
        }),
        role: Effect.fnUntraced(function* role(input) {
          const url = new URL(`${input.portal}/federation/credentials`);
          url.searchParams.set("account_id", input.accountId);
          url.searchParams.set("role_name", input.role);
          const { status, text } = yield* exchange(
            HttpClientRequest.get(url).pipe(
              HttpClientRequest.acceptJson,
              HttpClientRequest.setHeader(
                "x-amz-sso_bearer_token",
                Redacted.value(input.token)
              )
            ),
            input.onRateLimit
          );
          if (status >= SERVER_ERROR || status === TOO_MANY) {
            return yield* oauthUnavailable(
              say("identity-center.portal-answered", {
                answer: statusSaid(status),
              })
            );
          }
          if (status !== 200) {
            return {
              _tag: "Refused",
              message: refusalOf(text).reason.text,
              status,
            } as const;
          }
          const answer = readRole(text);
          if (Option.isNone(answer)) {
            return yield* unreadable(
              say("identity-center.what.role-credentials")
            );
          }
          const keys = answer.value.roleCredentials;
          return {
            _tag: "Keys",
            keys: {
              accessKeyId: keys.accessKeyId,
              expiresAt: keys.expiration,
              secretAccessKey: Redacted.make(keys.secretAccessKey),
              sessionToken: Redacted.make(keys.sessionToken),
            },
          } as const;
        }),
        start: Effect.fnUntraced(function* start(input) {
          const registered = yield* post(input.region, "/client/register", {
            clientName: input.clientName,
            clientType: "public",
            scopes: input.scopes,
          });
          if (registered.status !== 200) {
            return yield* startFailed(
              registered.status,
              registered.text,
              false
            );
          }
          const app = readRegistered(registered.text);
          if (Option.isNone(app)) {
            return yield* unreadable(
              say("identity-center.what.client-registration")
            );
          }
          const started = yield* post(input.region, "/device_authorization", {
            clientId: app.value.clientId,
            clientSecret: app.value.clientSecret,
            startUrl: input.startUrl,
          });
          if (started.status !== 200) {
            return yield* startFailed(started.status, started.text, true);
          }
          const device = readStarted(started.text);
          if (Option.isNone(device)) {
            return yield* unreadable(
              say("identity-center.what.device-authorization")
            );
          }
          // The person is sent to connect's own link, built from the parts of AWS's it knows.
          const { userCode, verificationUri, verificationUriComplete } =
            device.value;
          if (!isUserCode(userCode)) {
            return yield* oauthUnavailable(say("identity-center.code-not-aws"));
          }
          const given =
            verificationUriComplete === undefined
              ? [verificationUri]
              : [verificationUriComplete, verificationUri];
          const known = given.find(
            (each) => deviceLink(each, userCode) !== undefined
          );
          const link =
            known === undefined ? undefined : deviceLink(known, userCode);
          if (known === undefined || link === undefined) {
            const why = new Set(
              given.map((each) => refusedLink(each, input.startUrl))
            );
            yield* Effect.logWarning(
              `AWS's sign-in link refused: ${[...why].join("; ")}`
            );
            return yield* oauthUnavailable(say("identity-center.link-not-aws"));
          }
          const unknown = leftOut(known);
          if (unknown > 0) {
            yield* Effect.logWarning(
              `AWS's sign-in link shown without ${unknown} of its parts, which connect does not know`
            );
          }
          return {
            client: {
              expiresAt: app.value.clientSecretExpiresAt * 1000,
              id: app.value.clientId,
              secret: Redacted.make(app.value.clientSecret),
            },
            deviceCode: Redacted.make(device.value.deviceCode),
            expiresInSeconds: device.value.expiresIn,
            intervalSeconds: device.value.interval ?? 5,
            link,
            userCode,
          };
        }),
      });
    })
  );
