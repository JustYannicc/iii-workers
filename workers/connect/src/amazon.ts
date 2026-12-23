import { Context, Effect, Layer, Option, Redacted, Schema } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";

import { readAnswerJson } from "./answer-json.ts";
import { offline, limitsCallers } from "./check-retry.ts";
import type { AmazonService } from "./contracts.ts";
import { oauthRejected, oauthUnavailable, renewalRefused } from "./failures.ts";
import { safeIdentity } from "./identity-filter.ts";
import type { OAuthRejected } from "./oauth-rejected.ts";
import type { OAuthUnavailable } from "./oauth-unavailable.ts";
import type { Tokens } from "./oauth.ts";
import { errorName, judgeRenewal } from "./renewal-answer.ts";
import { codeOf, kindSaid, say, statusSaid } from "./said.ts";
import type { Code, Said } from "./said.ts";
// Amazon's device registration as connect speaks to it, the requests mkb79/Audible sends: a code
// pair (/auth/create/codepair), the registration asked with it until the person enters the code
// (/auth/register), renewing the access token (/auth/token) and removing the device
// (/auth/deregister, this device only). Every request goes to api.<domain> and nowhere else.
import { traceWithoutUrl } from "./traced.ts";

/** Where Amazon's device API is for a domain: Amazon's own, or a stand-in's in a test. */
export const amazonApi = (domain: string) => `https://api.${domain}`;

const TIMEOUT = "30 seconds";
const SERVER_ERROR = 500;
const TOO_MANY = 429;
const UNAUTHORIZED = 401;
const OK = 200;

// The token kinds the code-pair registration asks for: the list mkb79/Audible confirmed live.
// Only the bearer and mac_dms tokens are kept; the website cookies are dropped as they come.
const TOKEN_TYPES = ["bearer", "mac_dms", "website_cookies"] as const;

/** What a device registration says about the app and the device, from the service's description. */
export interface Profile {
  readonly appName: string;
  readonly appVersion: string;
  readonly deviceModel: string;
  readonly deviceName: string;
  readonly deviceType: string;
  readonly osVersion: string;
  readonly softwareVersion: string;
  readonly userAgent: string | undefined;
}

export const profileOf = ({ auth }: AmazonService): Profile => ({
  appName: auth.app_name,
  appVersion: auth.app_version,
  deviceModel: auth.device_model,
  deviceName: auth.device_name ?? auth.app_name,
  deviceType: auth.device_type,
  osVersion: auth.os_version,
  softwareVersion: auth.software_version,
  userAgent: auth.user_agent,
});

/** A code the person enters at Amazon, and the private half connect registers with. */
export interface CodePair {
  readonly publicCode: string;
  readonly privateCode: Redacted.Redacted;
  readonly expiresInSeconds: number;
  readonly intervalSeconds: number;
}

/** A registered device: its tokens and keys, and whose and which device it is. */
export interface Registered {
  readonly tokens: Tokens;
  readonly adpToken: Redacted.Redacted;
  readonly privateKey: Redacted.Redacted;
  /** Amazon's customer id. Amazon's name for the customer is never read: an account shows its own. */
  readonly customer: { readonly id: string };
  readonly serial: string;
  readonly type: string;
}

export type Polled =
  | { readonly _tag: "Pending" }
  | { readonly _tag: "Retry" }
  | { readonly _tag: "Done"; readonly registered: Registered };

type Failure = OAuthRejected | OAuthUnavailable;

export interface AmazonCalls {
  readonly codePair: (input: {
    readonly domain: string;
    readonly profile: Profile;
    readonly serial: string;
  }) => Effect.Effect<CodePair, Failure>;
  readonly register: (input: {
    readonly domain: string;
    readonly profile: Profile;
    readonly serial: string;
    readonly pair: CodePair;
  }) => Effect.Effect<Polled, Failure>;
  readonly refresh: (input: {
    readonly domain: string;
    readonly profile: Profile;
    readonly refreshToken: Redacted.Redacted;
  }) => Effect.Effect<Tokens, Failure>;
  /** Removes this device at Amazon, never the account's other devices. */
  readonly deregister: (input: {
    readonly domain: string;
    readonly token: Redacted.Redacted;
  }) => Effect.Effect<void, Failure>;
}

export class Amazon extends Context.Service<Amazon, AmazonCalls>()(
  "connect/Amazon"
) {}

/** A number Amazon may send as text, as expires_in. */
const Seconds = Schema.Union([Schema.Finite, Schema.FiniteFromString]);

const reading = <A>(schema: Schema.Codec<A, unknown>) => {
  const decode = Schema.decodeUnknownOption(schema);
  return (text: string): Option.Option<A> => {
    const answer = readAnswerJson(text);
    return "unread" in answer ? Option.none() : decode(answer.json);
  };
};

const readPair = reading(
  Schema.Struct({
    expires_in: Seconds,
    polling_interval_in_seconds: Seconds,
    private_code: Schema.NonEmptyString,
    public_code: Schema.NonEmptyString,
  })
);
const readRegistered = reading(
  Schema.Struct({
    response: Schema.Struct({
      success: Schema.Struct({
        extensions: Schema.Struct({
          // Only the customer id: Amazon's name for the customer is never read.
          customer_info: Schema.Struct({ user_id: Schema.NonEmptyString }),
          device_info: Schema.Struct({
            device_serial_number: Schema.NonEmptyString,
            device_type: Schema.NonEmptyString,
          }),
        }),
        tokens: Schema.Struct({
          bearer: Schema.Struct({
            access_token: Schema.NonEmptyString,
            expires_in: Seconds,
            refresh_token: Schema.NonEmptyString,
          }),
          mac_dms: Schema.Struct({
            adp_token: Schema.NonEmptyString,
            device_private_key: Schema.NonEmptyString,
          }),
        }),
      }),
    }),
  })
);
const readRenewed = reading(
  Schema.Struct({ access_token: Schema.NonEmptyString, expires_in: Seconds })
);
// Amazon's error: a code as text, or an object naming it under one of several fields.
const ErrorField = Schema.Union([
  Schema.String,
  Schema.Struct({
    code: Schema.optionalKey(Schema.String),
    error: Schema.optionalKey(Schema.String),
    error_code: Schema.optionalKey(Schema.String),
    type: Schema.optionalKey(Schema.String),
  }),
]);
type AmazonError = typeof ErrorField.Type;
const isText = Schema.is(Schema.String);
const readError = reading(
  Schema.Struct({
    error: Schema.optionalKey(ErrorField),
    error_description: Schema.optionalKey(Schema.String),
    response: Schema.optionalKey(
      Schema.Struct({ error: Schema.optionalKey(ErrorField) })
    ),
  })
);

const codeIn = (error: AmazonError): string | undefined =>
  isText(error)
    ? error
    : (error.code ?? error.error_code ?? error.error ?? error.type);

/**
 * The error Amazon's refusal names, as mkb79/Audible reads it (error_code in _registration.py):
 * `error` at the top or under `response`, a string or an object's code.
 */
const nameIn = (text: string): string | undefined => {
  const answer = Option.getOrUndefined(readError(text));
  const error = answer?.error ?? answer?.response?.error;
  return error === undefined ? undefined : codeIn(error);
};

/** That error, lower-cased, as connect keeps a code. */
export const errorCode = (text: string): Code | undefined => {
  const name = nameIn(text);
  return name === undefined ? undefined : codeOf(name);
};

/** Why Amazon refused, in connect's words: its description may echo what the request carried. */
const reasonOf = (status: number, text: string): Said => {
  const code = errorCode(text);
  // A code codeOf kept: one connect knows, or `unknown`.
  return code === undefined
    ? say("amazon.answered", { answer: statusSaid(status) })
    : say("amazon.answered-code", { answer: statusSaid(status), code });
};

/** A refusal as connect's own: lasting for a 4xx but 429, passing otherwise. */
const failed = (status: number, text: string): Failure =>
  status >= SERVER_ERROR || status === TOO_MANY
    ? oauthUnavailable(reasonOf(status, text))
    : oauthRejected(
        errorCode(text) ?? codeOf(undefined),
        reasonOf(status, text)
      );

const unreadable = (what: Said) =>
  oauthUnavailable(say("amazon.unreadable", { what }));

const tokensOf = (
  access: string,
  seconds: number,
  refresh: string | undefined
): Tokens => ({
  accessToken: Redacted.make(access),
  expiresIn: Option.some(seconds),
  refreshToken: Option.map(Option.fromUndefinedOr(refresh), Redacted.make),
  scopes: Option.none(),
});

/** What the device-code requests send: a code pair's ask, or a registration. */
type DeviceBody =
  | {
      readonly code_data: Readonly<Record<string, string>>;
      readonly code_properties: Readonly<Record<string, string>>;
    }
  | {
      readonly auth_data: {
        readonly code_pair: Readonly<Record<string, string>>;
        readonly use_global_authentication: string;
      };
      readonly cookies: {
        readonly domain: string;
        readonly website_cookies: readonly string[];
      };
      readonly registration_data: Readonly<Record<string, string>>;
      readonly requested_extensions: readonly string[];
      readonly requested_token_type: readonly string[];
    };

/** A JSON request of the device-code kind, with the headers the app sends with it. */
const deviceRequest = (
  url: string,
  domain: string,
  profile: Profile,
  body: DeviceBody
) => {
  const base = HttpClientRequest.post(url).pipe(
    HttpClientRequest.acceptJson,
    HttpClientRequest.setHeader("x-amzn-identity-auth-domain", `api.${domain}`),
    HttpClientRequest.bodyJsonUnsafe(body)
  );
  return profile.userAgent === undefined
    ? base
    : base.pipe(HttpClientRequest.setHeader("user-agent", profile.userAgent));
};

/** Connect's client of Amazon's device API; `api` says where a domain's API is. */
export const amazonLayer = (
  api: (domain: string) => string = amazonApi
): Layer.Layer<Amazon, never, HttpClient.HttpClient> =>
  Layer.effect(
    Amazon,
    Effect.gen(function* amazon() {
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
          Effect.provideService(HttpClient.TracerDisabledWhen, () => true),
          // The transport's own message names the address and its text, so only the kind is said.
          Effect.mapError((failure) =>
            oauthUnavailable(
              offline(failure)
                ? say("check.offline")
                : say("amazon.not-answered", {
                    why: kindSaid(
                      failure._tag === "TimeoutError" ? "timeout" : "transport"
                    ),
                  })
            )
          )
        );

      return Amazon.of({
        codePair: Effect.fnUntraced(function* codePair(input) {
          const { status, text } = yield* exchange(
            deviceRequest(
              `${api(input.domain)}/auth/create/codepair`,
              input.domain,
              input.profile,
              {
                code_data: {
                  device_serial: input.serial,
                  device_type: input.profile.deviceType,
                  domain: "Device",
                },
                code_properties: { code_duration: "600", code_length: "5" },
              }
            )
          );
          if (status !== OK || errorCode(text) !== undefined) {
            return yield* failed(status, text);
          }
          const pair = readPair(text);
          if (Option.isNone(pair)) {
            return yield* unreadable(say("amazon.what.code"));
          }
          const { value } = pair;
          if (value.expires_in <= 0 || value.polling_interval_in_seconds <= 0) {
            return yield* unreadable(say("amazon.what.code-lifetime"));
          }
          return {
            expiresInSeconds: value.expires_in,
            intervalSeconds: Math.max(1, value.polling_interval_in_seconds),
            privateCode: Redacted.make(value.private_code),
            publicCode: value.public_code,
          };
        }),
        deregister: Effect.fnUntraced(function* deregister({ domain, token }) {
          const { status, text } = yield* exchange(
            HttpClientRequest.post(`${api(domain)}/auth/deregister`).pipe(
              HttpClientRequest.acceptJson,
              HttpClientRequest.setHeader(
                "x-amz-access-token",
                Redacted.value(token)
              ),
              // This device only: true would sign the person's phone out too.
              HttpClientRequest.bodyJsonUnsafe({
                deregister_all_existing_accounts: false,
              })
            )
          );
          if (status !== OK) {
            return yield* failed(status, text);
          }
        }),
        refresh: Effect.fnUntraced(function* refresh(input) {
          const { limited, status, text } = yield* exchange(
            HttpClientRequest.post(`${api(input.domain)}/auth/token`).pipe(
              HttpClientRequest.acceptJson,
              HttpClientRequest.bodyUrlParams({
                app_name: input.profile.appName,
                app_version: input.profile.appVersion,
                requested_token_type: "access_token",
                source_token: Redacted.value(input.refreshToken),
                source_token_type: "refresh_token",
              })
            )
          );
          if (status !== OK) {
            const error = nameIn(text);
            return yield* renewalRefused(
              // A device removed at Amazon: its refresh token is said to be no token.
              error !== undefined && errorName(error) === "invalid_token"
                ? "ended"
                : judgeRenewal({ error, limited, status }),
              errorCode(text) ?? codeOf(undefined),
              reasonOf(status, text)
            );
          }
          const renewed = readRenewed(text);
          return Option.isSome(renewed)
            ? tokensOf(
                renewed.value.access_token,
                renewed.value.expires_in,
                undefined
              )
            : yield* unreadable(say("amazon.what.token"));
        }),
        register: Effect.fnUntraced(function* register(input) {
          const { profile } = input;
          const { status, text } = yield* exchange(
            deviceRequest(
              `${api(input.domain)}/auth/register`,
              input.domain,
              profile,
              {
                auth_data: {
                  code_pair: {
                    private_code: Redacted.value(input.pair.privateCode),
                    public_code: input.pair.publicCode,
                  },
                  use_global_authentication: "true",
                },
                cookies: { domain: `.${input.domain}`, website_cookies: [] },
                registration_data: {
                  app_name: profile.appName,
                  app_version: profile.appVersion,
                  device_model: profile.deviceModel,
                  device_name: profile.deviceName,
                  device_serial: input.serial,
                  device_type: profile.deviceType,
                  domain: "Device",
                  os_version: profile.osVersion,
                  software_version: profile.softwareVersion,
                },
                requested_extensions: ["device_info", "customer_info"],
                requested_token_type: TOKEN_TYPES,
              }
            )
          ).pipe(
            // A request that did not get through is asked again, as an overloaded Amazon is.
            Effect.catchTag("OAuthUnavailable", () =>
              Effect.succeed({ status: SERVER_ERROR, text: "" })
            )
          );
          if (status === TOO_MANY || status >= SERVER_ERROR) {
            return { _tag: "Retry" } as const;
          }
          // Until the person enters the code, Amazon answers 401 Unauthorized: the one answer
          // mkb79/Audible has seen while waiting (classify_poll). Anything else ends the wait.
          if (status === UNAUTHORIZED && errorCode(text) === "unauthorized") {
            return { _tag: "Pending" } as const;
          }
          if (status !== OK) {
            return yield* failed(status, text);
          }
          const read = readRegistered(text);
          if (Option.isNone(read)) {
            return yield* unreadable(say("amazon.what.registration"));
          }
          const { extensions, tokens } = read.value.response.success;
          const device = extensions.device_info;
          if (device.device_serial_number !== input.serial) {
            return yield* oauthRejected(
              codeOf("other_device"),
              say("amazon.other-device")
            );
          }
          // Who it is, only in a shape connect keeps and holding nothing of what came with it.
          const customer = safeIdentity(
            {
              id: extensions.customer_info.user_id,
              name: extensions.customer_info.user_id,
            },
            [
              tokens.mac_dms.adp_token,
              tokens.mac_dms.device_private_key,
              tokens.bearer.access_token,
              tokens.bearer.refresh_token,
            ]
          );
          if (customer === undefined) {
            return yield* oauthRejected(
              codeOf("unknown_customer"),
              say("amazon.unkept-customer")
            );
          }
          return {
            _tag: "Done",
            registered: {
              adpToken: Redacted.make(tokens.mac_dms.adp_token),
              customer: { id: customer.id },
              privateKey: Redacted.make(tokens.mac_dms.device_private_key),
              serial: device.device_serial_number,
              tokens: tokensOf(
                tokens.bearer.access_token,
                tokens.bearer.expires_in,
                tokens.bearer.refresh_token
              ),
              type: device.device_type,
            },
          } as const;
        }),
      });
    })
  );
