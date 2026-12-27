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
// Nothing here leads to the service's API.
import { Clock, Effect, Option, Redacted } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import {
  boundOf,
  findAccount,
  onOf,
  publicUrl,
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
import { retryTime } from "./limit-observations.ts";
import { kindSaid, nameOf, say, statusMeant } from "./said.ts";
import { serviceForRequest } from "./service-for-request.ts";
import type { ServiceTools } from "./service-tools.ts";
import { judge, listedWithout, nothingDone } from "./tool-answer.ts";
import type { ToolOutcome } from "./tool-answer.ts";
import { costOf, ToolCounts } from "./tool-counts.ts";
import { ToolNotListed } from "./tool-failures.ts";
import { ToolSignIns, toolSignInRequired } from "./tool-sign-in.ts";
import type { ToolSignIn } from "./tool-sign-in.ts";
import { exchange } from "./tool-wire.ts";

/**
 * Everything one call does, from its account to its answer. The wait for the caller's name comes
 * before it, and the kit waits longer than both together (tool-kit.ts).
 */
export const CALL_DEADLINE = "18 seconds";
const LIST_WITHIN = "5 seconds";

type ToolCall = Pick<typeof callTool.input.Type, "arguments" | "tool">;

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

/** What a judged call comes to for its caller: its answer, or the failure that says why. */
const settle = Effect.fnUntraced(function* settle(
  service: Service,
  tools: ServiceTools,
  signIn: ToolSignIn,
  tool: string,
  outcome: Exclude<ToolOutcome, { readonly _tag: "unauthorized" }>,
  retryAfter: string | undefined
) {
  const now = yield* Clock.currentTimeMillis;
  const again = retryTime(retryAfter, now);
  if (outcome._tag === "answered") {
    const { content, structured } = outcome;
    return structured === undefined ? { content } : { content, structured };
  }
  if (outcome._tag === "refused") {
    const { by, mayHaveRun } = outcome;
    return yield* toolRefused(
      service.name,
      by,
      mayHaveRun,
      by === "limit" ? isoOf(again) : undefined
    );
  }
  if (outcome._tag === "failed") {
    const { code, mayHaveRun, maybeGone, nowhere, status } = outcome;
    if (maybeGone && (yield* isGone(service, tools, signIn, tool))) {
      return yield* toolRefused(service.name, "gone");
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
    madeFor.origin !== new URL(tools.url).origin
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

/** Calls a tool the description names, as an account, and says what came of it. */
export const callAs = Effect.fn("connect.callAs")(function* callAs<E, R>(
  service: Service,
  tools: ServiceTools,
  { again, record }: CallAccount<E, R>,
  { arguments: given, tool }: ToolCall,
  going: Going
) {
  const signIns = yield* ToolSignIns;
  const counts = yield* ToolCounts;
  const attempt = Effect.fnUntraced(function* attempt(signIn: ToolSignIn) {
    yield* counts.add(service, record, tool);
    going.out = true;
    const arrived = yield* exchange(service, tools, signIn, {
      arguments: given,
      method: "tools/call",
      tool,
    });
    const outcome = judge(service, tools, arrived);
    going.out = !nothingDone(outcome);
    return { outcome, retryAfter: arrived.retryAfter };
  });
  const over = (signIn: ToolSignIn) =>
    signIns
      .ended(service, record, signIn)
      .pipe(Effect.flatMap((failure) => Effect.fail(failure)));
  const first = yield* signIns.current(service, record);
  yield* agreedTo(service, tools, record, first);
  const { renewsAt, total } = yield* counts.today(service);
  const { most } = tools.day ?? {};
  if (most !== undefined && total + costOf(service, tool) > most) {
    return yield* toolRefused(service.name, "limit", false, renewsAt);
  }
  const answer = yield* attempt(first);
  if (answer.outcome._tag !== "unauthorized") {
    const { outcome, retryAfter } = answer;
    return yield* settle(service, tools, first, tool, outcome, retryAfter);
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
  const { outcome, retryAfter } = yield* attempt(second);
  return outcome._tag === "unauthorized"
    ? yield* over(second)
    : yield* settle(service, tools, second, tool, outcome, retryAfter);
});

/** The account as stored now, or that it was removed: another one may have its name since. */
const stillThere = Effect.fnUntraced(function* stillThere(
  record: AccountRecord
) {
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
        { again: stillThere(record), record },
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
