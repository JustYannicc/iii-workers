// The worker's functions on a test worker, with a stand-in for the secrets worker and an HTTP
// client that answers from a table instead of a proxy. Every request it sees is recorded.
import { Effect, Layer, Schema } from "effect";
import { HttpClient, HttpClientError, HttpClientResponse } from "effect/http";
import type { WideEvent } from "evlog";
import {
  defineFunction,
  implement,
  serve,
  testLayer,
  waitFor,
} from "iii-effect";
import type { IIIWorker } from "iii-effect";

import {
  removeAccountLive,
  setEnabledLive,
  signInCancelLive,
  signInFinishLive,
  signInStartLive,
  signInStatusLive,
} from "../src/account-actions.ts";
import {
  accountsListLive,
  modelsListLive,
  statusLive,
  usageReadLive,
} from "../src/handlers.ts";
import { ManagementKeys } from "../src/management.ts";
import { settings } from "../src/settings.ts";
import type { Instance } from "../src/settings.ts";

export const KEY = "test-management-key-value";

export interface Seen {
  readonly authorization: string | undefined;
  /** The JSON body the request carried, parsed; undefined for none. */
  readonly body: unknown;
  readonly method: string;
  readonly url: URL;
}

const jsonBody = (body: { readonly _tag: string }): unknown =>
  body._tag === "Uint8Array" &&
  "body" in body &&
  body.body instanceof Uint8Array
    ? JSON.parse(new TextDecoder().decode(body.body))
    : undefined;

/** An answer by path under /v0/management/: a status, a JSON body, headers; or a broken connection. */
export type Answer =
  | {
      readonly status?: number;
      readonly body: unknown;
      readonly headers?: Record<string, string>;
    }
  | "unreachable";

const resolve = defineFunction({
  description: "Stand-in for the secrets worker.",
  id: "secrets::resolve",
  input: Schema.Struct({ ref: Schema.String }),
  output: Schema.Struct({ name: Schema.String, value: Schema.String }),
});

export const instance: Instance = {
  labels: {},
  managementKey: "secret://TEST_MANAGEMENT_KEY",
  name: "main",
  url: "https://proxy.example.com",
};

export const harness = (
  answers: Readonly<Record<string, Answer>>,
  options: {
    readonly instances?: readonly Instance[];
  } = {}
) => {
  const seen: Seen[] = [];
  const events: WideEvent[] = [];
  let resolves = 0;
  const client = HttpClient.make((request, url) => {
    seen.push({
      authorization: request.headers.authorization,
      body: jsonBody(request.body),
      method: request.method,
      url,
    });
    const answer = answers[url.pathname.replace("/v0/management/", "")];
    if (answer === "unreachable") {
      return Effect.fail(
        new HttpClientError.HttpClientError({
          reason: new HttpClientError.TransportError({ request }),
        })
      );
    }
    const response = Response.json(answer?.body ?? { error: "not found" }, {
      headers: { ...answer?.headers },
      status: answer === undefined ? 404 : (answer.status ?? 200),
    });
    return Effect.succeed(HttpClientResponse.fromWeb(request, response));
  });
  const layer = serve(
    statusLive,
    accountsListLive,
    modelsListLive,
    usageReadLive,
    setEnabledLive,
    removeAccountLive,
    signInStartLive,
    signInFinishLive,
    signInStatusLive,
    signInCancelLive,
    implement(resolve, ({ ref }) =>
      Effect.sync(() => {
        resolves += 1;
        return { name: ref, value: KEY };
      })
    )
  ).pipe(
    Layer.provide(ManagementKeys.layer),
    Layer.provide(Layer.succeed(HttpClient.HttpClient)(client)),
    Layer.provide(
      settings.of({
        connectSeconds: 10,
        instances: options.instances ?? [instance],
        listen: "",
        requestSeconds: 5,
        streamIdleSeconds: 120,
        streamTotalMinutes: 25,
      })
    ),
    Layer.provideMerge(
      testLayer({
        onEvent: (event) => {
          events.push(event);
        },
      })
    )
  );
  /** Runs calls against one worker, so state such as a refused key carries from one to the next. */
  const run = async <A, E>(effect: Effect.Effect<A, E, IIIWorker>) =>
    await Effect.runPromise(Effect.result(effect).pipe(Effect.provide(layer)));
  /**
   * The wide events of `action` once `count` of them are in: the sink runs when evlog closes an
   * invocation's event, which the caller's answer does not wait for.
   */
  const eventsOf = async (action: string, count = 1) => {
    const of = () => events.filter((event) => event.action === action);
    await Effect.runPromise(
      waitFor(`${count} ${action} wide event(s)`, () => of().length >= count, {
        seen: () => events.map((event) => event.action),
      })
    );
    return of();
  };
  return { events, eventsOf, resolved: () => resolves, run, seen };
};
