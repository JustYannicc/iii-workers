// Reads of an instance's management API. GET only: nothing here can change the proxy.
import { createHash } from "node:crypto";

import {
  Clock,
  Context,
  Duration,
  Effect,
  Layer,
  Redacted,
  Schema,
  Semaphore,
} from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import { resolveSecret } from "iii-effect-adapters/secrets";

import {
  InstanceUnreachable,
  KeyUnavailable,
  ManagementRefused,
  UnexpectedAnswer,
  UnknownInstance,
} from "./contracts.ts";
import { readError } from "./fields.ts";
import type { Instance } from "./settings.ts";
import { settings } from "./settings.ts";

const REFUSED_MINUTES = 30;

/** A response, read whole. */
interface Raw {
  readonly headers: Readonly<Record<string, string | undefined>>;
  readonly status: number;
  readonly text: string;
}

/**
 * The guard on management keys, by instance and a hash of the key, for the life of the process.
 *
 * CLIProxyAPI bans an address for 30 minutes after 5 refused management keys (v8.1.14 to
 * v8.1.17, `authenticateManagementKey`). So a key the proxy has not accepted yet goes out on one
 * request at a time, and a key it refused is not sent again for 30 minutes: the read fails at
 * once, saying so. A rotated key is a different key and is tried. Once a key is accepted its
 * reads run in parallel; if the proxy then starts refusing it, the requests already on their way
 * are the most that can be refused before the guard closes again.
 */
export class ManagementKeys extends Context.Service<
  ManagementKeys,
  {
    readonly guard: <E, R>(
      instance: string,
      key: string,
      send: Effect.Effect<Raw, E, R>
    ) => Effect.Effect<Raw, E | ManagementRefused, R>;
  }
>()("signalbox-gateway/ManagementKeys") {
  static readonly layer = Layer.sync(ManagementKeys, () => {
    const keys = new Map<
      string,
      {
        accepted: boolean;
        refusedUntil: number;
        readonly gate: Semaphore.Semaphore;
      }
    >();
    return {
      guard: (instance, key, send) => {
        const id = `${instance}\u0000${createHash("sha256").update(key).digest("hex")}`;
        const state = keys.get(id) ?? {
          accepted: false,
          gate: Semaphore.makeUnsafe(1),
          refusedUntil: 0,
        };
        keys.set(id, state);
        const once = Effect.gen(function* guarded() {
          if (state.refusedUntil > (yield* Clock.currentTimeMillis)) {
            return yield* new ManagementRefused({
              instance,
              reason: `this key was refused less than ${REFUSED_MINUTES} minutes ago; rotate it to try again`,
              remembered: true,
              status: 401,
            });
          }
          const raw = yield* send;
          if (raw.status === 401) {
            state.accepted = false;
            state.refusedUntil =
              (yield* Clock.currentTimeMillis) +
              Duration.toMillis(Duration.minutes(REFUSED_MINUTES));
          } else if (raw.status !== 403) {
            state.accepted = true;
          }
          return raw;
        });
        return state.accepted ? once : state.gate.withPermits(1)(once);
      },
    };
  });
}

/** The base every path is added to: the configured address, without a management path of its own. */
const managementBase = (url: string) =>
  `${url.replace(/\/+$/u, "").replace(/\/v0\/management$/u, "")}/v0/management/`;

/** A transport failure as its kind and code (ENOTFOUND, a certificate error), never with the address. */
const transportReason = (reason: {
  readonly _tag: string;
  readonly cause?: unknown;
}) => {
  const { cause } = reason;
  const inner =
    cause instanceof Error && cause.cause instanceof Error
      ? cause.cause
      : cause;
  const code =
    typeof inner === "object" && inner !== null && "code" in inner
      ? String(inner.code)
      : undefined;
  return code === undefined ? reason._tag : `${reason._tag} (${code})`;
};

/**
 * The instance a call names (or the first), with its key resolved once for the invocation. Its
 * `read` GETs `/v0/management/<path>` and decodes the JSON body with `schema`; it fails only with
 * what the contracts declare. Query values are sent Redacted, so they reach the proxy but not the
 * request's trace span (an account's file name holds its email); the key leaves only in the
 * Authorization header, which Effect's HTTP spans redact.
 */
export const connect = (name: string | undefined) =>
  Effect.gen(function* connectInstance() {
    const { instances, requestSeconds } = yield* settings.get;
    const instance: Instance | undefined =
      name === undefined
        ? instances[0]
        : instances.find((candidate) => candidate.name === name);
    if (instance === undefined) {
      return yield* new UnknownInstance({
        instance: name ?? "",
        known: instances.map((candidate) => candidate.name),
      });
    }
    const keys = yield* ManagementKeys;
    const client = yield* HttpClient.HttpClient;
    const key = yield* resolveSecret(instance.managementKey).pipe(
      Effect.mapError(
        (failure) =>
          new KeyUnavailable({ code: failure.code, instance: instance.name })
      )
    );
    const value = Redacted.value(key);
    if (value.trim() === "") {
      return yield* new KeyUnavailable({
        code: "EMPTY_KEY",
        instance: instance.name,
      });
    }
    const unreachable = (reason: string) =>
      new InstanceUnreachable({ instance: instance.name, reason });

    const send = (path: string, query: Readonly<Record<string, string>>) =>
      client
        .execute(
          HttpClientRequest.get(`${managementBase(instance.url)}${path}`).pipe(
            HttpClientRequest.bearerToken(value),
            HttpClientRequest.setUrlParams(
              Object.fromEntries(
                Object.entries(query).map(([param, v]) => [
                  param,
                  Redacted.make(v),
                ])
              )
            )
          )
        )
        .pipe(
          // One limit for the whole answer: the headers and the body.
          Effect.flatMap((response) =>
            response.text.pipe(
              Effect.map((text): Raw => ({
                headers: response.headers,
                status: response.status,
                text,
              }))
            )
          ),
          Effect.timeoutOrElse({
            duration: Duration.seconds(requestSeconds),
            orElse: () =>
              Effect.fail(
                unreachable(`no answer within ${requestSeconds} seconds`)
              ),
          }),
          Effect.catchTag("HttpClientError", (failure) =>
            Effect.fail(unreachable(transportReason(failure.reason)))
          )
        );

    const read = <A>(
      path: string,
      schema: Schema.Decoder<A>,
      query: Readonly<Record<string, string>> = {}
    ) =>
      Effect.gen(function* readManagement() {
        const { headers, status, text } = yield* keys.guard(
          instance.name,
          value,
          send(path, query)
        );
        const reason = readError(text) ?? "no reason given";
        if (status === 401 || status === 403) {
          // 401: the key is wrong. 403: the proxy refuses management from here (remote management
          // off, no key set) or has banned this address; its reason says which.
          return yield* new ManagementRefused({
            instance: instance.name,
            reason,
            remembered: false,
            status,
          });
        }
        const unexpected = (why: string) =>
          new UnexpectedAnswer({
            instance: instance.name,
            path,
            reason: why,
            status,
          });
        if (status < 200 || status >= 300) {
          return yield* unexpected(reason);
        }
        const json = yield* Effect.try({
          catch: () => unexpected("the answer is not JSON"),
          try: (): unknown => JSON.parse(text),
        });
        const body = yield* Schema.decodeUnknownEffect(schema)(json).pipe(
          Effect.mapError(() => unexpected("not the shape of CLIProxyAPI v8.1"))
        );
        return { body, headers };
      });

    return { instance, read };
  });

/** An instance connected for one invocation. */
export type Connection = Effect.Success<ReturnType<typeof connect>>;
