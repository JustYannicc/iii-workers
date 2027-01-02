// Calls to an instance's management API: reads (GET), and the few writes the accounts page makes
// (enable, disable, remove, sign in, use a limit reset), each one explicit at its call site.
import { createHash } from "node:crypto";

import * as NodeHttpClient from "@effect/platform-node/NodeHttpClient";
import {
  Clock,
  Context,
  Duration,
  Effect,
  Layer,
  Redacted,
  Schema,
  Semaphore,
  Stream,
} from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import type { HttpClientError, HttpClientResponse } from "effect/http";
import { resolveSecret } from "iii-effect-adapters/secrets";

import {
  AllowedDestinations,
  findInstance,
  requireKeyDestination,
  socketsOf,
} from "./destinations.ts";
import { enteredKeysCounter } from "./entered-keys.ts";
import {
  InstanceUnreachable,
  KeyUnavailable,
  KeyUnread,
  ManagementClosed,
  ManagementRefused,
  UnexpectedAnswer,
  UnknownInstance,
} from "./failures.ts";
import { readError } from "./fields.ts";
import { settings } from "./settings.ts";

export const USAGE_PAGE_SIZE = 200;
const REFUSED_MINUTES = 30;
/** Refusals by one proxy after which no refused key is sent again: a new one may be wrong once. */
const MOST_REFUSALS = 3;
/** CLIProxyAPI forgets an address's refusals two hours after the last, looking once an hour. */
const FORGOTTEN_MINUTES = 200;

const minutesMs = (minutes: number) =>
  Duration.toMillis(Duration.minutes(minutes));

/** What `secrets::resolve` answers when no key can be used: any other code may pass by itself. */
const NO_KEY = new Set([
  "INVALID_REFERENCE",
  "SECRET_FORBIDDEN",
  "SECRET_NOT_FOUND",
]);

type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
/** The proxy serves its configuration by path under v8, everything else under v0. */
type Api = "v0" | "v8";

interface RequestOptions {
  readonly api?: Api;
  readonly query?: Readonly<Record<string, string>>;
  readonly body?: unknown;
  /** How long this one may take, when the proxy itself waits longer than `requestSeconds`. */
  readonly seconds?: number;
}

/** A response, read whole. */
interface Raw {
  readonly headers: Readonly<Record<string, string | undefined>>;
  readonly status: number;
  readonly text: string;
}

/**
 * The guard on management keys, by the proxy's address and a hash of the key, for the life of the process.
 *
 * CLIProxyAPI bans an address for 30 minutes after 5 refused management keys (v8.1.14 to
 * v8.1.17, `authenticateManagementKey`). So a key the proxy has not accepted yet goes out on one
 * request at a time, and a key it refused is not sent again for 30 minutes: the read fails at
 * once, saying so. A rotated key is a different key and is tried. Once a key is accepted its
 * reads run in parallel; if the proxy then starts refusing it, the requests already on their way
 * are the most that can be refused before the guard closes again.
 *
 * The proxy adds up refusals of any key until two quiet hours have passed. So once one refused
 * three, a refused key waits until those are forgotten, however often it is asked about, and
 * whichever instance names it. Only a success shows that a key was accepted: a 404 or a 502 can
 * come before anybody looked at it.
 */
export class ManagementKeys extends Context.Service<
  ManagementKeys,
  {
    readonly guard: <A extends Pick<Raw, "status">, E, R>(
      at: { readonly instance: string; readonly url: string },
      key: string,
      send: Effect.Effect<A, E, R>
    ) => Effect.Effect<A, E | ManagementRefused, R>;
  }
>()("gateway/ManagementKeys") {
  static readonly layer = Layer.sync(ManagementKeys, () => {
    const keys = new Map<
      string,
      {
        accepted: boolean;
        refusedAt: number | undefined;
        readonly gate: Semaphore.Semaphore;
      }
    >();
    /** What each proxy refused since it last accepted a key or forgot, and when last. */
    const refusals = new Map<string, { count: number; last: number }>();
    return {
      guard: ({ instance, url }, key, send) => {
        // With its path: one host can serve several proxies.
        const proxy = URL.canParse(url) ? managementBase(url, "v0") : url;
        const id = `${proxy}\u0000${createHash("sha256").update(key).digest("hex")}`;
        const state = keys.get(id) ?? {
          accepted: false,
          gate: Semaphore.makeUnsafe(1),
          refusedAt: undefined,
        };
        keys.set(id, state);
        const once = Effect.gen(function* guarded() {
          const now = yield* Clock.currentTimeMillis;
          const before = refusals.get(proxy);
          if (
            state.refusedAt !== undefined &&
            (now < state.refusedAt + minutesMs(REFUSED_MINUTES) ||
              (!state.accepted &&
                before !== undefined &&
                before.count >= MOST_REFUSALS &&
                now < before.last + minutesMs(FORGOTTEN_MINUTES)))
          ) {
            return yield* new ManagementRefused({
              instance,
              reason:
                "this key was refused before and is not sent again yet; rotate it to try again",
              remembered: true,
              status: 401,
            });
          }
          const raw = yield* send;
          if (raw.status === 401) {
            state.accepted = false;
            const at = yield* Clock.currentTimeMillis;
            const known = refusals.get(proxy);
            const counted =
              known !== undefined &&
              at < known.last + minutesMs(FORGOTTEN_MINUTES)
                ? known.count
                : 0;
            refusals.set(proxy, { count: counted + 1, last: at });
            state.refusedAt = at;
          } else if (
            raw.status >= 200 &&
            raw.status < 300 &&
            // One refused while this was on its way is the newer word.
            refusals.get(proxy) === before
          ) {
            state.accepted = true;
            // The proxy starts its count again.
            refusals.delete(proxy);
          }
          return raw;
        });
        return state.accepted ? once : state.gate.withPermits(1)(once);
      },
    };
  });
}

/** The base every path is added to: the configured address, without a management path of its own. */
export const managementBase = (url: string, api: Api) =>
  `${new URL(url).href.replace(/\/+$/u, "").replace(/\/v0\/management$/u, "")}/${api}/management/`;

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
    const instance = findInstance(instances, name);
    if (instance === undefined) {
      return yield* new UnknownInstance({
        instance: name ?? "",
        known: instances.map((candidate) => candidate.name),
      });
    }
    yield* requireKeyDestination(
      instance.name,
      "management",
      instance.url,
      instance.managementKey
    );
    const keys = yield* ManagementKeys;
    const client = yield* HttpClient.HttpClient;
    const { socket: socketPath, socketSecret } =
      socketsOf(yield* AllowedDestinations, instance.name).management ?? {};
    /** One whole exchange, by the worker's own client or through a door's Unix socket alone. */
    const reach = <A, E>(
      whole: Effect.Effect<A, E, HttpClient.HttpClient>
    ): Effect.Effect<A, E> =>
      socketPath === undefined
        ? Effect.provideService(whole, HttpClient.HttpClient, client)
        : Effect.provide(
            whole,
            NodeHttpClient.layerUndiciOptions({ connect: { socketPath } })
          );
    const key = yield* resolveSecret(
      socketPath === undefined || socketSecret === undefined
        ? instance.managementKey
        : `secret://${socketSecret}`
    ).pipe(
      Effect.mapError(({ code }) =>
        NO_KEY.has(code)
          ? new KeyUnavailable({ code, instance: instance.name })
          : new KeyUnread({ code, instance: instance.name })
      )
    );
    const value = Redacted.value(key);
    if (value.trim() === "") {
      return yield* new KeyUnavailable({
        code: "EMPTY_KEY",
        instance: instance.name,
      });
    }
    // What a door refuses says nothing about the keys of the proxy behind the address.
    const guarded = {
      instance: instance.name,
      url:
        socketPath === undefined
          ? instance.url
          : `http://socket${encodeURI(socketPath)}`,
    };
    const unreachable = (reason: string) =>
      new InstanceUnreachable({ instance: instance.name, reason });

    const exchange = <A>(
      method: Method,
      path: string,
      {
        api = "v0",
        body,
        query = {},
        seconds = requestSeconds,
      }: RequestOptions,
      take: (
        response: HttpClientResponse.HttpClientResponse
      ) => Effect.Effect<A, HttpClientError.HttpClientError>
    ) =>
      HttpClient.execute(
        HttpClientRequest.make(method)(
          `${managementBase(instance.url, api)}${path}`
        ).pipe(
          HttpClientRequest.bearerToken(value),
          HttpClientRequest.setUrlParams(
            Object.fromEntries(
              Object.entries(query).map(([param, v]) => [
                param,
                Redacted.make(v),
              ])
            )
          ),
          (request) =>
            body === undefined
              ? request
              : HttpClientRequest.bodyJsonUnsafe(request, body)
        )
      ).pipe(
        Effect.provideService(FetchHttpClient.RequestInit, {
          redirect: "error",
        }),
        // One limit for the whole answer: the headers and the body.
        Effect.flatMap(take),
        reach,
        Effect.timeoutOrElse({
          duration: Duration.seconds(seconds),
          orElse: () =>
            Effect.fail(unreachable(`no answer within ${seconds} seconds`)),
        }),
        Effect.catchTag("HttpClientError", (failure) =>
          Effect.fail(unreachable(transportReason(failure.reason)))
        )
      );

    const send = (method: Method, path: string, options: RequestOptions) =>
      exchange(method, path, options, (response) =>
        response.text.pipe(
          Effect.map((text): Raw => ({
            headers: response.headers,
            status: response.status,
            text,
          }))
        )
      );

    const request = <A>(
      method: Method,
      path: string,
      schema: Schema.Decoder<A>,
      options: RequestOptions = {}
    ) =>
      Effect.gen(function* requestManagement() {
        const { headers, status, text } = yield* keys.guard(
          guarded,
          value,
          send(method, path, options)
        );
        const reason = readError(text) ?? "no reason given";
        if (status === 403) {
          // It refuses management from here (remote management off) or has banned this
          // address; its reason says which.
          return yield* new ManagementClosed({
            instance: instance.name,
            reason,
            status,
          });
        }
        if (status === 401) {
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
        const decoded = yield* Schema.decodeUnknownEffect(schema)(json).pipe(
          Effect.mapError(() => unexpected("not the shape of CLIProxyAPI v8.1"))
        );
        return { body: decoded, headers };
      });

    /** GET: reads only. */
    const read = <A>(
      path: string,
      schema: Schema.Decoder<A>,
      query: Readonly<Record<string, string>> = {},
      api: Api = "v0"
    ) => request("GET", path, schema, { api, query });

    /**
     * The API keys entered at the proxy, counted, with the status of its answer. That answer holds the
     * keys themselves, so it is never read whole and nothing of it is in what comes back: without
     * counts it could not be read.
     */
    const enteredKeys = keys
      .guard(
        guarded,
        value,
        exchange("GET", "api-key-usage", {}, ({ status, stream }) => {
          const counter = enteredKeysCounter();
          const isAnswer = status >= 200 && status < 300;
          return stream.pipe(
            Stream.runForEachWhile((piece) =>
              Effect.sync(() => isAnswer && counter.feed(piece))
            ),
            Effect.map(() => ({ counts: counter.counts(), status }))
          );
        })
      )
      .pipe(
        Effect.catch(() =>
          Effect.succeed({ counts: undefined, status: undefined })
        )
      );

    /**
     * A change to the proxy (an account enabled, removed, signed in). Never retried: a write whose
     * answer is lost is reported as unreachable, and the caller reads the proxy again to see.
     */
    const write = <A>(
      method: Exclude<Method, "GET">,
      path: string,
      schema: Schema.Decoder<A>,
      options: RequestOptions = {}
    ) => request(method, path, schema, options);

    // Reading removes records. Bind this operation to the transport chosen above,
    // even if the instance switches back to its plain origin during the call.
    const usageQueue =
      socketPath === undefined
        ? undefined
        : keys
            .guard(
              guarded,
              value,
              send("GET", "observability/usage/queue", {
                api: "v8",
                query: { count: String(USAGE_PAGE_SIZE) },
              })
            )
            .pipe(
              Effect.map(({ status, text }) => ({
                status,
                text: status === 200 ? text : "",
              }))
            );

    return { enteredKeys, instance, read, usageQueue, write };
  });

/** An instance connected for one invocation. */
export type Connection = Effect.Success<ReturnType<typeof connect>>;
