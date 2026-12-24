// The check itself: a person's allow of exactly this call, spent once. See index.ts.
import { Effect, Option, Predicate, Schema } from "effect";
import { call, CurrentInvocation, EvlogLogger, implement } from "iii-effect";
import { defineFunction } from "iii-effect/contract";
import type { OnBehalf } from "iii-effect/contract";
import { strayOf } from "iii-effect/taking";

import { describedBy, NeedsPersonApproval } from "./contract.ts";
import type { describeContract, Reason } from "./contract.ts";
import { clipped, REFUSED as WILL_BE_REFUSED } from "./line-asked.ts";
import { canLeaveOut, isStrange } from "./line-made.ts";
import { approvedArguments, issue } from "./proofs/person-approved.ts";
import type { ApprovalSpec } from "./proofs/person-approved.ts";
import { freshNonce, receiptKey, verifies } from "./receipt-key.ts";
import { consumeReceipt } from "./receipt.ts";

/** The worker name the engine gives the agent harness's connection. */
const HARNESS = "harness";

/** The call metadata the agent harness stamps on every call it makes for a session. */
const SESSION_STAMP = "__harness_session";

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
    "This call holds more than approval-gate's excerpt shows (strings up to 256 characters, 64 levels deep, values under credential names hidden), or its function's line can leave names out, and no allow says the person was shown all of it. It has to be allowed where the whole call is shown, such as Inbox's decision page, with nothing hidden, in a deployment that gives this worker the gate's receipt key. Where only the excerpt was too short, it can be asked again with shorter, plainer arguments.",
  gate_unavailable:
    "approval-gate did not answer, so nothing is approved; try again.",
  receipt_unsigned:
    "The gate's answer is not signed by the deployment's receipt key (or that key's file cannot be read as one), so whoever answered may not be approval-gate and nothing is approved.",
  gate_without_receipts:
    "This deployment's approval-gate keeps no approval receipts (approval::receipt::consume is missing), so nothing can be approved this way; it needs an approval-gate with receipts.",
  no_gate:
    "No approval-gate runs on this engine, so no person can approve it; it needs an approval-gate with receipts.",
  not_allowed:
    "No person has allowed this call: it is still waiting, or a rule, a grant or mode full let it through, none of which is a person's approval.",
  not_through_harness:
    "This call did not come through the agent harness, so no person has approved it.",
  administers_not_for_agents:
    "It administers (it runs arbitrary code with an account's rights, replaces a whole system's setup, or changes who else may use it), which no approval of one call bounds: it is never reachable through an agent, and refuses every call until a decider's own call can be told apart from one an agent released.",
  caller_unnamed:
    "This call arrived without the name of the worker that made it, so it cannot be told apart from another worker's call and nothing is approved; calling again usually carries the name.",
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

const sessionOf = (metadata: unknown): string | undefined =>
  Predicate.hasProperty(metadata, SESSION_STAMP) &&
  typeof metadata[SESSION_STAMP] === "string" &&
  metadata[SESSION_STAMP] !== ""
    ? metadata[SESSION_STAMP]
    : undefined;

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
 * unsigned answers are taken as before, except that the person was shown the call whole: then
 * anyone who answers could say so.
 */
const withoutKey = (
  key: "key" | "none" | "unusable",
  asked: { readonly shown_whole?: true }
): Reason | undefined => {
  if (key === "unusable") {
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
    const session = sessionOf(invocation?.metadata);
    // Only the harness holds a call for a person: the session stamp alone could come from any
    // worker, the caller's name comes from the engine.
    if (session === undefined) {
      return yield* refuse("not_through_harness");
    }
    // The engine can deliver a connection's first call without its name; that is not proof of
    // another worker, but it is no proof of the harness either.
    if (invocation?.caller?.worker === undefined) {
      return yield* refuse("caller_unnamed");
    }
    if (invocation.caller.worker !== HARNESS) {
      return yield* refuse("not_through_harness");
    }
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
    const unprovable = withoutKey(key._tag, whole);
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
    log.set({ personApproval: { approved: true, session } });
    return issue(spec, {
      arguments: approved.value,
      decidedAt: answer.decided_at,
    });
  });

const Asked = Schema.Struct({ arguments: Schema.Unknown });

/** Why the function will refuse the call its person is asked about, for a field it does not take. */
const refusedCall = (contract: Parameters<typeof describedBy>[0]) =>
  Effect.gen(function* refused() {
    const spec = describedBy(contract);
    const invocation = yield* CurrentInvocation;
    // As it was sent: a describe function's own schema leaves such a field out, like any read.
    const asked = Schema.decodeUnknownOption(Asked)(invocation?.payload);
    return spec === undefined || Option.isNone(asked)
      ? undefined
      : strayOf(spec)(asked.value.arguments);
  });

/**
 * Serves a `describeContract` with `describe`, from the call's decoded arguments. A call with a field
 * the function does not take will be refused whatever the person answers, so its line says that
 * instead, as the line of an `asked` does by itself. Throws for the line
 * of an `asked` (`person-approval/line`) that made no input of this contract: the person would read a
 * line that nothing holds the function to.
 */
export const implementDescription = <I>(
  contract: ReturnType<typeof describeContract<I, unknown, unknown>>,
  describe: (input: I) => string
) => {
  if (isStrange(describe, contract.input.ast)) {
    throw new Error(
      `${contract.id} answers with the line of an asked(…) that did not make its input. Fix: describeContract({ ...<contract>, input: <asked>.described }), of the same asked as the line and the contract's input`
    );
  }
  return implement(contract, ({ arguments: input }) =>
    refusedCall(contract).pipe(
      Effect.map((why) => ({
        summary:
          why === undefined
            ? describe(input)
            : clipped(`${WILL_BE_REFUSED}${why}`),
      }))
    )
  );
};
