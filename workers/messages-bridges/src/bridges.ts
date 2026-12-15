// A mautrix bridge's provisioning API (bridgev2, v3), as the worker's own Matrix user, the bridge's
// admin: its logins, and the steps of signing one in. The bridge keeps each login's session in its
// own database; this worker holds only the shared secret it asks with.
// https://github.com/mautrix/go/blob/v0.33.0/bridgev2/matrix/provisioning.go
import { Effect, Schema } from "effect";
import { Refused } from "messages/backend";

import type { Bridge } from "./environment.ts";
import { BACKEND, json, part } from "./http.ts";
import type { Request, Where } from "./http.ts";
import { Machine, provisioning } from "./machine.ts";

const BASE = "/_matrix/provision/v3";
/** How long a request waits; starting a login connects to the network first. */
const SECONDS = 45;

export const Login = Schema.Struct({
  id: Schema.String,
  name: Schema.optionalKey(Schema.String),
  state: Schema.optionalKey(
    Schema.Struct({
      reason: Schema.optionalKey(Schema.String),
      state_event: Schema.optionalKey(Schema.String),
    })
  ),
});
export type BridgeLogin = typeof Login.Type;

const Whoami = Schema.Struct({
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

/** One step of a login, as the bridge gives it. */
export const LoginStep = Schema.Struct({
  complete: Schema.optionalKey(Schema.Struct({ user_login_id: Schema.String })),
  display_and_wait: Schema.optionalKey(
    Schema.Struct({
      data: Schema.optionalKey(Schema.String),
      type: Schema.String,
    })
  ),
  login_id: Schema.String,
  step_id: Schema.String,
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
  json(where, {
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

/** The bridge's logins for the worker's user, with each one's state. */
export const loginsOf = (bridge: Bridge) =>
  askBridge(bridge, { method: "GET", path: "/whoami" }, Whoami).pipe(
    Effect.map(({ logins }) => logins ?? [])
  );

/** The ways the bridge signs a login in. */
export const flowsOf = (bridge: Bridge) =>
  askBridge(bridge, { method: "GET", path: "/login/flows" }, Flows).pipe(
    Effect.map(({ flows }) => flows.map(({ id }) => id))
  );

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
