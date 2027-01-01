import { freshNonce, receiptKey, verifies } from "approval-receipt";
// The check itself: a person's allow of exactly this call, spent once. See index.ts.
import { Duration, Effect, Option, Schema } from "effect";
import {
  call,
  CallerWait,
  CurrentInvocation,
  EvlogLogger,
  implement,
  settledCaller,
} from "iii-effect";
import { defineFunction } from "iii-effect/contract";
import type { OnBehalf } from "iii-effect/contract";

import { describeId, NeedsPersonApproval } from "./contract.ts";
import type { describeContract, Reason } from "./contract.ts";
import { strayLine } from "./line-asked.ts";
import { canLeaveOut, isStrange } from "./line-made.ts";
import { hasNoRoom, unseenInText } from "./line-words.ts";
import {
  approvedArguments,
  issue,
  withoutCaller,
} from "./proofs/person-approved.ts";
import type { ApprovalSpec } from "./proofs/person-approved.ts";
import { consumeReceipt } from "./receipt.ts";
import { refusalSaid } from "./refused-said.ts";
import { GATE_WAY, wayOf } from "./ways.ts";
import type { Way } from "./ways.ts";

/** A function every approval-gate registers, receipts or not. */
const GATE_HOOK = "approval::gate";

const WORDS: Record<Reason, string> = {
  allow_used:
    "A person allowed this call, and that allow was already used by an earlier run; ask again.",
  arguments_changed:
    "A person allowed a call of this function with other arguments; ask again with these.",
  arguments_unreadable:
    "Its arguments as they arrived cannot be compared with what the person approved.",
  not_shown_in_full:
    "This call holds more than approval-gate's excerpt shows (strings up to 256 characters, 64 levels deep, values under credential names hidden), its function's line can leave names out, or its line got longer than that excerpt once every value in it was written out, and no allow says the person was shown all of it. It has to be allowed where the whole call is shown, such as Inbox's decision page, with nothing hidden, in a deployment that gives this worker the gate's receipt key. Where only the excerpt was too short, it can be asked again with shorter, plainer arguments.",
  gate_unavailable:
    "approval-gate did not answer, so nothing is approved; try again.",
  receipt_unsigned:
    "Nothing shows that whoever answers for approval-gate is approval-gate, so nothing is approved: the answer is not signed by the deployment's receipt key, that key's file cannot be read as one, or this worker has no such key, which a call approval-gate runs itself always needs.",
  gate_without_receipts:
    "This deployment's approval-gate keeps no approval receipts (approval::receipt::consume is missing), so nothing can be approved this way; it needs an approval-gate with receipts.",
  no_gate:
    "No approval-gate runs on this engine, so no person can approve it; it needs an approval-gate with receipts.",
  not_allowed:
    "No person has allowed this call: it is still waiting, or a rule, a grant or mode full let it through, none of which is a person's approval.",
  not_through_harness:
    "This call came neither through the agent harness nor from approval-gate running a call a person said yes to, so no person has approved it.",
  administers_not_for_agents:
    "It administers (it runs arbitrary code with an account's rights, replaces a whole system's setup, or changes who else may use it), which no approval of one call bounds: it is never reachable through an agent, and refuses every call until a decider's own call can be told apart from one an agent released.",
  caller_unnamed:
    "The engine did not say which worker made this call, though it was asked again for some seconds, so nothing is approved and nothing was done. The person's approval was not used: make the same call again.",
};

/** What a function that asks does in the person's name, by its mark. */
const DOES: Partial<Record<OnBehalf, string>> = {
  acts_physically: "acts in the physical world on a person's behalf",
  deletes_for_good: "deletes something of a person's for good",
  sends: "sends on a person's behalf",
  spends: "spends on a person's behalf",
};

const refusal = ({ id, onBehalf }: ApprovalSpec, reason: Reason) =>
  new NeedsPersonApproval({
    message:
      reason === "administers_not_for_agents"
        ? `${id}: ${WORDS[reason]}`
        : `${id} ${(onBehalf === undefined ? undefined : DOES[onBehalf]) ?? "acts on a person's behalf"} and runs only after the person approves exactly this call in approval-gate (it must be in approval-gate's always_ask). ${WORDS[reason]}`,
    reason,
  });

// The engine's batch form: a marker with `error` for an id it does not know.
const functionInfo = defineFunction({
  description: "Describe functions: their schemas, owner and observers.",
  id: "engine::functions::info",
  input: Schema.Struct({ function_ids: Schema.Array(Schema.String) }),
  output: Schema.Struct({
    functions: Schema.Array(
      Schema.Struct({
        error: Schema.optionalKey(Schema.String),
        function_id: Schema.String,
      })
    ),
  }),
});

/** With `approval::receipt::consume` missing: is there a gate at all? Unknown reads as none. */
const missingReceipts = call(
  functionInfo,
  { function_ids: [GATE_HOOK] },
  { timeout: "2 seconds" }
).pipe(
  Effect.map(({ functions }): Reason =>
    functions.some((f) => f.function_id === GATE_HOOK && f.error === undefined)
      ? "gate_without_receipts"
      : "no_gate"
  ),
  Effect.orElseSucceed((): Reason => "no_gate")
);

/**
 * Whether the line of a call, as it was sent, fitted until all in it was written out, or its worker could
 * not make it fit, by the id of the function that says it. A line that is longer than what is shown has to be shown whole.
 */
const outgrown = new Map<string, (sent: Schema.Json) => boolean>();

/** What approval-gate's card clips: strings past this many characters. */
const SHOWN_CHARS = 256;
/** What approval-gate's card collapses: objects and arrays this deep. */
const SHOWN_DEPTH = 64;
/** The keys approval-gate's card hides, exactly or as a `_<key>` ending, any case. */
const MASKED_KEYS = [
  "password",
  "token",
  "api_key",
  "apikey",
  "secret",
  "auth",
  "authorization",
  "access_key",
  "access_token",
  "refresh_token",
  "private_key",
];
const masked = (key: string) => {
  const lower = key.toLowerCase();
  return MASKED_KEYS.some(
    (name) => lower === name || lower.endsWith(`_${name}`)
  );
};

/**
 * Whether approval-gate's card shows all of `value` (its `redact` rule): no string past its clip,
 * no object or array past its depth, no value under a key it hides. An allow of anything more
 * counts only when the gate says the person was shown the call whole (`shown_whole`).
 */
export const shownInFull = (value: unknown, depth = 0): boolean => {
  if (typeof value === "string") {
    // Counted in code points, as the gate (Rust's `chars`) counts them.
    // oxlint-disable-next-line typescript/no-misused-spread -- code points are what the gate counts.
    return [...value].length <= SHOWN_CHARS;
  }
  if (Array.isArray(value)) {
    return (
      depth < SHOWN_DEPTH && value.every((item) => shownInFull(item, depth + 1))
    );
  }
  if (typeof value === "object" && value !== null) {
    return (
      depth < SHOWN_DEPTH &&
      Object.entries(value).every(
        ([key, item]) =>
          // The engine's own stamp, which the gate leaves out at the top level only.
          (depth === 0 && key === "_caller_worker_id") ||
          (!masked(key) && shownInFull(item, depth + 1))
      )
    );
  }
  return true;
};

/**
 * What a consume adds where the person could have been shown less than all of a call: every call of a
 * function whose line can leave names out, and one that holds more than the gate's card shows.
 */
const askedWhole = (
  spec: ApprovalSpec,
  sent: Schema.Json
): { readonly shown_whole?: true } =>
  shownInFull(sent) &&
  outgrown.get(describeId(spec))?.(sent) !== true &&
  (spec.json === undefined || !canLeaveOut(spec.json.input.ast))
    ? {}
    : { shown_whole: true };

/** Whether an approved answer covers what was asked: a gate that does not know says nothing. */
const coversWhole = (
  asked: { readonly shown_whole?: true },
  answer: typeof consumeReceipt.output.Type
) => asked.shown_whole !== true || answer.shown_whole === true;

/**
 * Why a worker without the gate's key to check with cannot take an answer. With no key file,
 * unsigned answers are taken for a call the harness makes, as before, except that the person was
 * shown the call whole. A call that comes as the gate's own is taken only with the key: what proves
 * the person's yes there is the gate's signature.
 */
const withoutKey = (
  key: "key" | "none" | "unusable",
  asked: { readonly shown_whole?: true },
  way: Way
): Reason | undefined => {
  if (key === "unusable" || (key === "none" && way === GATE_WAY)) {
    return "receipt_unsigned";
  }
  return key === "none" && asked.shown_whole === true
    ? "not_shown_in_full"
    : undefined;
};

const REFUSED: Record<
  "no_allow" | "used" | "arguments_changed" | "unsigned" | "not_shown_whole",
  Reason
> = {
  arguments_changed: "arguments_changed",
  no_allow: "not_allowed",
  not_shown_whole: "not_shown_in_full",
  unsigned: "receipt_unsigned",
  used: "allow_used",
};

/** The harness and the gate do not make a refused call again by themselves, so theirs waits longer. */
const LONGER_FOR_APPROVALS = 2;

/**
 * Why this call is not `worker`'s; undefined when it is. The stamp alone could come from any worker,
 * who the caller is comes from the engine: both have to be the same way's.
 */
const notCalledBy = Effect.fnUntraced(function* notCalledBy(worker: string) {
  const { name, recognition } = yield* settledCaller.pipe(
    Effect.provideService(
      CallerWait,
      Duration.times(yield* CallerWait, LONGER_FOR_APPROVALS)
    )
  );
  // A call with no caller at all, or one the engine still does not say the caller of: no proof of
  // another worker, but none of the harness or the gate either.
  if (name === undefined || recognition === "unanswered") {
    return "caller_unnamed" as const;
  }
  return recognition === "recognised" && name === worker
    ? undefined
    : ("not_through_harness" as const);
});

/**
 * Succeeds only when a person allowed exactly this call, with exactly these arguments, in
 * approval-gate, and spends that approval so it counts once. Call it first in the handler of a
 * function that spends, sends, acts in the world or deletes for good. Anything else fails with
 * `NeedsPersonApproval`, whose `reason` says which case it is. A spec marked `"administers"`
 * always fails (`administers_not_for_agents`), before any receipt is taken.
 *
 * What it returns is the proof, `PersonApproved<typeof spec>`: when the person decided, which
 * contract, and the arguments they approved. A kit that does such a thing takes it as an argument,
 * so only a handler that got the approval can reach the act; `approvalOf` tells a real proof from
 * a forged one or a copy.
 */
export const requirePersonApproval = <S extends ApprovalSpec>(spec: S) =>
  Effect.gen(function* checkApproval() {
    const log = yield* EvlogLogger;
    const invocation = yield* CurrentInvocation;
    const refuse = (reason: Reason) =>
      Effect.gen(function* refused() {
        log.set({ personApproval: { approved: false, reason } });
        return yield* refusal(spec, reason);
      });
    // Refused before anything is read or spent: whatever receipt the gate holds, no approval of
    // one call covers what an administering write would do.
    if (spec.onBehalf === "administers") {
      return yield* refuse("administers_not_for_agents");
    }
    // Two workers run a call a person decided: the harness, for one of iii's chats, and
    // approval-gate, for a client outside them. Each has a stamp of its own (ways.ts).
    const came = wayOf(invocation?.metadata);
    if (came === undefined) {
      return yield* refuse("not_through_harness");
    }
    const notTheirs = yield* notCalledBy(came.way.worker);
    if (invocation === undefined || notTheirs !== undefined) {
      return yield* refuse(notTheirs ?? "caller_unnamed");
    }
    const { session } = came;
    // The receipt is for the function the gate held: this one, not a contract passed by mistake.
    if (invocation.functionId !== spec.id) {
      return yield* Effect.die(
        new Error(
          `requirePersonApproval(${spec.id}) called from ${invocation.functionId}`
        )
      );
    }
    // The arguments as the gate saw them: the payload before this contract decoded it.
    const payload = Schema.decodeUnknownOption(Schema.Json)(invocation.payload);
    if (Option.isNone(payload)) {
      return yield* refuse("arguments_unreadable");
    }
    // More than the line or the card may show: only an allow by someone shown the call whole covers it.
    const whole = askedWhole(spec, payload.value);
    // The handler was given the same payload decoded, so this decode only fails on a contract
    // passed by mistake; it refuses before the receipt is taken.
    const approved = approvedArguments(spec, payload.value);
    if (Option.isNone(approved)) {
      return yield* refuse("arguments_unreadable");
    }
    // Read before the receipt is taken, so a key file that cannot be used spends nothing.
    const key = yield* receiptKey;
    if (key._tag !== "key") {
      log.set({ personApproval: { receiptKey: key._tag } });
    }
    const unprovable = withoutKey(key._tag, whole, came.way);
    if (unprovable !== undefined) {
      return yield* refuse(unprovable);
    }
    const nonce = yield* freshNonce;
    const answer = yield* call(
      consumeReceipt,
      {
        arguments: payload.value,
        function_id: spec.id,
        nonce,
        session_id: session,
        signed_only: key._tag === "key",
        ...whole,
      },
      { timeout: "2 seconds" }
    ).pipe(
      Effect.catch((error) =>
        Effect.gen(function* gateFailed() {
          log.set({ personApproval: { gateError: error.code } });
          const reason: Reason =
            error.code === "function_not_found"
              ? yield* missingReceipts
              : "gate_unavailable";
          return yield* refuse(reason);
        })
      )
    );
    if (!answer.approved) {
      // A gate that says nothing more answered "no allow".
      return yield* refuse(REFUSED[answer.refused ?? "no_allow"]);
    }
    // A gate that does not know the question answers without it: that allow covers an excerpt.
    if (!coversWhole(whole, answer)) {
      return yield* refuse("not_shown_in_full");
    }
    if (key._tag === "key") {
      // Rebuilt from what this call sent, never from the answer: only the consumed time is the
      // gate's, and it is signed too.
      const signed =
        answer.signature !== undefined &&
        answer.consumed_at !== undefined &&
        (yield* verifies(
          key.key,
          {
            arguments: payload.value,
            consumed_at: answer.consumed_at,
            function_id: spec.id,
            namespace: undefined,
            nonce,
            session_id: session,
            ...whole,
          },
          answer.signature
        ));
      if (!signed) {
        return yield* refuse("receipt_unsigned");
      }
      log.set({ personApproval: { receiptKey: "signed" } });
    }
    log.set({
      personApproval: { approved: true, session, through: came.way.worker },
    });
    return issue(spec, {
      arguments: approved.value,
      decidedAt: answer.decided_at,
    });
  });

/**
 * Serves a `describeContract` with `describe`, from the call's decoded arguments. Throws for the line
 * of an `asked` (`person-approval/line`) that made no input of this contract: the person would read a
 * line that nothing holds the function to.
 *
 * Of a call that is refused whatever the person says it answers why beside the line (`refused`), for a
 * gate to tell the agent that made it: where the contract says `refuses`, where the call has a field its function
 * does not take (`takesOnly`), which the person reads in place of the line, where the input `asked` made refuses it,
 * and where `describeContract` was given what does.
 */
export const implementDescription = <I extends object>(
  contract: ReturnType<typeof describeContract<I, unknown, unknown>>,
  describe: (input: I) => string
) => {
  if (isStrange(describe, contract.input.ast)) {
    throw new Error(
      `${contract.id} answers with the line of an asked(…) that did not make its input. Fix: describeContract({ ...<contract>, input: <asked>.described }), of the same asked as the line and the contract's input`
    );
  }
  const read = Schema.decodeUnknownOption(contract.input);
  outgrown.set(contract.id, (sent) =>
    read({ arguments: withoutCaller(sent) }).pipe(
      Option.map(({ arguments: input }) => describe(input)),
      Option.exists(
        (said) =>
          !shownInFull(unseenInText(said)) &&
          (shownInFull(said) || hasNoRoom(said))
      )
    )
  );
  return implement(contract, ({ arguments: input }) =>
    Effect.sync(() => {
      const refused = refusalSaid(contract, input);
      // Whatever a worker puts into its line, nothing in it stays unseen.
      const summary = unseenInText(strayLine(input) ?? describe(input));
      return refused === undefined ? { summary } : { refused, summary };
    })
  );
};
