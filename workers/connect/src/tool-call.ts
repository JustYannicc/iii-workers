// connect::call-tool, beside connect::request (functions.ts): the same workers may ask it, held by
// the same check before any account is read. Where the two differ, on purpose:
// - The sign-in is the account's one for tools (tool-sign-in.ts), never its own.
// - It goes to the one address in api.tools.url. No redirect is followed, within the service either.
// - The engine lets no observer see it, and its event names no account.
// - Before each send the service must be on for the account at the address it was turned on for, as
//   for a request, and the sign-in must have been made for this service's tools at this address.
// - No rate limit is recorded, and the description's api.headers and client_id_header are not sent:
//   both are the API's.
// - A failure says whether anything can have been done (may_have_run). A call goes out again only
//   after a 401, which says that nothing was done, and only as the very sign-in it began with.
// - One deadline holds everything it does, shorter than its caller waits.
// - The service may ask the person before it runs the tool. The question goes to a gate that can show
//   it (tool-questions.ts), the call fails with its number, and the same call goes on with the answer
//   in a later run of the function that made it (tool-waiting.ts). Without such a gate it is refused.
// Nothing here leads to the service's API.
import { isDeepStrictEqual } from "node:util";

import { Clock, Effect, Option, Redacted } from "effect";
import type { Schema } from "effect";
import {
  CurrentInvocation,
  EvlogLogger,
  implement,
  ownNamespace,
} from "iii-effect";

import {
  boundOf,
  findAccount,
  onOf,
  publicUrl,
  services,
  signInUrl,
  storedAccount,
  suiteOf,
} from "./accounts.ts";
import type { AccountRecord } from "./accounts.ts";
import { callTool } from "./contracts.ts";
import type { Service } from "./contracts.ts";
import {
  noClearAnswer,
  signInRequired,
  toolFailed,
  toolRefused,
  unavailable,
} from "./failures.ts";
import { isObject } from "./json-pointer.ts";
import { retryTime } from "./limit-observations.ts";
import { kindSaid, nameOf, say, statusMeant } from "./said.ts";
import { serviceForRequest } from "./service-for-request.ts";
import type { ServiceTools } from "./service-tools.ts";
import { judge, listedWithout, nothingDone } from "./tool-answer.ts";
import type { ToolOutcome } from "./tool-answer.ts";
import { costOf, ToolCounts } from "./tool-counts.ts";
import { QuestionOpen, ToolNotListed } from "./tool-failures.ts";
import {
  answerTo,
  formOf,
  requestDigest,
  requestText,
} from "./tool-question.ts";
import { Questions } from "./tool-questions.ts";
import { ToolSignIns, toolSignInRequired } from "./tool-sign-in.ts";
import type { ToolSignIn } from "./tool-sign-in.ts";
import { ToolWaiting } from "./tool-waiting.ts";
import type { Asking, ToolResult } from "./tool-waiting.ts";
import { exchange } from "./tool-wire.ts";

/**
 * Everything one call does, from its account to its answer. The wait for the caller's name comes
 * before it, and the kit waits longer than both together (tool-kit.ts).
 */
export const CALL_DEADLINE = "18 seconds";
const LIST_WITHIN = "5 seconds";

type ToolCall = Pick<
  typeof callTool.input.Type,
  "arguments" | "fresh" | "reads" | "tool" | "unattended"
>;

/** Whether a call went out that may have been done: until its answer says that it was not. */
interface Going {
  out: boolean;
}

const isoOf = (millis: number | undefined) =>
  millis === undefined ? undefined : new Date(millis).toISOString();

/** Whether the server's own list lacks the tool; a list that cannot be read says nothing. */
const isGone = (
  service: Service,
  tools: ServiceTools,
  signIn: ToolSignIn,
  tool: string
) =>
  exchange(service, tools, signIn, { method: "tools/list" }).pipe(
    Effect.timeout(LIST_WITHIN),
    Effect.map((arrived) => listedWithout(arrived, tool)),
    // Swallowed on purpose: the refusal itself is said, only without knowing that the tool is gone.
    Effect.orElseSucceed(() => false)
  );

const resultOf = ({
  content,
  structured,
}: Extract<ToolOutcome, { readonly _tag: "answered" }>): ToolResult =>
  structured === undefined ? { content } : { content, structured };

/** What a judged call comes to for its caller: its answer, or the failure that says why. */
const settle = Effect.fnUntraced(function* settle(
  service: Service,
  tools: ServiceTools,
  signIn: ToolSignIn,
  tool: string,
  outcome: Exclude<ToolOutcome, { readonly _tag: "asks" | "unauthorized" }>,
  retryAfter: string | undefined,
  partDone: boolean
) {
  const now = yield* Clock.currentTimeMillis;
  const again = retryTime(retryAfter, now);
  if (outcome._tag === "answered") {
    return resultOf(outcome);
  }
  if (outcome._tag === "refused") {
    const { by, mayHaveRun } = outcome;
    return yield* toolRefused(
      service.name,
      by,
      mayHaveRun,
      by === "limit" ? isoOf(again) : undefined,
      partDone
    );
  }
  if (outcome._tag === "failed") {
    const { code, mayHaveRun, maybeGone, nowhere, status } = outcome;
    if (maybeGone && (yield* isGone(service, tools, signIn, tool))) {
      return yield* toolRefused(
        service.name,
        "gone",
        false,
        undefined,
        partDone
      );
    }
    if (nowhere) {
      const reason = say("tools.nowhere");
      return yield* mayHaveRun
        ? noClearAnswer(service.id, reason)
        : unavailable(service.id, reason);
    }
    return yield* toolFailed(
      service.name,
      {
        code,
        mayHaveRun,
        retryAfter:
          again === undefined ? undefined : Math.ceil((again - now) / 1000),
        status,
      },
      statusMeant(status)
    );
  }
  if (outcome._tag === "redirected") {
    return yield* toolFailed(
      service.name,
      { code: "other", mayHaveRun: true, status: outcome.status },
      say("tools.redirected")
    );
  }
  return yield* noClearAnswer(
    service.id,
    say("tools.unclear", { kind: kindSaid("other") })
  );
});

/** Refuses a sign-in the person did not make for this service, on now, at this address. */
const agreedTo = Effect.fnUntraced(function* agreedTo(
  service: Service,
  tools: ServiceTools,
  record: AccountRecord,
  { madeFor }: ToolSignIn
) {
  const on = onOf(record)[service.id];
  if (on === undefined) {
    return yield* signInRequired({
      account: record.account,
      reason: say("credentials.not-turned-on", { service: nameOf(service) }),
      service: record.service,
      sign_in_url: signInUrl(yield* publicUrl, service.id, record.account),
    });
  }
  if (
    on !== boundOf(service) ||
    madeFor.service !== service.id ||
    madeFor.url !== tools.url
  ) {
    return yield* yield* toolSignInRequired(
      record,
      say("credentials.sign-in-moved", { service: nameOf(service) })
    );
  }
});

/** The account a call is made as: as it was found, and read again before a second send. */
export interface CallAccount<E, R> {
  readonly again: Effect.Effect<AccountRecord, E, R>;
  readonly record: AccountRecord;
}

/** Which function's run a call belongs to, as the engine says it: nothing outside of one. */
const runNow = CurrentInvocation.pipe(
  Effect.map((invocation) => {
    const caller = invocation?.caller;
    return caller?.function === undefined || caller.invocation === undefined
      ? undefined
      : { function: caller.function, invocation: caller.invocation };
  })
);

/**
 * Hands a service's question to the gate and fails with its number; or refuses the call, where the
 * question is none a person can be shown whole, or no gate takes it.
 */
const askPerson = Effect.fnUntraced(function* askPerson(
  service: Service,
  tools: ServiceTools,
  record: AccountRecord,
  { arguments: given, tool }: ToolCall,
  asking: Asking | undefined,
  result: Schema.Json,
  /** When the call began: an account forgotten since keeps no question. */
  begun: number
) {
  const waiting = yield* ToolWaiting;
  const snapshot = asking === undefined ? undefined : waiting.snapshot(asking);
  const doneBefore = snapshot?.doneBefore ?? 0;
  const refused = toolRefused(
    service.name,
    "question",
    false,
    undefined,
    doneBefore > 0
  );
  const form = formOf(result, tools.questions);
  const request = isObject(given) ? requestText(tool, given) : undefined;
  if (
    asking === undefined ||
    snapshot === undefined ||
    form === undefined ||
    request === undefined
  ) {
    return yield* refused;
  }
  const open = yield* (yield* Questions).ask(
    {
      account: record.account,
      digest: snapshot.digest,
      doneBefore,
      form,
      function: asking.function,
      namespace: yield* ownNamespace,
      request,
      service: service.name,
    },
    yield* Clock.currentTimeMillis
  );
  if (Option.isNone(open)) {
    return yield* refused;
  }
  const { number } = open.value;
  if (!(yield* waiting.asked(asking, form, open.value, snapshot, begun))) {
    return yield* refused;
  }
  return yield* new QuestionOpen({ number, service: service.name });
});

/** What a question about a call is kept by; nothing where the service is to ask none. */
const askingOf = Effect.fnUntraced(function* askingOf(
  service: Service,
  tools: ServiceTools,
  { account_id: accountId }: AccountRecord,
  { arguments: given, fresh, reads, tool, unattended }: ToolCall,
  { id: signIn }: ToolSignIn
) {
  const run = yield* runNow;
  return (tools.questions?.allows?.length ?? 0) > 0 &&
    unattended !== true &&
    run !== undefined &&
    accountId !== undefined &&
    isObject(given) &&
    (yield* (yield* Questions).ready)
    ? ({
        ...run,
        accountId,
        digest: requestDigest(tool, given),
        fresh: fresh === true,
        reads: reads === true,
        service: service.id,
        signIn,
      } satisfies Asking)
    : undefined;
});

/** Calls a tool the description names, as an account, and says what came of it. */
export const callAs = Effect.fn("connect.callAs")(function* callAs<E, R>(
  service: Service,
  tools: ServiceTools,
  { again, record }: CallAccount<E, R>,
  input: ToolCall,
  going: Going
) {
  const { arguments: given, tool } = input;
  const signIns = yield* ToolSignIns;
  const counts = yield* ToolCounts;
  const questions = yield* Questions;
  const waiting = yield* ToolWaiting;
  const over = (signIn: ToolSignIn) =>
    signIns
      .ended(service, record, signIn)
      .pipe(Effect.flatMap((failure) => Effect.fail(failure)));
  const begun = yield* Clock.currentTimeMillis;
  let first = yield* signIns.current(service, record);
  yield* agreedTo(service, tools, record, first);
  const asking = yield* askingOf(service, tools, record, input, first);
  const stillOn = Effect.gen(function* stillOn() {
    const current = yield* signIns.current(service, record);
    const account = yield* again;
    if (
      current.id !== first.id ||
      account.account_id !== record.account_id ||
      account.status !== "connected" ||
      account.service !== record.service ||
      account.account !== record.account
    ) {
      return false;
    }
    yield* agreedTo(service, tools, account, current);
    first = current;
    return true;
  }).pipe(Effect.orElseSucceed(() => false));
  const { renewsAt, total } = yield* counts.today(service);
  const { most } = tools.day ?? {};
  const spent = most !== undefined && total + costOf(service, tool) > most;
  /** Refused by the limit, unless what is kept of an earlier run answers it without a call. */
  const next =
    asking === undefined || (spent && !waiting.mayHold(asking))
      ? ({ _tag: "plain" } as const)
      : yield* waiting.next(asking, questions.take, stillOn);
  if (next._tag === "kept") {
    return next.result;
  }
  if (next._tag === "may_be_done") {
    return yield* noClearAnswer(service.id, say("tools.done-before"));
  }
  // Of the calls before this one: what comes of this one says its own failure.
  const partDone = asking !== undefined && waiting.before(asking) > 0;
  if (next._tag === "unanswered") {
    return yield* toolRefused(
      service.name,
      "question",
      false,
      undefined,
      partDone
    );
  }
  if (next._tag === "said_no") {
    return yield* toolRefused(
      service.name,
      "person",
      false,
      undefined,
      partDone || next.partDone
    );
  }
  if (spent) {
    return yield* toolRefused(service.name, "limit", false, renewsAt, partDone);
  }
  const answered =
    next._tag === "answer" ? answerTo(next.form, next.value) : undefined;
  const attempt = Effect.fnUntraced(function* attempt(signIn: ToolSignIn) {
    if (
      next._tag === "answer" &&
      (yield* Clock.currentTimeMillis) >= next.until
    ) {
      return yield* toolRefused(
        service.name,
        "question",
        false,
        undefined,
        partDone
      );
    }
    const fullUntil = yield* counts.add(service, record, tool);
    if (fullUntil !== undefined) {
      return yield* toolRefused(
        service.name,
        "limit",
        false,
        fullUntil,
        partDone
      );
    }
    // Noted before it goes out: whatever ends this call from here on, it is not sent again.
    const step =
      asking === undefined
        ? undefined
        : yield* waiting.goesOut(asking, answered !== undefined);
    going.out = true;
    const arrived = yield* exchange(service, tools, signIn, {
      answered,
      arguments: given,
      forms: asking !== undefined,
      method: "tools/call",
      tool,
    }).pipe(
      Effect.tapError((failure) =>
        failure.may_have_run === true
          ? Effect.void
          : (step?.undone ?? Effect.void)
      )
    );
    const outcome = judge(service, tools, arrived);
    going.out = !nothingDone(outcome);
    if (step !== undefined && nothingDone(outcome)) {
      yield* step.undone;
    } else if (step !== undefined && outcome._tag === "answered") {
      yield* step.done(resultOf(outcome));
    }
    return { outcome, retryAfter: arrived.retryAfter };
  });
  const settled = Effect.fnUntraced(function* settled(
    signIn: ToolSignIn,
    { outcome, retryAfter }: Effect.Success<ReturnType<typeof attempt>>
  ) {
    if (outcome._tag === "unauthorized") {
      return yield* over(signIn);
    }
    if (outcome._tag === "asks") {
      const { result } = outcome;
      return yield* askPerson(
        service,
        tools,
        record,
        input,
        asking,
        result,
        begun
      );
    }
    return yield* settle(
      service,
      tools,
      signIn,
      tool,
      outcome,
      retryAfter,
      partDone
    );
  });
  const answer = yield* attempt(first);
  if (answer.outcome._tag !== "unauthorized") {
    return yield* settled(first, answer);
  }
  const second = yield* signIns.renewed(service, record, first);
  // Somebody signed in again meanwhile, perhaps as someone else: the call was not made as them.
  if (second.id !== first.id) {
    return yield* unavailable(service.id, say("tools.sign-in-replaced"));
  }
  if (Redacted.value(second.token) === Redacted.value(first.token)) {
    return yield* over(second);
  }
  // The person may have switched the service off since the call began.
  yield* agreedTo(service, tools, yield* again, second);
  return yield* settled(second, yield* attempt(second));
});

/** The account as stored now, or that it was removed: another one may have its name since. */
const stillThere = Effect.fnUntraced(function* stillThere(
  record: AccountRecord,
  service: Service
) {
  const registered = yield* services.get(service.id);
  if (
    Option.isNone(registered) ||
    !isDeepStrictEqual(registered.value, service)
  ) {
    return yield* unavailable(service.id, say("tools.sign-in-replaced"));
  }
  const stored = yield* storedAccount(record);
  return Option.isSome(stored) && stored.value.account_id === record.account_id
    ? stored.value
    : yield* yield* toolSignInRequired(record, say("credentials.removed"));
});

export const callToolLive = implement(callTool, (input) =>
  Effect.gen(function* callToolHandler() {
    const log = yield* EvlogLogger;
    const going: Going = { out: false };
    const answered = yield* Effect.gen(function* called() {
      // Who may ask, exactly as for connect::request, before any account is read.
      const service = yield* serviceForRequest(input.service, false);
      const { tools } = service.api;
      // Compared with the list before it is written anywhere: until then it is the caller's word.
      if (tools === undefined || !tools.names.includes(input.tool)) {
        return yield* new ToolNotListed({ service: service.name });
      }
      log.set({ connect: { tool: input.tool } });
      const record = yield* findAccount(
        suiteOf(service),
        input.account,
        service.id,
        service
      );
      return yield* callAs(
        service,
        tools,
        { again: stillThere(record, service), record },
        input,
        going
      );
    }).pipe(Effect.timeoutOption(CALL_DEADLINE));
    if (Option.isSome(answered)) {
      return answered.value;
    }
    const late = say("tools.unclear", { kind: kindSaid("timeout") });
    return yield* going.out
      ? noClearAnswer(input.service, late)
      : unavailable(input.service, say("tools.too-late"));
  })
);
