// Testing a service worker without an engine, connect or the service (`connect/testing`):
// its functions on a test worker, with a stand-in for connect::request that records what it was
// asked and answers as the service would. Given the service's description, it also holds the
// worker to what connect would: a description connect refuses, a path connect would not send,
// and a 200 the description says is a failure all show in the test as they would on the engine.
import { Effect, Layer } from "effect";
import { implement, serve, testLayer } from "iii-effect";
import type { IIIWorker } from "iii-effect";

import { statusOf, urlOf, withheldAt, withhold } from "./api.ts";
import { getAccount, request } from "./contracts.ts";
import type { Account, RequestFailure, Service } from "./contracts.ts";
import { whyNot } from "./services.ts";
import { atSite } from "./sites.ts";

/** What the service answers: a status and a body, as connect::request passes it on. */
export interface Answer {
  readonly status: number;
  /** Parsed JSON or text; for a request with answer "base64", the bytes base64-encoded. */
  readonly body: unknown;
  /** The answer's Content-Type; none unless given. */
  readonly content_type?: string | null;
  /** The answer's paging, redirect and rate-limit headers; none unless given. */
  readonly headers?: Readonly<Record<string, string>>;
}

/** A failure connect itself would answer with, such as a SignInRequired or an AnswerTooLarge. */
export type ConnectFailure = typeof RequestFailure.Type;

/** One request a function asked connect to send. */
export type Sent = typeof request.input.Type;

export interface StandInOptions {
  /** The service's description: checked as connect would check it. */
  readonly service?: Service;
  /** The labels every account has, such as ["personal"]. None unless given. */
  readonly labels?: readonly string[];
  /** What the account looks like to connect::accounts::get, such as its site or status. */
  readonly account?: Partial<Account>;
  /** Who calls made from the test come from, as `testLayer`'s `caller` (such as the harness). */
  readonly caller?: { readonly worker: string; readonly function?: string };
}

const isFailure = (reply: Answer | ConnectFailure): reply is ConnectFailure =>
  reply instanceof Error;

/**
 * Serve `functions` with connect standing in. `answer` is the service's answer to every request,
 * or a function of the request, and may be one of connect's own failures. Answers are made as
 * the account named, or as `work`.
 */
export const withConnect = (
  functions: Layer.Layer<never, never, IIIWorker>,
  answer: Answer | ConnectFailure | ((sent: Sent) => Answer | ConnectFailure),
  options: StandInOptions = {}
) => {
  const { account = {}, labels = [], service } = options;
  if (service !== undefined) {
    const refused = whyNot(service);
    if (refused !== undefined) {
      throw new Error(`connect would refuse this description: ${refused}`);
    }
  }
  // The address the account's requests go to, at its site when the service has sites.
  const at =
    service === undefined
      ? undefined
      : atSite(service, account.site ?? service.site?.example);
  const sent: Sent[] = [];
  const connect = serve(
    implement(request, (input) =>
      Effect.gen(function* standIn() {
        sent.push(input);
        if (at !== undefined) {
          yield* urlOf(at, input);
        }
        const reply = typeof answer === "function" ? answer(input) : answer;
        if (isFailure(reply)) {
          return yield* Effect.fail(reply);
        }
        return {
          account: input.account ?? "work",
          body:
            at === undefined
              ? reply.body
              : withhold(reply.body, withheldAt(at.api.withhold, input.path)),
          content_type: reply.content_type ?? null,
          headers: reply.headers ?? {},
          labels,
          status:
            at === undefined
              ? reply.status
              : statusOf(at, reply.body, reply.status),
        };
      })
    ),
    implement(getAccount, (input) =>
      Effect.succeed({
        connected_at: "2026-01-01T00:00:00.000Z",
        default: input.account === undefined,
        identity: { id: "1", name: "someone@example.com" },
        scopes: [],
        service: input.service,
        services: [input.service],
        sign_in_url: "http://127.0.0.1:3111/connect",
        status: "connected" as const,
        ...account,
        account: input.account ?? account.account ?? "work",
        labels: account.labels ?? labels,
      })
    )
  );
  const layer = Layer.mergeAll(functions, connect).pipe(
    Layer.provideMerge(
      testLayer(options.caller === undefined ? {} : { caller: options.caller })
    )
  );
  return {
    /** Run an effect, usually a `call` of one of the functions, and get its result. */
    run: async <A, E>(effect: Effect.Effect<A, E, IIIWorker>) =>
      await Effect.runPromise(
        Effect.result(effect).pipe(Effect.provide(layer))
      ),
    sent,
  };
};
