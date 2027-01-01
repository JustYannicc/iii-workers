// What a service worker needs from connect, in one import (`connect/service`): its
// description registered with connect, the `account` field and failures its functions share, and
// one call that sends a request as an account. A service worker never sees a token or a key.
import * as Effect from "effect/Effect";
import { pipe } from "effect/Function";
import * as Layer from "effect/Layer";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import type * as Types from "effect/Types";
import { EvlogLogger } from "evlog/effect";
import {
  call,
  CurrentInvocation,
  sayingChanges,
  sayOnChange,
} from "iii-effect/client";
import type { AnySpec, CallFailed } from "iii-effect/contract";
import { payloadsOffTraces } from "iii-effect/payloads-off";

import { saysApiOff } from "./api-off.ts";
import { GOOGLE_APP_FROM } from "./callback-words.ts";
import {
  askInput,
  getAccount,
  isServiceAccount,
  listAccounts,
  registerService,
  request,
  requestExact,
  requestSecret,
} from "./contracts.ts";
import type {
  ExactAccount,
  InsteadOfTools,
  Service,
  Withheld,
} from "./contracts.ts";
import { codeIn, fieldsIn, refusalBody } from "./error-code.ts";
import type { Refusal } from "./error-code.ts";
import {
  inputNotGiven,
  notSent,
  serviceRefused,
  unavailable,
  unexpectedAnswer,
} from "./failures.ts";
import { GOOGLE_APIS_PAGE, googleApiOf } from "./google-apis.ts";
import { REDIRECTS } from "./http-redirects.ts";
import { isNotGivenFor } from "./inputs-ahead.ts";
import {
  asksForChange,
  failedOpenly,
  leftOpen,
  leftOpenAfter,
  whyUntaken,
} from "./left-open.ts";
import type { Answered } from "./left-open.ts";
import { fromSaying, say, sayingOf, statusMeant as meantBy } from "./said.ts";
import { asksSecret, PAYLOADS_ON } from "./secret-answers.ts";
import { wordsOf } from "./service-choice.ts";
import { serviceContract } from "./service-contract.ts";

export type { Service } from "./contracts.ts";
export { inputFor } from "./inputs-ahead.ts";
export { withoutAdvice } from "./left-open.ts";

/** Whether an answer says neither that a write was done nor that it was refused: any 3xx. */
const isUndecided = (status: number) => status >= 300 && status < 400;

/** The code of a call whose function ran and whose answer could not be written. */
const ANSWER_UNWRITTEN = "answer_unwritten";

/**
 * Why there is no answer of connect's own to a call of `asked`: it was certainly not sent (`whyUntaken`),
 * or, for a request that asks for a change, it may have been made. Connect can have sent it before it went
 * away or the time ran out, and a call made while the connection is down can still arrive.
 */
const unanswered = (
  input: Parameters<typeof asksForChange>[0],
  failure: CallFailed,
  asked: AnySpec
) => {
  const untaken = whyUntaken(failure, asked);
  if (untaken !== undefined) {
    return untaken;
  }
  if (!asksForChange(input)) {
    return say("kit.connect-silent");
  }
  return failure.code === ANSWER_UNWRITTEN
    ? leftOpen(say("kit.answer-lost"))
    : leftOpenAfter(say("kit.connect-silent"));
};

/**
 * The same for a worker that calls `connect::request` itself: why there is no answer of connect's to a
 * request with this `method`, in connect's words.
 */
export const unansweredMeant = (
  failure: CallFailed,
  method: ServiceCall["method"]
): string => unanswered({ method }, failure, request).text;

/** Why an answer is no 2xx, in connect's words: by its status, and for a write by what that leaves open. */
const meantFor = (answered: Answered, isWrite: boolean) => {
  const { status } = answered;
  if (isWrite && isUndecided(status)) {
    return leftOpen(
      say(REDIRECTS.has(status) ? "kit.redirected" : "kit.undecided")
    );
  }
  return isWrite && failedOpenly(answered)
    ? leftOpenAfter(meantBy(status))
    : meantBy(status);
};

/**
 * What a status means, in connect's words (`has nothing there`): the reason the kit gives a
 * refusal, for a worker that builds a `ServiceRefused` from an answer it read itself. With the
 * `method` of a request that changes something, a redirect or a server error says that nobody can tell
 * whether it did; a POST that only reads gives none. With the answer's `headers` a 503 that says when
 * to come back is told apart: nothing was done.
 */
export const statusMeant = (
  status: number,
  method: ServiceCall["method"] = "GET",
  headers?: Answered["headers"]
): string => meantFor({ headers, status }, method !== "GET").text;

/**
 * A refusal's machine code as the service's description declares it, and why it was refused: by the
 * status, or that the API is switched off for the app, which no sign-in changes.
 */
const refusalIn = (
  service: Service,
  refusal: Answered & Refusal,
  isWrite: boolean
) => {
  const code = codeIn(service, refusal);
  return {
    code,
    reason: saysApiOff(service, refusal.status, code)
      ? say("kit.api-off")
      : meantFor(refusal, isWrite),
  };
};

/** The same for a worker that builds a `ServiceRefused` from an answer it read itself: see statusMeant. */
export const refusalMeant = (
  service: Service,
  refusal: Answered & Refusal,
  method: ServiceCall["method"] = "GET"
) => {
  const { code = "other", reason } = refusalIn(
    service,
    refusal,
    method !== "GET"
  );
  return { code, reason: reason.text };
};

export {
  AccountLabel,
  AccountNotFound,
  AnswerTooLarge,
  BLANKED,
  blanked,
  Id,
  InputNotGiven,
  RedirectHost,
  serviceContract,
  serviceFailures,
  ServiceRefused,
  ServiceUnavailable,
  SignInRequired,
  slug,
  UnexpectedAnswer,
} from "./service-contract.ts";
export { notAsked, wasNotAsked, wasNotSent } from "./failures.ts";

type Query = Readonly<Record<string, string | number | boolean | undefined>>;
type Params = Readonly<Record<string, string | number | undefined>>;

/** Query parameters as strings, without the ones left out. */
export const queryOf = (query: Query): Record<string, string> =>
  Object.fromEntries(
    Object.entries(query).flatMap(([name, value]) =>
      value === undefined ? [] : [[name, String(value)]]
    )
  );

/** A copy without the keys whose value is undefined, so only given fields are sent. */
export const given = (fields: Readonly<Record<string, unknown>>) =>
  pipe(fields, Record.filter(Predicate.isNotUndefined));

/** One request to the service's API, as one of its accounts. */
export interface ServiceCall {
  /** The account to act as; the default account when left out. */
  readonly account?: string | undefined;
  readonly method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  /**
   * A path under the service's base_url. With `params`, a template of one: `{name}` is filled
   * with the value encoded as one segment, `{name*}` with each of its `/`-separated segments
   * encoded, `{+name}` (after a fixed prefix) with a path a caller gave whole and already
   * encoded, as it is. Connect records the template, so a person's words in a path stay off traces: every
   * value goes through `params`.
   */
  readonly path: string;
  /** The values of the template's placeholders, by name; one left undefined is left out. */
  readonly params?: Params | undefined;
  readonly query?: Query | undefined;
  /** Sent as JSON. Not with `bytes`: connect refuses a request with both. */
  readonly body?: unknown;
  /** In place of `body`: bytes to send as they are, such as a file to upload. */
  readonly bytes?:
    | { readonly base64: string; readonly content_type: string }
    | undefined;
  /** The Accept header, for an API that picks what to send by it. JSON unless given. */
  readonly accept?: string | undefined;
  /**
   * Protocol headers the request carries, such as `range` for part of a file: only names the
   * description's api.send_headers declares. Connect refuses any other, which is a fault in the
   * worker. Never a credential.
   */
  readonly headers?: Readonly<Record<string, string>> | undefined;
  /**
   * For a service whose api declares discovered origins: the id of the item (a server) to send
   * to, at one of its own addresses with its own token, which connect keeps.
   */
  readonly target?: string | undefined;
  /**
   * For an Amazon device sign-in: the store the request goes to, one of the description's
   * auth.sites, such as api.audible.de. Connect refuses any other before the token is added.
   */
  readonly site?: string | undefined;
  /**
   * For a file the API hands out at another origin, such as a Google Photos picked item's baseUrl:
   * one of the description's api.media_origins, where the request goes with the account's own token.
   * Only a `download` (a GET), its path a template with `params`, nothing else sent; a redirect is
   * the answer.
   */
  readonly media?: { readonly origin: string } | undefined;
  /**
   * Left out, a redirect within the service is followed, but for a request that changes something only
   * a 307 or 308, which asks for it again: any other does not say whether the change was made. One out
   * of the service is followed only by a `download`: an answer that is read comes from the service it
   * was asked of, a file may lie elsewhere. `none`: none is followed at all.
   * One that is not followed is a `ServiceRefused` with its status, for a write or with `none` naming
   * another host it leads to when that has a name on the internet; for a write it says that nobody can
   * tell whether the change was made.
   */
  readonly redirects?: "none" | undefined;
  /**
   * Why this goes to the API on an account whose agents use the service's own tools; connect judges
   * it. `watch` is for a look the worker takes by itself, for nobody who called: only the exact
   * requests connect lists for the service's watches (its src/watch-requests.ts).
   */
  readonly insteadOfTools?: InsteadOfTools | undefined;
  /** Only on a POST that reads: see ReadingPost. */
  readonly reads?: undefined;
}

/**
 * A `ServiceCall` that may name one exact account by its id, with the one host it may reach: for a
 * GET that must go to no other account and no other host. Connect sends it so or not at all, follows
 * no redirect, and neither the account's name nor its labels come back. A worker that asks so for
 * anything but a plain GET is at fault.
 */
export interface AccountCall extends Omit<ServiceCall, "account"> {
  readonly account?: string | ExactAccount | undefined;
}

/** A POST that only reads, such as a search: a refusal of it speaks of no change. */
export interface ReadingPost extends Omit<AccountCall, "method" | "reads"> {
  readonly method: "POST";
  readonly reads: true;
}

/** Where a redirect within the service leads: always a read. */
export interface RedirectedTo {
  readonly path: string;
  readonly query: Readonly<Record<string, string>>;
}

/** Most redirects within a service one call follows. */
const MOST_REDIRECTS = 5;

/**
 * The read a redirect of a read asks for; undefined for one that asks for nothing. A name given twice in
 * a query has no place in ours.
 */
const redirectedTo = (redirect: string): RedirectedTo | undefined => {
  const at = redirect.indexOf("?");
  const pairs = [
    ...new URLSearchParams(at === -1 ? "" : redirect.slice(at)).entries(),
  ];
  const query = Object.fromEntries(pairs);
  return Object.keys(query).length === pairs.length
    ? { path: at === -1 ? redirect : redirect.slice(0, at), query }
    : undefined;
};

/** An answer with the headers connect passes back. */
export interface WithHeaders {
  readonly body: unknown;
  readonly headers: Readonly<Record<string, string>>;
}

/** A file or an image as the service answered it. */
export interface Download {
  readonly base64: string;
  /** Something in the file was changed, so it is not byte for byte what the service sent: say so. */
  readonly blanked?: true;
  readonly content_type: string | null;
  /**
   * The headers connect passes back, as `sendWithHeaders` gives them: link, location, retry-after,
   * the rate limits, and those the description's api.pass_headers names (`content-range` for a
   * part of a file).
   */
  readonly headers: Readonly<Record<string, string>>;
}

const SECONDS = /^\d{1,9}$/u;

/** A Retry-After given in seconds; an HTTP date or anything else is left out. */
const secondsIn = (retryAfter: string | undefined) =>
  retryAfter !== undefined && SECONDS.test(retryAfter.trim())
    ? Number(retryAfter.trim())
    : undefined;

/**
 * A request with where it goes beside the service's API, when it names somewhere: a discovered
 * target, one of an Amazon device sign-in's stores, or one of the description's media origins,
 * which connect holds to the description; and that it goes no further than there, when it says so.
 * Any other goes as it always has.
 */
const aimedAt = <A extends object>(
  input: AccountCall | ReadingPost,
  sent: A
) => {
  const targeted =
    input.target === undefined ? sent : { ...sent, target: input.target };
  const stored =
    input.site === undefined ? targeted : { ...targeted, site: input.site };
  const stopping =
    input.redirects === undefined
      ? stored
      : { ...stored, redirects: input.redirects };
  return input.media === undefined
    ? stopping
    : { ...stopping, media: { origin: input.media.origin } };
};

/** A writable copy of a read-only shape, filled one field at a time. */
type Mutable<T> = { -readonly [K in keyof T]: T[K] };

const PLAIN_GET_ONLY =
  "an exact account is for a plain GET: no other method, body, target, site or media";

/** What a worker says of its functions beside the service's description. */
export interface ServiceFunctions {
  /**
   * The functions the service has no tool of its own for: their ids, or all but the ones named. On an
   * account whose agents use the service's tools, a request made in one of these says so to connect,
   * which sends it to the API where the account allows that. A request of any other function is
   * refused there until the function goes through the tools, unless somebody turned those off for the
   * account and lets agents go on without.
   */
  readonly withoutTool?:
    | readonly string[]
    | {
        readonly allBut: readonly string[];
        /** The worker's complete list, read at startup when its contracts are ready. */
        readonly of: Effect.Effect<readonly string[]>;
      }
    | undefined;
}

const isWithoutTool = (
  id: string,
  listed: NonNullable<ServiceFunctions["withoutTool"]>
): boolean =>
  "allBut" in listed ? !listed.allBut.includes(id) : listed.includes(id);

const registration = (
  service: Service,
  listed: ServiceFunctions["withoutTool"]
) => {
  if (listed === undefined) {
    return Effect.succeed(service);
  }
  const ids =
    "allBut" in listed
      ? listed.of.pipe(
          Effect.map((all) => all.filter((id) => isWithoutTool(id, listed)))
        )
      : Effect.succeed(listed);
  return ids.pipe(Effect.map((without_tool) => ({ ...service, without_tool })));
};

/**
 * Everything a service worker shares across its functions, made from its description. `functions` says
 * what connect is told of them with their requests.
 */
export const defineService = (
  service: Service,
  { withoutTool }: ServiceFunctions = {}
) => {
  // What approval-gate shows of a call before it goes out is that call's: it has a tool or has none
  // as the function does. One with a tool goes to the API only once somebody turned the tools off for
  // the account: connect looks whether that is so.
  const whyApi = CurrentInvocation.pipe(
    Effect.map((invocation): InsteadOfTools | undefined => {
      const id = invocation?.functionId.replace(/::describe$/u, "");
      if (id === undefined || withoutTool === undefined) {
        return undefined;
      }
      return isWithoutTool(id, withoutTool)
        ? { function: id, reason: "no_tool" }
        : { reason: "tools_off" };
    })
  );
  // The account field and the failures, as a contracts file gets them without the kit.
  const shared = serviceContract(service);

  // A GET as one exact account through connect::request-exact: a connect from before it has no such
  // function, so nothing is sent. The worker's event has the status alone.
  const exactly = Effect.fnUntraced(function* exactly(
    input: AccountCall | ReadingPost,
    account: ExactAccount,
    answer: "json" | "base64"
  ) {
    const { accept, headers, method, params, path, query } = input;
    const more = [
      input.body,
      input.bytes,
      input.media,
      input.site,
      input.target,
    ];
    if (method !== "GET" || more.some((each) => each !== undefined)) {
      return yield* Effect.die(new Error(PLAIN_GET_ONLY));
    }
    const asked: Mutable<typeof requestExact.input.Type> = {
      account,
      answer,
      path,
      service: service.id,
    };
    if (accept !== undefined) {
      asked.accept = accept;
    }
    if (headers !== undefined) {
      asked.headers = headers;
    }
    if (params !== undefined) {
      asked.params = queryOf(params);
    }
    if (query !== undefined) {
      asked.query = queryOf(query);
    }
    const response = yield* call(requestExact, asked).pipe(
      Effect.catchTags({
        CallFailed: (failure) =>
          Effect.fail(
            unavailable(service.id, unanswered(input, failure, requestExact))
          ),
        // Which account, which host and why are not said: the caller asked for one exactly.
        ExactAccountRefused: () =>
          Effect.fail(unavailable(service.id, say("kit.exact-refused"))),
        NotOwner: Effect.die,
        RequestRefused: (refused) =>
          refused.said?.id === "tools.only-tools"
            ? Effect.fail(notSent(service.id, fromSaying(refused.said)))
            : Effect.die(refused),
        UnknownService: Effect.die,
      })
    );
    const log = yield* EvlogLogger;
    log.set({ [service.id]: { exact: true, status: response.status } });
    return response;
  });

  /** One request as the account it names, or the default. */
  const asNamed = Effect.fnUntraced(function* asNamed(
    input: AccountCall | ReadingPost,
    account: string | undefined,
    answer: "json" | "base64",
    redirects?: "away"
  ) {
    const log = yield* EvlogLogger;
    const sent = {
      // Connect says for a change what a missing answer leaves open, and cannot see that a POST reads.
      ...given({
        instead_of_tools: input.insteadOfTools ?? (yield* whyApi),
        reads: input.reads,
        redirects,
      }),
      ...(account === undefined ? {} : { account }),
      ...(answer === "json" ? {} : { answer }),
      ...(input.accept === undefined ? {} : { accept: input.accept }),
      ...(input.body === undefined ? {} : { body: input.body }),
      ...(input.bytes === undefined
        ? {}
        : {
            body_base64: input.bytes.base64,
            content_type: input.bytes.content_type,
          }),
      method: input.method,
      path: input.path,
      ...(input.query === undefined ? {} : { query: queryOf(input.query) }),
      service: service.id,
    };
    const aimed = aimedAt(input, sent);
    // Protocol headers only when the request names some; connect holds them to api.send_headers.
    const headed =
      input.headers === undefined
        ? aimed
        : { ...aimed, headers: input.headers };
    // A plain path goes as it always has, with no params key at all.
    const payload =
      input.params === undefined
        ? headed
        : { ...headed, params: queryOf(input.params) };
    // A path the description names in api.secret_answers goes through the door no observer sees,
    // judged on the template as written; connect judges the path filled in, and refuses where the
    // two disagree.
    const secret = asksSecret(service, input.path, input.params !== undefined);
    // Key material only for a worker whose traces keep no payload: a fault in the worker, before
    // anything is sent.
    if (secret && !payloadsOffTraces()) {
      return yield* Effect.die(new Error(PAYLOADS_ON));
    }
    // Only what reads is made again by itself when connect never took it (iii-effect's CallAgain).
    const reads = !asksForChange(input);
    const response = yield* (
      secret
        ? call(requestSecret, payload, { reads })
        : call(request, payload, { reads })
    ).pipe(
      Effect.catchTags({
        // Connect is not running, or did not answer in time: nothing a caller can fix, and the
        // sign-in is untouched.
        // The call failure's own message is the engine's text, so only the fact is said, and for a
        // change what that leaves open.
        CallFailed: (failure) =>
          Effect.fail(
            unavailable(
              service.id,
              unanswered(input, failure, secret ? requestSecret : request)
            )
          ),
        // Only the worker that registered the service sends for it, or one whoever runs the engine
        // lists beside it (CONNECT_SENDERS): any other is a fault in it.
        NotOwner: Effect.die,
        // An input for one person whose hour is over, that another request took, or that waits for another
        // one, is no fault: whoever calls asks for it, now or once that one is through.
        // Nor is a function that does not go through the service's own tools, on an account whose agents
        // use those: whoever calls is told so.
        // Any other request connect refuses, or the service not being registered, is one in the worker.
        RequestRefused: (refused) => {
          if (isNotGivenFor(refused.said)) {
            return Effect.fail(inputNotGiven(fromSaying(refused.said)));
          }
          return refused.said?.id === "tools.only-tools"
            ? Effect.fail(notSent(service.id, fromSaying(refused.said)))
            : Effect.die(refused);
        },
        UnknownService: Effect.die,
      })
    );
    log.set({
      [service.id]: {
        account: response.account,
        labels: response.labels,
        status: response.status,
      },
    });
    if (secret) {
      log.set({ [service.id]: { secret } });
    }
    return response;
  });

  /** The answer, or `ServiceRefused` when it is not a 2xx. */
  const accepted = Effect.fnUntraced(function* accepted<
    A extends Pick<typeof request.output.Type, "body" | "headers" | "status">,
  >(
    input: Parameters<typeof asksForChange>[0],
    response: A,
    answer: "json" | "base64"
  ) {
    if (response.status < 200 || response.status >= 300) {
      // The status in connect's words, and the service's own code only when its description
      // declares it: the service's message may echo what the request carried. The body is still
      // the caller's to read, through the answer itself.
      const refusal = {
        body: refusalBody(response.body, answer),
        headers: response.headers,
        status: response.status,
      };
      const { code, reason } = refusalIn(
        service,
        refusal,
        asksForChange(input)
      );
      return yield* serviceRefused(
        service.name,
        response.status,
        reason,
        code,
        secondsIn(response.headers?.["retry-after"]),
        undefined,
        fieldsIn(service, refusal)
      );
    }
    return response;
  });

  /**
   * Fails with a redirect that was not followed: any that comes back. A write answered with any other
   * 3xx says as little of whether it was done, and fails so too.
   */
  const stopped = Effect.fnUntraced(function* stopped(
    input: AccountCall | ReadingPost,
    response: Pick<
      typeof request.output.Type,
      "body" | "redirect" | "redirect_host" | "status"
    >
  ) {
    const { account, redirects } = input;
    // An exact account's request follows none, and says nothing of one.
    if (
      redirects === "none" &&
      response.redirect === undefined &&
      !Predicate.isObject(account)
    ) {
      return yield* unavailable(service.id, say("kit.redirect-unknown"));
    }
    const { status } = response;
    const isWrite = asksForChange(input);
    if (!(REDIRECTS.has(status) || (isWrite && isUndecided(status)))) {
      return;
    }
    return yield* serviceRefused(
      service.name,
      status,
      isWrite ? meantFor({ status }, true) : say("kit.redirected"),
      undefined,
      undefined,
      response.redirect_host ?? undefined
    );
  });

  // One request through connect; a non-2xx answer is `ServiceRefused`.
  const exchanged = Effect.fn(`${service.id}.send`)(function* exchange(
    input: AccountCall | ReadingPost,
    answer: "json" | "base64"
  ) {
    const { account } = input;
    const response = yield* Predicate.isObject(account)
      ? exactly(input, account, answer)
      : asNamed(input, account, answer);
    yield* stopped(input, response);
    return yield* accepted(input, response, answer);
  });

  // Only a request that carries an input for one person can lack one: elsewhere it is a fault.
  const exchange = (
    input: AccountCall | ReadingPost,
    answer: "json" | "base64"
  ) =>
    exchanged(input, answer).pipe(Effect.catchTag("InputNotGiven", Effect.die));

  /**
   * Send a request for a path the caller chose, and return the answer's body with the headers connect
   * passes back, those of the last answer when a redirect was followed. `held` is the
   * worker's own rule for reading a path: a redirect within the service goes through it too, and
   * is followed only where it answers how to send that one; otherwise the redirect is the answer.
   * Only a read's is followed: no write goes to an address the caller did not name, but the rule is
   * told where that redirect points, such as to the task the service began. One that leaves the service
   * is not followed, and the rule is not asked.
   */
  const exchangeHeld = Effect.fn(`${service.id}.sendHeld`)(function* sendHeld(
    input: Pick<
      ServiceCall,
      "accept" | "account" | "body" | "method" | "params" | "path" | "query"
    > & { readonly redirects?: "none" | undefined },
    held: (to: RedirectedTo) => Pick<ServiceCall, "params" | "path"> | undefined
  ) {
    let asked = input;
    for (let sent = 0; ; sent += 1) {
      const response = yield* asNamed(
        asked,
        asked.account,
        "json",
        "away"
      ).pipe(Effect.catchTag("InputNotGiven", Effect.die));
      const redirect = "redirect" in response ? response.redirect : undefined;
      if (redirect === undefined) {
        return yield* unavailable(service.id, say("kit.redirect-unknown"));
      }
      const to =
        redirect === null || sent === MOST_REDIRECTS
          ? undefined
          : redirectedTo(redirect);
      const where = to === undefined ? undefined : held(to);
      if (to === undefined || where === undefined || asked.method !== "GET") {
        yield* stopped(input, response);
        const { body, headers } = yield* accepted(input, response, "json");
        return { body, headers: headers ?? {} };
      }
      const log = yield* EvlogLogger;
      log.set({ [service.id]: { redirects: sent + 1 } });
      // The account that was redirected, also when the default changes meanwhile.
      asked = {
        ...given({ accept: input.accept }),
        account: response.account,
        method: "GET",
        query: to.query,
        redirects: input.redirects,
        ...where,
      };
    }
  });

  /** The same, and only the answer's body. */
  const sendHeld = (...asked: Parameters<typeof exchangeHeld>) =>
    exchangeHeld(...asked).pipe(Effect.map(({ body }) => body));

  /** Send a request as an account and return the answer's body. A non-2xx answer is `ServiceRefused`. */
  const send = (input: AccountCall | ReadingPost) =>
    exchange(input, "json").pipe(Effect.map((response) => response.body));

  /**
   * `send` for a request that carries an input given for one person (`inputFor`). While it is not
   * given for them, never or no longer, or what is given waits for somebody else, nothing is sent and it
   * fails with `InputNotGiven` (`connect/service-contract`), which the function names among its failures:
   * its caller has it asked for, and calls again. Its reason says which; an ask for the second answers
   * `taken`.
   */
  const sendGiven = (input: AccountCall) =>
    exchanged(input, "json").pipe(Effect.map((response) => response.body));

  /**
   * Send a request and return the answer's body with the headers connect passes back: `link` for
   * the next page, the rate limits, and those the description's api.pass_headers names.
   */
  const sendWithHeaders = (input: AccountCall | ReadingPost) =>
    exchange(input, "json").pipe(
      Effect.map((response): WithHeaders => ({
        body: response.body,
        headers: response.headers ?? {},
      }))
    );

  /**
   * Fetch a file or an image as it is, or part of one with a declared `range` header. Larger than
   * connect's most_answer_megabytes: `AnswerTooLarge`.
   */
  const download = (input: AccountCall) =>
    exchange(input, "base64").pipe(
      Effect.flatMap((response) =>
        typeof response.body === "string"
          ? Effect.succeed<Download>({
              ...given({ blanked: response.blanked }),
              base64: response.body,
              content_type: response.content_type ?? null,
              headers: response.headers ?? {},
            })
          : Effect.fail(unexpectedAnswer(service.name, say("kit.not-a-file")))
      )
    );

  return {
    /** The field every function takes to pick an account. */
    account: shared.account,
    /** Decode an answer with the function's schema; a mismatch is `UnexpectedAnswer`. */
    as: <A>(schema: Schema.Codec<A, unknown>) =>
      Effect.flatMap((body: unknown) =>
        Schema.decodeUnknownEffect(schema)(body).pipe(
          // The decode's message quotes the answer, and where it did not match is no name
          // connect may repeat, so only the fact is said.
          Effect.mapError(() =>
            unexpectedAnswer(service.name, say("kit.not-expected"))
          )
        )
      ),
    /** What any of the service's functions can fail with. The first two need a person. */
    Failure: shared.Failure,
    id: service.id,
    /**
     * Tells connect about the service when the worker starts. Connect keeps it, so once is
     * enough; it is repeated until connect answers because either worker may start first.
     */
    registered: Layer.effectDiscard(
      registration(service, withoutTool).pipe(
        Effect.flatMap((description) => call(registerService, description)),
        // Said once per change, not on every try: a connect that cannot answer for long would
        // otherwise be one line every five seconds. A failure's message may carry the engine's or
        // connect's text: only its tag and code.
        Effect.tapError((failure) =>
          sayOnChange(
            `Registering ${service.id} with connect`,
            `${failure._tag}${failure._tag === "CallFailed" ? `, ${failure.code}` : ""}`
          )
        ),
        Effect.tap(() =>
          sayOnChange(`Registering ${service.id} with connect`, undefined)
        ),
        Effect.retry({
          schedule: Schedule.spaced("5 seconds"),
          // A description connect refuses will not be taken on the next try either.
          while: (failure) => failure._tag === "CallFailed",
        }),
        // Which of connect's phrases refused it, by its id alone (checked against connect's
        // table): never the reason as it came over the bus, nor what its arguments would say.
        Effect.catchTag("ServiceRejected", ({ _tag, said }) =>
          Effect.logError(
            `connect did not register ${service.id} (${_tag}: ${sayingOf(fromSaying(said)).id})`
          )
        ),
        Effect.forkScoped
      )
    ),
    /**
     * The account a call would use, with its labels and state, without calling the service: the
     * one named, or the default. What a rule needs to know before the call runs.
     */
    find: (account?: string) =>
      call(getAccount, {
        ...(account === undefined ? {} : { account }),
        service: service.id,
      }).pipe(
        Effect.catchTag("CallFailed", () =>
          Effect.fail(unavailable(service.id, say("kit.connect-silent")))
        ),
        Effect.catchTag("UnknownService", Effect.die),
        // This kit registers only services connect signs in itself.
        Effect.catchTag("AccountNotFound", (failure) =>
          Effect.fail(
            "sign_in_url" in failure
              ? failure
              : unavailable(service.id, say("kit.not-expected"))
          )
        ),
        Effect.filterOrFail(
          (row) => row.services !== undefined,
          () => unavailable(service.id, say("kit.not-expected"))
        )
      ),
    /**
     * The names of the accounts connected with this service on, for a worker that looks at each of
     * them again and again (the `keys` of changes()). One that waits for a person to sign in is
     * left out until it is back. None when connect does not answer, which is said once per change:
     * the next look asks again.
     */
    // Connect lists accounts by the suite they belong to, each with the services it has on.
    connected: call(listAccounts, {
      service: service.suite?.id ?? service.id,
    }).pipe(
      Effect.map(({ accounts }) =>
        accounts
          .filter(isServiceAccount)
          .filter(
            (each) =>
              each.status === "connected" && each.services.includes(service.id)
          )
          .map(({ account }) => account)
      ),
      sayingChanges(`Listing the ${service.name} accounts`, { say: "kind" }),
      Effect.orElseSucceed((): readonly string[] => [])
    ),
    /**
     * Asks the person on the Connections page for one of the service's inputs before a request needs
     * it, and for whom when it is for one person; the request then names them with `inputFor`. It
     * answers at once: `asked`, `given` when it is there already, or `taken` while it is for somebody
     * else. For a function that does nothing but ask: one that needs an approval does not call it
     * before the person approved. An id or name connect does not take is an `InputRefused`
     * (`connect/contracts`) that says why, which the function names among its failures.
     */
    askInput: (input: Omit<typeof askInput.input.Type, "service">) =>
      call(askInput, { ...input, service: service.id }).pipe(
        Effect.catchTags({
          AccountNotFound: (failure) =>
            Effect.fail(
              "sign_in_url" in failure
                ? failure
                : unavailable(service.id, say("kit.not-expected"))
            ),
          CallFailed: () =>
            Effect.fail(unavailable(service.id, say("kit.connect-silent"))),
          // The worker's own service, which it registers: a mistake in the worker.
          NotOwner: Effect.die,
          UnknownService: Effect.die,
        })
      ),
    download,
    send,
    sendGiven,
    sendHeld,
    sendHeldWithHeaders: exchangeHeld,
    sendWithHeaders,
    service,
  };
};

const GOOGLE_IDENTITY_SCOPES = [
  "openid",
  "https://www.googleapis.com/auth/userinfo.email",
];

/** What Google calls an API nobody switched on in the project of the app that asks. */
const API_OFF = ["SERVICE_DISABLED", "accessNotConfigured"];

/** The API a Google service needs switched on (google-apis.ts), as its description says it. */
const googleSwitch = (id: string): Pick<Service["api"], "switch"> => {
  const needed = googleApiOf(id);
  return needed === undefined
    ? {}
    : { switch: { ...needed, off: API_OFF, page: GOOGLE_APIS_PAGE } };
};

/**
 * Google's refusals, as every Google API answers one (https://google.aip.dev/193):
 * `{ error: { code, message, status, details } }`, `status` one of Google's canonical codes
 * (google.rpc.Code) and `details` holding an ErrorInfo whose `reason` says more, such as
 * ACCESS_TOKEN_SCOPE_INSUFFICIENT for a token without a scope the request needs
 * (https://docs.cloud.google.com/docs/authentication/troubleshoot-adc). The older APIs (YouTube's
 * Data API) say it in `errors[].reason` instead, as insufficientPermissions or a quota's code
 * (https://developers.google.com/youtube/v3/docs/errors). The reason is read first, from the first
 * two details and the first of `errors`, and the status when no declared reason is there: what a
 * Google worker branches on, never the message. `suites.google` gives it to every Google service;
 * one outside the suite on Google's hosts (Maps) declares it itself.
 */
export const googleErrors: NonNullable<Service["errors"]> = {
  at: [
    "/error/details/0/reason",
    "/error/details/1/reason",
    "/error/errors/0/reason",
    "/error/status",
  ],
  codes: [
    "ABORTED",
    "ALREADY_EXISTS",
    "CANCELLED",
    "DATA_LOSS",
    "DEADLINE_EXCEEDED",
    "FAILED_PRECONDITION",
    "INTERNAL",
    "INVALID_ARGUMENT",
    "NOT_FOUND",
    "OUT_OF_RANGE",
    "PERMISSION_DENIED",
    "RESOURCE_EXHAUSTED",
    "UNAUTHENTICATED",
    "UNAVAILABLE",
    "UNIMPLEMENTED",
    "UNKNOWN",
    // The API is switched off in the OAuth app's project: every Google API's reason, and the older one.
    ...API_OFF,
    // The reasons a Google worker acts on: a sign-in without the scope, and a spent quota.
    "ACCESS_TOKEN_SCOPE_INSUFFICIENT",
    "insufficientPermissions",
    "quotaExceeded",
    "rateLimitExceeded",
    "dailyLimitExceeded",
    "userRateLimitExceeded",
  ],
};

/** The mail domains of private Google accounts, which no Workspace manages. */
const PRIVATE_GMAIL = ["gmail.com", "googlemail.com"];

/** Google's sign-in, and the two kept apart from it (apart.ts). */
const GOOGLE_SUITES = {
  google: { id: "google", name: "Google" },
  "google-cloud": { id: "google-cloud", name: "Google Cloud" },
  "google-health": { id: "google-health", name: "Google Health" },
};

/** A Google service's API: its address and switch, and what its worker says of limits and answers. */
const googleApi = ({
  base_url,
  id,
  limits,
  withhold,
}: Pick<Service["api"], "base_url" | "limits" | "withhold"> &
  Pick<Service, "id">) => {
  const api: Types.Mutable<Service["api"]> = { base_url, ...googleSwitch(id) };
  if (limits !== undefined) {
    api.limits = limits;
  }
  if (withhold !== undefined) {
    api.withhold = withhold;
  }
  return api;
};

/** What Google needs to say who signed in, then the service's own. */
const googleScopes = ({
  more_scopes,
  scopes: own,
}: {
  readonly more_scopes?: readonly string[];
  readonly scopes: readonly string[];
}) => {
  const scopes = [...GOOGLE_IDENTITY_SCOPES, ...own];
  return more_scopes === undefined ? { scopes } : { more_scopes, scopes };
};

const productSites = ({
  vendor_sites,
  vendor_reads,
}: Pick<Service, "vendor_sites" | "vendor_reads">) => {
  if (vendor_sites === undefined) {
    return {};
  }
  return vendor_reads === undefined
    ? { vendor_sites }
    : { vendor_sites, vendor_reads };
};

/**
 * Sign-in suites: services that share one sign-in. Each gives the service everything about signing
 * in; the service adds what is its own.
 */
export const suites = {
  /**
   * Google: one OAuth app for every Google service, registered once by whoever runs the engine
   * (connect::clients::set). `scopes` are the service's own, spelled as Google returns them, full
   * URLs. Who signed in is asked of Google itself, the same for every Google service, so Sheets
   * or Docs need no who-am-I of their own.
   */
  google: (service: {
    readonly id: string;
    readonly name: string;
    readonly base_url: string;
    readonly vendor_sites?: readonly string[];
    readonly vendor_reads?: readonly string[];
    readonly scopes: readonly string[];
    /** Asked for too, and done without where the person leaves them unticked on Google's page. */
    readonly more_scopes?: readonly string[];
    /** What it is for, in a few words, for the page's list of services. */
    readonly about?: string;
    /** Which accounts can use it, when not all can. */
    readonly limited_to?: string;
    /** What may keep it from working though it is on. */
    readonly known_limit?: string;
    /** Why the page does not tick it by itself. */
    readonly unticked_because?: string;
    /** Whether only a Workspace account can use it: a private Gmail account then leaves it off. */
    readonly workspace_only?: boolean;
    /**
     * A grant of its own, in the same press: for what would end or spoil the rest of the Google
     * sign-in (connect's apart.ts says why for each).
     */
    readonly apart?: "google-cloud" | "google-health";
    readonly withhold?: readonly Withheld[];
    /** An import needs to name this service or find it already on for the account. */
    readonly opt_in?: boolean;
    /** Google's answers never say what is left of its quotas: the one it publishes, or "none". */
    readonly limits?: NonNullable<Service["api"]["limits"]>;
  }): Service => ({
    api: googleApi(service),
    auth: {
      authorization_endpoint: "https://accounts.google.com/o/oauth2/v2/auth",
      authorization_params: {
        // A refresh token comes only with offline access and a fresh consent. Connect asks for
        // everything an account has on each time, and turns include_granted_scopes off here, so a
        // grant never picks up what is kept apart from it (oauth.ts).
        access_type: "offline",
        include_granted_scopes: "true",
        prompt: "select_account consent",
      },
      client: { type: "operator" },
      issuer: "https://accounts.google.com",
      ...googleScopes(service),
      token_endpoint: "https://oauth2.googleapis.com/token",
      type: "oauth2",
    },
    // Where whoever runs the engine registers the one Google app, for the Connections page.
    connecting: { app_from: GOOGLE_APP_FROM },
    // https://developers.google.com/identity/protocols/oauth2#expiration
    ends_early: {
      at: "https://console.cloud.google.com/auth/audience?project={project}",
      because:
        "Google ends it after 7 days while your app there is set to Testing",
      days: 7,
      fix: "Press Publish app on that page, then sign in here once more. After that it has no such end",
    },
    errors: googleErrors,
    id: service.id,
    identity: {
      id: "sub",
      name: "email",
      url: "https://openidconnect.googleapis.com/v1/userinfo",
    },
    name: service.name,
    ...wordsOf(service),
    ...productSites(service),
    ...(service.opt_in === true ? { opt_in: true } : {}),
    not_for: service.workspace_only === true ? PRIVATE_GMAIL : [],
    suite: GOOGLE_SUITES[service.apart ?? "google"],
  }),
};
