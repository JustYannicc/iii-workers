// One request through connect, as the sign-in a call names, and what comes of its answer. Every
// AWS request of the worker goes through `send`; it puts the answer's status on the wide event
// and turns connect's and AWS's refusals into the worker's failures.
import { getAccount, request } from "connect/contracts";
import { given } from "connect/service";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import type { Json } from "effect/Schema";
import { call, EvlogLogger } from "iii-effect";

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
  // Connect refuses this only for a service only its own worker reads (auth.read_by: owner),
  // which this one is not: a fault, as in connect's kit.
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
  "denied",
  "held",
  "rules_unavailable",
]);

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
  const answer = yield* input.sign === undefined || !mayRun
    ? call(
        request,
        { ...input, service: "aws" },
        input.sign === undefined ? {} : { timeout: `${minutes} minutes` }
      ).pipe(Effect.catchTags(fromConnect))
    : call(
        request,
        { ...input, service: "aws" },
        { timeout: `${minutes} minutes` }
      ).pipe(
        Effect.catchTags({
          ...fromConnect,
          CallFailed: unanswered(minutes),
          // Connect's own wait for AWS ran out, or AWS went away mid-call.
          ServiceUnavailable: ({ reason }) =>
            Effect.fail(unavailable(`${reason}. ${MAY_HAVE_RUN}`)),
        })
      );
  const reply = yield* readReply(answer);
  log.set({ aws: { status: reply.status } });
  if (reply.status < 200 || reply.status >= 300) {
    // A 5xx to a tool call can come from AWS's front end after the tool started.
    const reason = reasonOf(reply.body);
    return yield* new AwsRefused({
      reason:
        mayRun && reply.status >= 500 ? `${reason}. ${MAY_HAVE_RUN}` : reason,
      status: reply.status,
    });
  }
  return reply;
});

/**
 * The sign-in a call would use (the one named, or connect's default for AWS), with the id the
 * person's choices are kept under. A connect from before ids gives none, and the choices cannot be
 * found by a name: that is refused, never read as nothing chosen.
 */
export const signInOf = (account: string | undefined) =>
  call(
    getAccount,
    account === undefined ? { service: "aws" } : { account, service: "aws" }
  ).pipe(
    Effect.filterOrFail(
      (found) => found.identity !== undefined,
      () => unavailable("connect did not return an AWS account")
    ),
    Effect.flatMap((found) =>
      found.status === "needs_sign_in"
        ? fromConnect.SignInRequired({
            ...found,
            reason: found.reason ?? "Sign in to AWS again.",
          })
        : Effect.succeed(found)
    ),
    Effect.flatMap((found) =>
      found.account_id === undefined
        ? Effect.fail(
            new ConnectNotReady({
              reason:
                "connect does not say which account a sign-in is (account_id), so its production marks cannot be read",
            })
          )
        : Effect.succeed({
            id: found.account_id,
            identity: `${found.identity.id} ${found.connected_at}`,
            name: found.account,
          })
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
