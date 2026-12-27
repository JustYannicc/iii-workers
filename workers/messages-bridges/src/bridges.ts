// A mautrix bridge's provisioning API (bridgev2, v3), as the worker's own Matrix user, the bridge's
// admin: its logins, and the steps of signing one in. The bridge keeps each login's session in its
// own database; this worker holds only the shared secret it asks with.
// https://github.com/mautrix/go/blob/v0.33.0/bridgev2/matrix/provisioning.go
import { Effect, Schema } from "effect";
import { Refused } from "messages/backend";

import type { Bridge } from "./environment.ts";
import { askJson, BACKEND, part } from "./http.ts";
import type { Request, Where } from "./http.ts";
import { Machine, provisioning } from "./machine.ts";

const BASE = "/_matrix/provision/v3";
/** How long a request waits; starting a login connects to the network first. */
const SECONDS = 45;

export const Login = Schema.Struct({
  id: Schema.String,
  name: Schema.optionalKey(Schema.String),
  profile: Schema.optionalKey(
    Schema.Struct({
      name: Schema.optionalKey(Schema.String),
      phone: Schema.optionalKey(Schema.String),
    })
  ),
  state: Schema.optionalKey(
    Schema.Struct({
      /** The bridge's own code for what is wrong (mautrix-go bridgev2/status, `BridgeState.Error`). */
      error: Schema.optionalKey(Schema.String),
      reason: Schema.optionalKey(Schema.String),
      /** When the bridge said so, in seconds since the epoch. */
      timestamp: Schema.optionalKey(Schema.Finite),
      state_event: Schema.optionalKey(Schema.String),
    })
  ),
});
export type BridgeLogin = typeof Login.Type;

const Whoami = Schema.Struct({
  /** What a message begins with that the bridge takes as an order to itself: `!wa`. */
  command_prefix: Schema.optionalKey(Schema.String),
  logins: Schema.NullOr(Schema.Array(Login)).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed([]))
  ),
});

const Flows = Schema.Struct({
  flows: Schema.Array(Schema.Struct({ id: Schema.String })),
});

export const InputField = Schema.Struct({
  id: Schema.String,
  name: Schema.optionalKey(Schema.String),
  options: Schema.optionalKey(Schema.Array(Schema.String)),
  type: Schema.String,
});

/** Where a browser finds one value a cookies step asks for: bridgev2's `LoginCookieFieldSource`. */
const CookieSource = Schema.Struct({
  cookie_domain: Schema.optionalKey(Schema.String),
  name: Schema.String,
  type: Schema.String,
});

/** One value a cookies step asks for, and where it may come from: bridgev2's `LoginCookieField`. */
export const CookieField = Schema.Struct({
  id: Schema.String,
  required: Schema.optionalKey(Schema.Boolean),
  sources: Schema.NullOr(Schema.Array(CookieSource)).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed([]))
  ),
});

/** The cookie a field may be taken from; none when it comes only from somewhere else in a page. */
export const cookieOf = (field: typeof CookieField.Type) =>
  field.sources?.find((each) => each.type === "cookie");

/** What a cookies step asks of a browser: bridgev2's `LoginCookiesParams`. */
export const CookiesParams = Schema.Struct({
  extract_js: Schema.optionalKey(Schema.String),
  fields: Schema.NullOr(Schema.Array(CookieField)).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed([]))
  ),
  hidden: Schema.optionalKey(Schema.Boolean),
  /** The step cannot be done without its script (bridgev2 from v0.34.0). */
  js_required: Schema.optionalKey(Schema.Boolean),
  url: Schema.String,
  user_agent: Schema.optionalKey(Schema.String),
  wait_for_url_pattern: Schema.optionalKey(Schema.String),
});

/**
 * One step of a login, as the bridge gives it.
 * https://github.com/mautrix/go/blob/v0.31.0/bridgev2/login.go
 */
export const LoginStep = Schema.Struct({
  complete: Schema.optionalKey(
    Schema.Struct({
      user_login_id: Schema.String.check(Schema.isPattern(/\S/u)),
    })
  ),
  instructions: Schema.optionalKey(Schema.String),
  cookies: Schema.optionalKey(CookiesParams),
  display_and_wait: Schema.optionalKey(
    Schema.Struct({
      data: Schema.optionalKey(Schema.String),
      type: Schema.String,
    })
  ),
  login_id: Schema.String,
  step_id: Schema.String,
  /** The step's transaction id: asking again with it answers the step after it, once more. */
  txn_id: Schema.optionalKey(Schema.String),
  type: Schema.String,
  user_input: Schema.optionalKey(
    Schema.Struct({ fields: Schema.Array(InputField) })
  ),
});
export type Step = typeof LoginStep.Type;

const Found = Schema.Struct({
  id: Schema.String,
  identifiers: Schema.optionalKey(Schema.NullOr(Schema.Array(Schema.String))),
  mxid: Schema.optionalKey(Schema.String),
  name: Schema.optionalKey(Schema.String),
});
const Results = Schema.Struct({
  results: Schema.NullOr(Schema.Array(Found)).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed([]))
  ),
});

const decoded =
  <A, I>(schema: Schema.Codec<A, I>, network: string) =>
  (body: Schema.Json) =>
    Schema.decodeUnknownEffect(schema)(body).pipe(
      Effect.mapError(
        () =>
          new Refused({
            backend: BACKEND,
            reason: `the ${network} bridge answered in a shape this version does not know`,
          })
      )
    );

type Asked = Omit<Request, "seconds"> & { readonly seconds?: number };

/** Asks a bridge as `user`, its secret already resolved: needs nothing of the worker. */
const askWith = <A, I>(
  bridge: Bridge,
  where: Where,
  user: string,
  request: Asked,
  schema: Schema.Codec<A, I>
) =>
  askJson(where, {
    ...request,
    path: `${BASE}${request.path}`,
    query: { ...request.query, user_id: user },
    seconds: request.seconds ?? SECONDS,
  }).pipe(Effect.flatMap(decoded(schema, bridge.network)));

/** Asks a bridge as the worker's own Matrix user. */
export const askBridge = <A, I>(
  bridge: Bridge,
  request: Asked,
  schema: Schema.Codec<A, I>
) =>
  Effect.gen(function* asking() {
    const { user } = yield* Machine;
    const where = yield* provisioning(bridge);
    return yield* askWith(bridge, where, user, request, schema);
  });

/** What the bridge says of itself to the worker's user: its logins and its command prefix. */
export const whoamiOf = (bridge: Bridge) =>
  askBridge(bridge, { method: "GET", path: "/whoami" }, Whoami).pipe(
    Effect.map(({ command_prefix, logins }) => ({
      logins: logins ?? [],
      prefix: command_prefix,
    }))
  );

/** The bridge's logins for the worker's user, with each one's state. */
export const loginsOf = (bridge: Bridge) =>
  whoamiOf(bridge).pipe(Effect.map(({ logins }) => logins));

/** The ways the bridge signs a login in, waiting `seconds` at most for its answer. */
export const flowsOf = (bridge: Bridge, seconds = SECONDS) =>
  askBridge(
    bridge,
    { method: "GET", path: "/login/flows", seconds },
    Flows
  ).pipe(Effect.map(({ flows }) => flows.map(({ id }) => id)));

/** Starts a login by one of its flows; its first step. */
export const startLogin = (bridge: Bridge, flow: string) =>
  askBridge(
    bridge,
    { json: {}, method: "POST", path: `/login/start/${part(flow)}` },
    LoginStep
  );

/**
 * Submits a step: a user_input step's answers, or a display_and_wait step, which the bridge holds
 * until something changes. Called with the secret already resolved, so it can run outside an
 * invocation while a person scans a code.
 */
export const submitStep = (
  bridge: Bridge,
  asking: { readonly where: Where; readonly user: string },
  step: Step,
  answers: Readonly<Record<string, string>>,
  seconds: number
) =>
  askWith(
    bridge,
    asking.where,
    asking.user,
    {
      json: answers,
      method: "POST",
      path: `/login/step/${part(step.login_id)}/${part(step.step_id)}/${part(step.type)}`,
      seconds,
    },
    LoginStep
  );

/** Where a step is submitted, under the bridge's address: the same path every submit takes. */
export const stepPath = (step: Step) =>
  `${BASE}/login/step/${part(step.login_id)}/${part(step.step_id)}/${part(step.type)}`;

/**
 * The step after one submitted elsewhere (a cookies step web-sessions handed over), asked again by
 * the submitted step's transaction id while the process is live: the bridge answers the step it went on to, and does not run
 * the submitted one again.
 * https://github.com/mautrix/go/blob/v0.31.0/bridgev2/matrix/provisioninglogin.go#L372-L376
 */
export const stepAfter = (
  bridge: Bridge,
  asking: { readonly where: Where; readonly user: string },
  submitted: Step & { readonly txn_id: string }
) =>
  askWith(
    bridge,
    asking.where,
    asking.user,
    {
      json: {},
      method: "POST",
      path: `/login/step/${part(submitted.login_id)}/${part(submitted.step_id)}/${part(submitted.type)}`,
      query: { txn_id: submitted.txn_id },
    },
    LoginStep
  );

/** Stops a login in progress. */
export const cancelLogin = (bridge: Bridge, process: string) =>
  askBridge(
    bridge,
    { json: {}, method: "POST", path: `/login/cancel/${part(process)}` },
    Schema.Unknown
  );

/** Logs a login out: the bridge forgets its session. */
export const logout = (bridge: Bridge, login: string) =>
  askBridge(
    bridge,
    { json: {}, method: "POST", path: `/logout/${part(login)}` },
    Schema.Unknown
  );

/** People a login can reach, by the bridge's search. */
export const searchPeople = (bridge: Bridge, login: string, query: string) =>
  askBridge(
    bridge,
    {
      json: { query },
      method: "POST",
      path: "/search_users",
      query: { login_id: login },
    },
    Results
  ).pipe(Effect.map(({ results }) => results ?? []));
