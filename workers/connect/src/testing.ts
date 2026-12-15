// Testing a service worker without an engine, connect or the service (`connect/testing`):
// its functions on a test worker, with a stand-in for connect::request that records what it was
// asked and answers as the service would. Given the service's description, it also holds the
// worker to what connect would: a description connect refuses, a path connect would not send,
// and a 200 the description says is a failure all show in the test as they would on the engine.
// It refuses one template connect sends, two placeholders side by side, which `pnpm check:worker`
// refuses too (path-template.ts says why).
import { Effect, Layer, Option, Redacted, Schema } from "effect";
import { FetchHttpClient } from "effect/http";
import { implement, serve, testLayer } from "iii-effect";
import type { IIIWorker, TestLayerOptions } from "iii-effect";

import { storeOrigin } from "./amazon-sites.ts";
import {
  protocolHeaders,
  statusOf,
  urlOf,
  withheldFor,
  withhold,
  whoIs,
} from "./api.ts";
import { getAccount, request, RequestRefused } from "./contracts.ts";
import type { Account, RequestFailure, Service } from "./contracts.ts";
import { namedInputs, whyNotPlaced } from "./inputs.ts";
import { fillPath, hasSideBySide } from "./path-template.ts";
import { whyNot } from "./services.ts";
import { defaults, settings } from "./settings.ts";
import { originFor } from "./signed.ts";
import { atSite, sampleRegion } from "./sites.ts";

const readJson = Schema.decodeUnknownOption(Schema.Json);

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

/** One request a function asked connect to send, its path filled in from a template and params. */
export type Sent = typeof request.input.Type;

/** The in-memory engine's own options: who calls from the test, what each call meets, its wide events. */
export interface StandInOptions extends Pick<
  TestLayerOptions,
  "caller" | "intercept" | "onEvent"
> {
  /** The service's description: checked as connect would check it. */
  readonly service?: Service;
  /** The labels every account has, such as ["personal"]. None unless given. */
  readonly labels?: readonly string[];
  /** What the account looks like to connect::accounts::get, such as its site or status. */
  readonly account?: Partial<Account>;
}

/** The request with its path filled in as connect fills it, or why connect would refuse it. */
const filledIn = (
  input: typeof request.input.Type
):
  | { readonly ok: true; readonly sent: Sent }
  | { readonly ok: false; readonly reason: string } => {
  const { params, ...rest } = input;
  if (params === undefined) {
    return { ok: true, sent: rest };
  }
  if (hasSideBySide(input.path)) {
    return {
      ok: false,
      reason: `${input.path} puts two placeholders side by side: put the literal part in the template (/tasks/{task}/close), never in a param`,
    };
  }
  const filled = fillPath(input.path, params);
  return filled.ok
    ? { ok: true, sent: { ...rest, path: filled.path } }
    : filled;
};

/**
 * A request as connect sends it: its path filled in from the template and params, which it no
 * longer carries. For a stand-in of connect::request written by hand; it throws where connect
 * would refuse the template, so the test fails as the call would.
 */
export const asSent = (input: typeof request.input.Type): Sent => {
  const filled = filledIn(input);
  if (!filled.ok) {
    throw new Error(`connect would refuse this request: ${filled.reason}`);
  }
  return filled.sent;
};

/**
 * Refuses what connect would refuse before anything goes out: a path off the service's address,
 * or off the signed origin a request names, an origin it does not sign for, a header it does not
 * declare, or a signature asked of a service that has no roles.
 */
const sendsTo = Effect.fnUntraced(function* sendsTo(
  service: Service,
  input: typeof request.input.Type
) {
  yield* protocolHeaders(service, input);
  // A marker a body holds must name a declared input and stand exactly where that input fills
  // at this path, and never in a signed request, as connect requires.
  const body = Option.getOrUndefined(readJson(input.body));
  const misplaced =
    input.sign !== undefined && namedInputs(body).length > 0
      ? "an input goes only in a request sent with the account's token"
      : whyNotPlaced(service, input.path, body);
  if (misplaced !== undefined) {
    return yield* new RequestRefused({
      reason: `${service.name}: ${misplaced}`,
    });
  }
  if (input.site !== undefined) {
    // A store a request names must be one the description lists, as connect requires.
    if (service.auth.type !== "amazon_device") {
      return yield* new RequestRefused({
        reason: `${service.name} sends every request to its own address; it takes no site`,
      });
    }
    if (!service.auth.sites.includes(input.site)) {
      return yield* new RequestRefused({
        reason: `${service.name} sends requests only to ${service.auth.sites.join(", ")}; ${input.site} is not one of them`,
      });
    }
    return yield* urlOf(
      {
        ...service,
        api: { ...service.api, base_url: storeOrigin(input.site) },
      },
      input
    );
  }
  if (input.sign === undefined) {
    return yield* urlOf(service, input);
  }
  const origin = yield* originFor(service, input.sign.origin);
  return yield* urlOf(
    { ...service, api: { ...service.api, base_url: origin.base_url } },
    input
  );
});

/**
 * Where a request went, as one line a test asserts: its method, its path as connect filled it in,
 * and its query sorted by name after the path's own, as in `GET /api/v1/tasks/t1?lang=de`. A test
 * of a templated path asserts `sent.map(wentTo)`, so a param that lands as `%2F`, or a segment
 * that goes missing, fails.
 */
export const wentTo = ({ method, path, query }: Sent): string => {
  const sorted = Object.entries(query ?? {}).toSorted(([a], [b]) =>
    a < b ? -1 : 1
  );
  return sorted.length === 0
    ? `${method} ${path}`
    : `${method} ${path}${path.includes("?") ? "&" : "?"}${new URLSearchParams(sorted).toString()}`;
};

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
  const { account = {}, labels = [], service, ...engine } = options;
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
      : atSite(
          service,
          account.site ?? service.site?.example,
          sampleRegion(service)
        );
  const sent: Sent[] = [];
  const connect = serve(
    implement(request, (input) =>
      Effect.gen(function* standIn() {
        // A templated path is filled in as connect fills it, and refused where connect would
        // refuse it; what was asked is recorded first, with the path filled in where it can be.
        const filled = filledIn(input);
        const one = filled.ok ? filled.sent : input;
        sent.push(one);
        if (at !== undefined) {
          yield* sendsTo(at, input);
        }
        if (!filled.ok) {
          return yield* new RequestRefused({ reason: filled.reason });
        }
        const reply = typeof answer === "function" ? answer(one) : answer;
        if (isFailure(reply)) {
          return yield* Effect.fail(reply);
        }
        return {
          account: input.account ?? "work",
          body:
            at === undefined
              ? reply.body
              : withhold(reply.body, withheldFor(at, one.path)),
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
    Layer.provideMerge(testLayer(engine))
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

/** What a service says about a credential, as connect reads it when it is linked or checked. */
export interface CheckedIdentity {
  readonly status: number;
  /** Who it is, or for a check-only key the key's own name; none when the answer says no one. */
  readonly identity?: { readonly id: string; readonly name: string };
  /** The service's own short words, when it refused and said them plainly. */
  readonly said?: string;
}

/**
 * Asks a service whose a credential is exactly as connect does when it is linked (connect's own
 * `whoIs`: where the credential goes, the client id header, the site filled in, check-only rules),
 * against a stand-in the caller serves through `fetch`. For a worker's tests of its description.
 */
export const checkIdentity = async (
  service: Service,
  credential: {
    readonly key: string;
    readonly clientId?: string;
    readonly site?: string;
  },
  options: { readonly fetch: typeof globalThis.fetch }
): Promise<CheckedIdentity | undefined> => {
  const at =
    credential.site === undefined ? service : atSite(service, credential.site);
  const answer = await Effect.runPromise(
    whoIs(at, Redacted.make(credential.key), credential.clientId).pipe(
      Effect.provide(Layer.merge(FetchHttpClient.layer, settings.of(defaults))),
      Effect.provideService(FetchHttpClient.Fetch, options.fetch),
      Effect.orDie
    )
  );
  if (Option.isNone(answer)) {
    return undefined;
  }
  const { identity, said, status } = answer.value;
  const known: CheckedIdentity =
    identity === undefined ? { status } : { identity, status };
  return said === undefined ? known : { ...known, said };
};
