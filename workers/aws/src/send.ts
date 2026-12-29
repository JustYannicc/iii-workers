// One request through connect, as the sign-in a call names, and what comes of its answer. Every
// AWS request of the worker goes through `send`; it puts the answer's status on the wide event
// and turns connect's and AWS's refusals into the worker's failures.
import { getAccount, request } from "connect/contracts";
import { given, wasNotSent } from "connect/service";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import type { Json } from "effect/Schema";
import { call, EvlogLogger } from "iii-effect";

import { takeOver } from "./choices.ts";
import type { SignIn } from "./choices.ts";
import { readReply } from "./connect.ts";
import type { Sent } from "./connect.ts";
import { isFields, withholdText } from "./credentials.ts";
import { settings } from "./settings.ts";
import {
  AccountNotFound,
  AnswerTooLarge,
  AwsRefused,
  ConnectNotReady,
  ServiceUnavailable,
  SignInRequired,
} from "./shapes.ts";

/** Put what a call is about on its wide event, beside the status `send` adds. */
export const note = (
  fields: Readonly<Record<string, string | number | boolean | undefined>>
) =>
  Effect.gen(function* noteOnEvent() {
    const log = yield* EvlogLogger;
    log.set({ aws: given(fields) });
  });

/** A reason from connect or the engine can quote an answer: credentials in it are withheld. */
const unavailable = (reason: string) =>
  new ServiceUnavailable({ reason: withholdText(reason), service: "aws" });

/**
 * Connect's own refusals. Connect not knowing AWS is said plainly, as connect being unready; a
 * request it refuses is a fault in this worker, as connect's kit treats it.
 */
const fromConnect = {
  // connect's own failures, as this worker's (shapes.ts), so its contracts need none of connect's.
  AccountNotFound: (failure: {
    readonly account?: string | undefined;
    readonly available: readonly string[];
    readonly service: string;
    readonly sign_in_url: string;
  }) => {
    const known = {
      available: failure.available,
      service: failure.service,
      sign_in_url: failure.sign_in_url,
    };
    return Effect.fail(
      new AccountNotFound(
        failure.account === undefined
          ? known
          : { ...known, account: failure.account }
      )
    );
  },
  AnswerTooLarge: (failure: {
    readonly bytes: number;
    readonly most: number;
    readonly service: string;
  }) =>
    Effect.fail(
      new AnswerTooLarge({
        bytes: failure.bytes,
        most: failure.most,
        service: failure.service,
      })
    ),
  CallFailed: ({ message }: { message: string }) =>
    Effect.fail(unavailable(`connect did not answer: ${message}`)),
  // Connect refuses this to a worker that may not send for the service, and this one is the
  // service's own: a fault, as in connect's kit.
  NotOwner: Effect.die,
  RequestRefused: Effect.die,
  ServiceUnavailable: ({ reason }: { readonly reason: string }) =>
    Effect.fail(unavailable(reason)),
  SignInRequired: (failure: {
    readonly account: string;
    readonly reason: string;
    readonly service: string;
    readonly sign_in_url: string;
  }) =>
    Effect.fail(
      new SignInRequired({
        account: failure.account,
        reason: withholdText(failure.reason),
        service: failure.service,
        sign_in_url: failure.sign_in_url,
      })
    ),
  UnknownService: () =>
    Effect.fail(
      new ConnectNotReady({
        reason:
          "connect does not know AWS: it has no IAM Identity Center sign-in",
      })
    ),
};

/** Where AWS puts a refusal's reason in a JSON body, in the order they are read. */
const REASON_FIELDS = [
  "message",
  "Message",
  "error_description",
  "error",
  "__type",
] as const;

/** AWS's reason from a refusal's body: the text, or its message, Message, error or __type. */
const reasonOf = (body: Json): string => {
  if (Predicate.isString(body) && body.trim() !== "") {
    return withholdText(body.slice(0, 300));
  }
  if (isFields(body)) {
    const reason = REASON_FIELDS.map((key) => body[key]).find(
      (value) => Predicate.isString(value) && value !== ""
    );
    if (Predicate.isString(reason)) {
      return withholdText(reason.slice(0, 300));
    }
  }
  return "no reason given";
};

const MAY_HAVE_RUN =
  "The request may have reached AWS and the tool may have run: check in AWS before asking again";

/** Codes of a call that was refused before connect sent anything: nothing reached AWS. */
const NOT_SENT = new Set([
  "invalid_input",
  "function_not_found",
  "FORBIDDEN",
  "caller_unanswered",
  "denied",
  "held",
  "rules_unavailable",
]);

/** Connect's phrase for a request it did not send, since the engine did not say who asks. */
const CALLER_UNKNOWN = "owner-only.caller-unknown";

/**
 * A tool call that got no answer may have reached AWS: a script may have run. Said so, so nobody
 * asks again blindly; only a call refused before it went out says otherwise.
 */
const unanswered =
  (minutes: number) =>
  (failure: { readonly code: string; readonly message: string }) =>
    Effect.fail(
      unavailable(
        NOT_SENT.has(failure.code)
          ? `connect did not take the request: ${failure.message}`
          : `${failure.code === "TIMEOUT" ? `no answer within ${minutes} minutes` : `connect did not answer: ${failure.message}`}. ${MAY_HAVE_RUN}`
      )
    );

/**
 * Send one request; a non-2xx answer is `AwsRefused` with AWS's reason. A signed request waits up
 * to the `tool_call_minutes` setting, since a script runs as long as it runs. `mayRun` marks the
 * request that runs a tool (MCP's tools/call): when it gets no answer, its failure says the tool
 * may have run. The protocol's other requests run nothing.
 */
export const send = Effect.fn("aws.send")(function* send(
  input: Omit<Sent, "service">,
  mayRun: boolean
) {
  const log = yield* EvlogLogger;
  const { tool_call_minutes: minutes } = yield* settings.get;
  // The protocol's other requests run nothing, so connect leaves no change open for them.
  const asked = {
    ...input,
    ...(!mayRun && input.method === "POST" && { reads: true as const }),
    service: "aws",
  };
  const answer = yield* input.sign === undefined || !mayRun
    ? call(
        request,
        asked,
        input.sign === undefined ? {} : { timeout: `${minutes} minutes` }
      ).pipe(Effect.catchTags(fromConnect))
    : call(request, asked, { timeout: `${minutes} minutes` }).pipe(
        Effect.catchTags({
          ...fromConnect,
          CallFailed: unanswered(minutes),
          // Connect's own wait for AWS ran out, or AWS went away mid-call, unless connect knows that
          // nothing went out.
          ServiceUnavailable: (failure) =>
            Effect.fail(
              unavailable(
                failure.said?.id === CALLER_UNKNOWN || wasNotSent(failure)
                  ? failure.reason
                  : `${failure.reason.replace(/\.$/u, "")}. ${MAY_HAVE_RUN}`
              )
            ),
        })
      );
  const reply = yield* readReply(answer);
  log.set({ aws: { status: reply.status } });
  if (reply.status < 200 || reply.status >= 300) {
    // A 5xx to a tool call can come from AWS's front end after the tool started, and a redirect does
    // not say what became of it. Only a 4xx says that it did not run.
    const reason = reasonOf(reply.body);
    const isOpen = mayRun && (reply.status < 400 || reply.status >= 500);
    return yield* new AwsRefused({
      reason: isOpen ? `${reason}. ${MAY_HAVE_RUN}` : reason,
      status: reply.status,
    });
  }
  return reply;
});

/** What connect says of a sign-in (the one named, or its default for AWS), whatever its status. */
const asConnectHas = (account: string | undefined) =>
  call(
    getAccount,
    account === undefined ? { service: "aws" } : { account, service: "aws" }
  ).pipe(
    Effect.filterOrFail(
      (found) => found.identity !== undefined,
      () => unavailable("connect did not return an AWS account")
    ),
    Effect.catchTags({
      AccountNotFound: (failure) =>
        "sign_in_url" in failure
          ? fromConnect.AccountNotFound(failure)
          : fromConnect.UnknownService(),
      CallFailed: fromConnect.CallFailed,
      UnknownService: fromConnect.UnknownService,
    })
  );

type Found = Effect.Success<ReturnType<typeof asConnectHas>>;

/**
 * The sign-in with the id the person's choices are kept under, and those an earlier version kept
 * under its name taken over to it. A connect from before ids gives none, and the choices cannot
 * be found by a name: that is refused, never read as nothing chosen.
 */
const withChoices = (found: Found) =>
  Effect.gen(function* takingOver() {
    if (found.account_id === undefined) {
      return yield* new ConnectNotReady({
        reason:
          "connect does not say which account a sign-in is (account_id), so its production marks cannot be read",
      });
    }
    const signIn: SignIn = {
      id: found.account_id,
      identity: `${found.identity.id} ${found.connected_at}`,
      name: found.account,
    };
    yield* takeOver(signIn);
    return signIn;
  });

/** Take over what an earlier version kept for a sign-in, also for one that needs its person. */
export const takeOverFor = (account: string) =>
  asConnectHas(account).pipe(Effect.flatMap(withChoices));

/**
 * The sign-in a call would use. One that needs its person is refused, but its earlier choices are
 * taken over first: the person may rename it before signing in again.
 */
export const signInOf = (account: string | undefined) =>
  Effect.gen(function* lookingUp() {
    const found = yield* asConnectHas(account);
    if (found.status !== "needs_sign_in") {
      return yield* withChoices(found);
    }
    // Signing in again is what the person has to do, whether or not this worked. The failure is
    // not quoted: it can name the sign-in.
    yield* withChoices(found).pipe(
      Effect.tapError(({ _tag }) =>
        Effect.logWarning(
          `what an earlier version saved for a sign-in that needs its person was not taken over (${_tag}); the next call or check tries again`
        )
      ),
      Effect.ignore
    );
    return yield* fromConnect.SignInRequired({
      ...found,
      reason: found.reason ?? "Sign in to AWS again.",
    });
  });

/**
 * Refuse what was read by the sign-in's name when the name has gone to another one meanwhile: it
 * is about that one's accounts. Asked after the read, before anything of it is saved.
 */
export const stillNamed = (signIn: SignIn) =>
  asConnectHas(signIn.name).pipe(
    Effect.filterOrFail(
      (found) => found.account_id === signIn.id,
      () =>
        unavailable(
          "the sign-in was renamed while its accounts were read, so nothing was saved; try again"
        )
    ),
    Effect.asVoid
  );
