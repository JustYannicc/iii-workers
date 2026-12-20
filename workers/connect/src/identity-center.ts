import { Context, Effect, Layer, Option, Redacted, Schema } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";

import { isRegion } from "./addresses.ts";
import { readAnswerJson } from "./answer-json.ts";
import { oauthRejected, oauthUnavailable } from "./failures.ts";
import type { OAuthRejected } from "./oauth-rejected.ts";
import type { OAuthUnavailable } from "./oauth-unavailable.ts";
import type { Tokens } from "./oauth.ts";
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
    error: Schema.optionalKey(Schema.String),
    error_description: Schema.optionalKey(Schema.String),
    message: Schema.optionalKey(Schema.String),
  })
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

/** What AWS's refusal says, by its code alone: its description and message are AWS's words. */
const refusalOf = (text: string) => {
  const code = codeOf(Option.getOrUndefined(readRefusal(text))?.error);
  return { code, reason: codeSaid(code) };
};

const SERVER_ERROR = 500;
const TOO_MANY = 429;

/** A refusal of the OIDC API as connect's own: lasting for a 4xx, passing otherwise. */
const failed = (status: number, text: string): Failure => {
  const { code, reason } = refusalOf(text);
  return status >= SERVER_ERROR || status === TOO_MANY
    ? oauthUnavailable(
        say("identity-center.answered", {
          answer: statusSaid(status),
          reason,
        })
      )
    : oauthRejected(code, reason);
};

const unreadable = (what: Said) =>
  oauthUnavailable(say("identity-center.unreadable", { what }));

/**
 * The hosts AWS shows its sign-in pages at: its own domains, over https. A dual-stack portal's
 * pages are at <instance>.portal.<region>.app.aws, its device pages at device.sso.<region>.api.aws.
 */
const AWS_HOSTS = [".amazonaws.com", ".awsapps.com", ".app.aws", ".api.aws"];

/** Whether a link AWS handed back is one of AWS's pages: https, at a host of AWS's own domains. */
export const isAwsLink = (link: string): boolean => {
  if (!URL.canParse(link)) {
    return false;
  }
  const { hostname, password, port, protocol, username } = new URL(link);
  return (
    protocol === "https:" &&
    username === "" &&
    password === "" &&
    port === "" &&
    AWS_HOSTS.some((suffix) => hostname.toLowerCase().endsWith(suffix))
  );
};

/** A user code as AWS hands one out (WXYZ-1234): letters and digits in dash-joined groups. */
const USER_CODE = /^[A-Za-z0-9]{1,16}(?:-[A-Za-z0-9]{1,16}){0,3}$/u;

/** The longest user code connect shows. */
const MOST_USER_CODE = 32;

/** Whether a user code is one connect shows: letters, digits and dashes, at most 32. */
export const isUserCode = (code: string): boolean =>
  code.length <= MOST_USER_CODE && USER_CODE.test(code);

/**
 * The page connect sends the person to, built in AWS's form (`https://<host>/?user_code=<code>`)
 * from the host of the verification page AWS named and the user code it handed out. Nothing
 * else of AWS's links (a path, another query, a fragment) is passed on; a host that is not one
 * of AWS's, or a code that is not a user code, gives no link.
 */
export const deviceLink = (
  verificationUri: string,
  userCode: string
): string | undefined => {
  if (!(isAwsLink(verificationUri) && isUserCode(userCode))) {
    return undefined;
  }
  const link = new URL(`https://${new URL(verificationUri).hostname}/`);
  link.searchParams.set("user_code", userCode);
  return link.href;
};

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
      const exchange = (request: HttpClientRequest.HttpClientRequest) =>
        traceWithoutUrl(
          request.method,
          undefined,
          client.execute(request)
        ).pipe(
          Effect.flatMap((response) =>
            response.text.pipe(
              Effect.map((text) => ({ status: response.status, text }))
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
              say("identity-center.not-answered", {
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
          const { status, text } = yield* post(input.region, "/token", {
            clientId: input.clientId,
            clientSecret: Redacted.value(input.clientSecret),
            grantType: "refresh_token",
            refreshToken: Redacted.value(input.refreshToken),
          });
          if (status !== 200) {
            return yield* failed(status, text);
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
            )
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
            return yield* failed(registered.status, registered.text);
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
            return yield* failed(started.status, started.text);
          }
          const device = readStarted(started.text);
          if (Option.isNone(device)) {
            return yield* unreadable(
              say("identity-center.what.device-authorization")
            );
          }
          // The person is sent to this link: built from the host of one of AWS's own pages and the
          // user code alone, never with the path or query AWS's link carried.
          if (!isUserCode(device.value.userCode)) {
            return yield* oauthUnavailable(say("identity-center.code-not-aws"));
          }
          const link = deviceLink(
            device.value.verificationUri,
            device.value.userCode
          );
          if (link === undefined) {
            return yield* oauthUnavailable(say("identity-center.link-not-aws"));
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
            userCode: device.value.userCode,
          };
        }),
      });
    })
  );
