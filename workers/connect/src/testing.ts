// Testing a service worker without an engine, connect or the service (`connect/testing`):
// its functions on a test worker, with a stand-in for connect::request that records what it was
// asked and answers as the service would. Given the service's description, it also holds the
// worker to what connect would: a description connect refuses, a path connect would not send,
// a 200 the description says is a failure, and a file or a text connect does not hand on as it came
// all show in the test as they would on the engine.
// It refuses one template connect sends, two placeholders side by side, which `pnpm check:worker`
// refuses too (path-template.ts says why). It serves connect::request-secret beside it, holding a
// request to the door connect would (secret-answers.ts), answering only the worker that registered
// the service (`owner`) as connect does, and marks what came through that door. A service only its
// own worker reads (auth.read_by: owner) is answered on either door only for that worker.
import { createHash } from "node:crypto";

import { Effect, Layer, Option, Schema } from "effect";
import {
  callerName,
  implement,
  knownCaller,
  serve,
  testLayer,
} from "iii-effect";
import type { IIIWorker, TestLayerOptions } from "iii-effect";
import { payloadsOffTraces } from "iii-effect/payloads-off";

import { storeOrigin } from "./amazon-sites.ts";
import {
  passedOn,
  protocolHeaders,
  redirectTold,
  urlOf,
  withoutWayOut,
} from "./api.ts";
import {
  askInput,
  ExactAccountRefused,
  getAccount,
  getAccountById,
  readByOwner,
  request,
  requestExact,
  requestSecret,
} from "./contracts.ts";
import type {
  AccountWithId,
  ExactAccount,
  RequestFailure,
  Service,
} from "./contracts.ts";
import { holds } from "./exact-account.ts";
import { inputRefused, notOwner, requestRefused } from "./failures.ts";
import { saidBlanked } from "./file-answers.ts";
import { namedBy, whyNotWhom } from "./inputs-ahead.ts";
import { namedInputs, whyNotPlaced } from "./inputs.ts";
import { atMediaOrigin, whyNotMedia } from "./media.ts";
import { fillPath, hasSideBySide } from "./path-template.ts";
import { knowService, nameOf, say } from "./said.ts";
import type { Said } from "./said.ts";
import { PAYLOADS_ON, wrongDoor } from "./secret-answers.ts";
import type { ServiceRefused } from "./service-contract.ts";
import { whyNot } from "./services.ts";
import { originFor } from "./signed.ts";
import { atSite, sampleRegion } from "./sites.ts";
import { answeredAs } from "./testing/answered.ts";
import { isWatchRequest } from "./watch-requests.ts";

const readJson = Schema.decodeUnknownOption(Schema.Json);

/**
 * The answer's headers as connect passes them on: names lowercased as its HTTP client gives them,
 * then only those connect passes (link, location, retry-after, rate limits, and the description's
 * api.pass_headers), counts kept to counts. Without a service, only the built-in names pass.
 */
const passedHeaders = (
  service: Service | undefined,
  headers: Readonly<Record<string, string>> | undefined
) => {
  const combined = new Headers();
  for (const [name, value] of Object.entries(headers ?? {})) {
    combined.append(name, value);
  }
  return passedOn(service, Object.fromEntries(combined), []);
};

/** What the service answers: a status and a body, as connect::request passes it on. */
export interface Answer {
  readonly status: number;
  /** Parsed JSON or text; for a request with answer "base64", the bytes base64-encoded. */
  readonly body: unknown;
  /** The answer's Content-Type; none unless given. */
  readonly content_type?: string | null;
  /**
   * The answer's paging, redirect and rate-limit headers; none unless given. A redirect is one with
   * its status and `location`: the stand-in follows none, tells a write and a
   * request with `redirects` of it, and hands on neither the address nor the body of one that leaves
   * the service.
   */
  readonly headers?: Readonly<Record<string, string>>;
  /**
   * For a request with answer "base64": connect changed something in the file, as where it blanked a
   * credential, which the stand-in does not have. What the description withholds is marked anyway.
   */
  readonly blanked?: true;
}

/** A failure connect itself would answer with, such as a SignInRequired or an AnswerTooLarge. */
export type ConnectFailure = typeof RequestFailure.Type;

/**
 * What connect answers a request with whose input for one person is not given for them, such as once
 * its hour is over, or while what is given waits for somebody else. The stand-in keeps nothing that is
 * given, so a worker's test answers with these itself.
 */
export { givenForAnother, notGivenFor } from "./inputs.ts";

/**
 * One request a function asked connect to send, its path filled in from a template and params;
 * `secret: true` when it came through connect::request-secret, and `exact` with the account and
 * host it asked for when it came through connect::request-exact.
 */
export type Sent = Omit<typeof request.input.Type, "reads"> & {
  readonly exact?: ExactAccount;
  readonly secret?: true;
};

/** The same as it reaches connect, where a POST may say that it only reads. */
type Asked = Sent & Pick<typeof request.input.Type, "reads">;

/** The in-memory engine's own options: who calls from the test, what each call meets, its wide events. */
export interface StandInOptions extends Pick<
  TestLayerOptions,
  "caller" | "intercept" | "onEvent"
> {
  /** The service's description: checked as connect would check it. */
  readonly service?: Service;
  /** The labels every account has, such as ["personal"]. None unless given. */
  readonly labels?: readonly string[];
  /**
   * What the account looks like to connect::accounts::get, such as its site, status or
   * `account_id` (else one made from the account's name, the same in every run).
   */
  readonly account?: Partial<AccountWithId>;
  /**
   * The worker that registered the service, the only one connect::request-secret answers:
   * the functions under test (`test-worker`) unless given.
   */
  readonly owner?: string;
  /**
   * What connect::inputs::ask answers: asked, unless given. A function of what was asked says it for
   * each ask, such as given for one person and taken for another. The stand-in keeps none of it: a
   * request with `inputFor` goes through whether or not anything was asked for or given, where
   * connect would refuse it, so assert what a function asked. One thing it holds: after an
   * account was asked for an input, its next request with that input is for somebody it was asked for,
   * or is refused. A worker that takes two ids for one person would ask again and again. A request
   * that goes through ends that, and so does emptying `askedAhead`, where a test asks and sends nothing.
   */
  readonly asks?: (asked: AskedInput) => AskAnswer;
}

/** What a worker asked the person for ahead. */
export type AskedInput = typeof askInput.input.Type;
type AskAnswer = Omit<typeof askInput.output.Type, "account">;

const ASKED: AskAnswer = {
  status: "asked",
  until: "2099-01-01T01:00:00.000Z",
};

/** The request with its path filled in as connect fills it, or why connect would refuse it. */
const filledIn = (
  input: typeof request.input.Type
):
  | { readonly ok: true; readonly sent: Sent }
  | { readonly ok: false; readonly said: Said } => {
  // `reads` and `instead_of_tools` are for connect itself: nothing of them goes to the service.
  const { instead_of_tools: _why, params, reads: _reads, ...rest } = input;
  if (params === undefined) {
    return { ok: true, sent: rest };
  }
  if (hasSideBySide(input.path)) {
    return { ok: false, said: say("testing.side-by-side") };
  }
  const filled = fillPath(input.path, params);
  return filled.ok
    ? { ok: true, sent: { ...rest, path: filled.path } }
    : { ok: false, said: filled.said };
};

/**
 * A request as connect sends it: its path filled in from the template and params, which it no
 * longer carries. For a stand-in of connect::request written by hand; it throws where connect
 * would refuse the template, so the test fails as the call would.
 */
export const asSent = (input: typeof request.input.Type): Sent => {
  const filled = filledIn(input);
  if (!filled.ok) {
    throw new Error(`connect would refuse this request: ${filled.said.text}`);
  }
  return filled.sent;
};

/**
 * Refuses what connect would refuse before anything goes out: a path off the service's address,
 * or off the signed origin or media origin a request names, an origin it does not sign for, a
 * header it does not declare, or a signature asked of a service that has no roles.
 */
const sendsTo = Effect.fnUntraced(function* sendsTo(
  service: Service,
  input: typeof request.input.Type
) {
  yield* protocolHeaders(service, input);
  if (
    input.instead_of_tools?.reason === "watch" &&
    !isWatchRequest(service, input)
  ) {
    return yield* requestRefused(say("testing.no-watch"));
  }
  // A media origin's request: one the description lists, a GET for bytes with nothing else sent,
  // its path checked as it would be there.
  if (input.media !== undefined) {
    return yield* urlOf(atMediaOrigin(service, input.media.origin), input);
  }
  // A marker a body holds must name a declared input and stand exactly where that input fills
  // at this path, and never in a signed request, as connect requires.
  const body = Option.getOrUndefined(readJson(input.body));
  const misplaced =
    input.sign !== undefined && namedInputs(body).length > 0
      ? say("testing.input-signed")
      : whyNotPlaced(service, input, body);
  if (misplaced !== undefined) {
    return yield* requestRefused(
      say("testing.refused", { reason: misplaced, service: nameOf(service) })
    );
  }
  if (input.site !== undefined) {
    // A store a request names must be one the description lists, as connect requires.
    if (service.auth.type !== "amazon_device") {
      return yield* requestRefused(
        say("testing.no-site", { service: nameOf(service) })
      );
    }
    if (!service.auth.sites.includes(input.site)) {
      return yield* requestRefused(
        say("testing.not-a-store", { service: nameOf(service) })
      );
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

/** The account a call means that names none. */
const DEFAULT_ACCOUNT = "work";

/**
 * The asks a request answers: of its account, for the inputs it carries for one person. Undefined when
 * one of them was asked for others only: connect compares the ids as they are, so it would refuse it.
 */
const asksAnswered = (
  asked: readonly AskedInput[],
  input: typeof request.input.Type
): readonly AskedInput[] | undefined => {
  const answered: AskedInput[] = [];
  for (const marked of namedInputs(
    Option.getOrUndefined(readJson(input.body))
  )) {
    const { name, whom } = namedBy(marked);
    const asks = asked.filter(
      (one) =>
        whom !== undefined &&
        one.input === name &&
        (one.account ?? DEFAULT_ACCOUNT) === (input.account ?? DEFAULT_ACCOUNT)
    );
    if (asks.length > 0 && !asks.some((one) => one.for?.id === whom)) {
      return undefined;
    }
    answered.push(...asks);
  }
  return answered;
};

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

/** The stand-in's account id for an account name: shaped as connect's, the same in every run. */
const standInId = (account: string): string =>
  `00000000-0000-4000-8000-${createHash("sha256").update(account).digest("hex").slice(0, 12)}`;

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
  const {
    account = {},
    asks = () => ASKED,
    labels = [],
    owner = "test-worker",
    service,
    ...engine
  } = options;
  if (service !== undefined) {
    const refused = whyNot(service);
    if (refused !== undefined) {
      throw new Error(`connect would refuse this description: ${refused.text}`);
    }
    // The stand-in's registry holds the one service it stands in for, so its name is said.
    knowService(service);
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
  const ownId = account.account_id ?? standInId(account.account ?? "work");
  /** The account as connect::accounts::get answers it, called `name`. */
  const accountRow = (of: string, name: string, isDefault: boolean) => ({
    connected_at: "2026-01-01T00:00:00.000Z",
    default: isDefault,
    display_name: account.identity?.name ?? "someone@example.com",
    identity: { id: "1", name: "someone@example.com" },
    named: false,
    scopes: [],
    service: of,
    services: [of],
    sign_in_url: `http://127.0.0.1:3111/connect/start?service=${of}`,
    status: "connected" as const,
    ...account,
    account: name,
    account_id: account.account_id ?? standInId(name),
    labels: account.labels ?? labels,
  });
  const sent: Sent[] = [];
  const askedAhead: AskedInput[] = [];
  /** The asks a request went through for since. */
  const done = new WeakSet<AskedInput>();
  const readingPosts: string[] = [];
  const noteReading = ({ method, reads }: Asked, path: string) => {
    if (method === "POST" && reads === true) {
      readingPosts.push(path);
    }
  };
  // connect::request and connect::request-secret, one stand-in: `secret` is the door it serves.
  const standIn = (secret: boolean) => (input: Asked) =>
    Effect.gen(function* standInHandler() {
      // A templated path is filled in as connect fills it, and refused where connect would
      // refuse it; what was asked is recorded first, with the path filled in where it can be.
      const filled = filledIn(input);
      const asked = filled.ok ? filled.sent : input;
      const one: Sent = secret ? { ...asked, secret: true } : asked;
      sent.push(one);
      noteReading(input, one.path);
      let destination = one;
      if (at !== undefined) {
        // A path api.secret_answers names goes through connect::request-secret alone.
        const door =
          whyNotMedia(at, input, secret) ?? wrongDoor(at, input, secret);
        if (door !== undefined) {
          return yield* requestRefused(door);
        }
        const url = yield* sendsTo(at, input);
        const answered = asksAnswered(
          askedAhead.filter((ahead) => !done.has(ahead)),
          input
        );
        if (answered === undefined) {
          return yield* requestRefused(
            say("testing.refused", {
              reason: say("testing.asked-for-other"),
              service: nameOf(at),
            })
          );
        }
        for (const ahead of answered) {
          done.add(ahead);
        }
        // The service sees the resolved media origin. The request log keeps what was asked.
        if (input.media !== undefined) {
          destination = { ...one, media: { origin: url.origin } };
        }
      }
      if (!filled.ok) {
        return yield* requestRefused(filled.said);
      }
      const reply = typeof answer === "function" ? answer(destination) : answer;
      if (isFailure(reply)) {
        return yield* Effect.fail(reply);
      }
      const headers = passedHeaders(service, reply.headers);
      const said =
        at === undefined
          ? { body: reply.body, status: reply.status }
          : yield* answeredAs(at, input, reply, {
              path: one.path,
              url: yield* sendsTo(at, input),
            });
      const answered = {
        account: input.account ?? "work",
        ...said,
        ...(input.answer === "base64" && saidBlanked(reply)),
        content_type: reply.content_type ?? null,
        headers,
        labels,
      };
      // Without a service there is no address to be within. Only a write is told of a redirect it did
      // not ask about.
      const isTold =
        input.redirects !== undefined ||
        (input.method !== "GET" && headers.location !== undefined);
      if (at === undefined) {
        return answered;
      }
      const url = yield* sendsTo(at, input);
      const { location } = headers;
      const { status } = reply;
      const shown = withoutWayOut(url.origin, { at: url, status }, answered);
      return isTold
        ? { ...shown, ...redirectTold(at, url, input, status, location) }
        : shown;
    });
  // Key material goes only to the service's own worker, refused before anything is recorded, and
  // only while the test runs with payloads off, as the worker does (iii-effect/private): the kit
  // holds the same, and a worker that asks some other way dies here as it would there.
  const ownersOnly = (input: typeof request.input.Type) =>
    Effect.gen(function* ownerAsks() {
      if (!payloadsOffTraces()) {
        return yield* Effect.die(new Error(PAYLOADS_ON));
      }
      const caller = yield* callerName;
      if (caller !== owner) {
        return yield* notOwner(input.service);
      }
      return yield* standIn(true)(input);
    });
  // A service is sent for only when its own worker asks, as connect holds it, before anything is
  // recorded. A test that calls from outside any function names no worker: refused only for a
  // service only its own worker reads.
  const plain = (input: Asked) =>
    Effect.gen(function* plainAsks() {
      const { name, recognition } = yield* knownCaller;
      const isOwner = recognition === "recognised" && name === owner;
      if (
        service !== undefined &&
        !isOwner &&
        (name !== undefined || readByOwner(service))
      ) {
        return yield* notOwner(input.service);
      }
      return yield* standIn(false)(input);
    });
  // connect::request-exact: this stand-in's one account, at the address its service has, or refused
  // as connect refuses it, with nothing recorded. A redirect is a refusal too.
  const exactly = (input: typeof requestExact.input.Type) =>
    Effect.gen(function* exactlyAsked() {
      const { account: exact, ...asked } = input;
      const elsewhere =
        at !== undefined &&
        (new URL(at.api.base_url).host !== exact.host ||
          !holds(at, input.path));
      if (exact.account_id !== ownId || elsewhere) {
        return yield* new ExactAccountRefused();
      }
      const reply = yield* plain({ ...asked, exact, method: "GET" }).pipe(
        Effect.catchTags({
          AccountNotFound: () => Effect.fail(new ExactAccountRefused()),
          SignInRequired: () => Effect.fail(new ExactAccountRefused()),
        })
      );
      if (reply.status >= 300 && reply.status < 400) {
        return yield* new ExactAccountRefused();
      }
      const { account: _name, labels: _labels, ...answered } = reply;
      return answered;
    });
  // As connect holds it: only the service's own worker, a declared input, and whom it is for exactly
  // when it is for one person, by an id and name connect takes. What was asked is recorded once it is taken.
  const askedFor = (input: AskedInput) =>
    Effect.gen(function* asksFor() {
      if ((yield* callerName) !== owner) {
        return yield* notOwner(input.service);
      }
      const declared = service?.api.inputs?.find(
        ({ name }) => name === input.input
      );
      if (service !== undefined) {
        const refused =
          declared === undefined
            ? say("input-functions.not-declared", { service: nameOf(service) })
            : whyNotWhom(declared.for_whom === true, input.for);
        if (refused !== undefined) {
          return yield* inputRefused(refused);
        }
      }
      askedAhead.push(input);
      return { account: input.account ?? "work", ...asks(input) };
    });
  const connect = serve(
    implement(askInput, askedFor),
    implement(request, plain),
    implement(requestExact, exactly),
    implement(getAccountById, (input) =>
      input.account_id === ownId
        ? Effect.succeed(
            accountRow(input.service, account.account ?? "work", false)
          )
        : Effect.fail(new ExactAccountRefused())
    ),
    implement(requestSecret, ownersOnly),
    implement(getAccount, (input) =>
      Effect.succeed(
        accountRow(
          input.service,
          input.account ?? account.account ?? "work",
          input.account === undefined
        )
      )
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
    /** What was asked of the person ahead (connect::inputs::ask), in order. */
    askedAhead,
    /**
     * The paths of the POSTs that told connect that they only read, in order. Of any other POST without
     * an answer connect says that the change may have been made.
     */
    readingPosts,
    sent,
  };
};

/** How a service refused, as a worker branches on it: the HTTP status and the service's code. */
export interface Refusal {
  readonly status: number;
  /** The service's code when its description declares it among its errors, else `other`. */
  readonly code: string;
}

/**
 * How a failure says the service refused, for a test to assert on (`refusedWith(failure)` deep
 * equal to `{ status: 403, code: "rateLimitExceeded" }`), or undefined when it is no refusal. A
 * test asserts on these, never on the service's words, which connect does not pass on.
 */
const isRefusal = (failure: {
  readonly _tag: string;
}): failure is ServiceRefused => failure._tag === "ServiceRefused";

export const refusedWith = (failure: {
  readonly _tag: string;
}): Refusal | undefined =>
  isRefusal(failure)
    ? { code: failure.code ?? "other", status: failure.status }
    : undefined;

export {
  fingerprintOf,
  mcpClientStandIn,
  setUpByHand,
} from "./testing/mcp-client.ts";
export type { McpClientWorld, StandInServer } from "./testing/mcp-client.ts";
export { askedAtEveryStep, toolStandIn } from "./testing/tools.ts";
export type { ToolSent, ToolWorld } from "./testing/tools.ts";
export { toolReply } from "./testing/tool-server.ts";
export type { ToolReply } from "./testing/tool-server.ts";
export type { PublishedTools } from "./testing/tool-schemas.ts";
