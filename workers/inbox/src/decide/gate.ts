// approval-gate's functions this page calls, and a decision signed with this worker's own key. The
// gate knows the key from its start, so holding the name `inbox` is not enough to decide.
import type { KeyObject } from "node:crypto";

import { Data, Effect, Option, Predicate, Schema } from "effect";
import { call, CallFailed, defineFunction } from "iii-effect";
import { argumentsDigest, canonicalJson } from "person-approval/canonical";

import { InboxError } from "../contracts.ts";
import { NotReadable } from "./not-readable.ts";
import { heldId } from "./place.ts";
import { sshSignature } from "./signature.ts";

const optionalString = Schema.optionalKey(Schema.String);

const Held = Schema.Struct({
  /** What is asked of the person; missing for the call itself. */
  about: optionalString,
  /** What a folder request asks for. */
  access_request: Schema.optionalKey(
    Schema.Struct({
      attempted_path: optionalString,
      requested_root: Schema.String,
    })
  ),
  account: optionalString,
  approved: Schema.optionalKey(Schema.Boolean),
  /** The whole arguments, values under credentials' names hidden by the gate. */
  arguments: Schema.optionalKey(Schema.Json),
  asked_by: optionalString,
  /** For a call from outside: the key it came with, as whoever handed it in says. */
  asked_by_id: optionalString,
  expires_at: Schema.optionalKey(Schema.Int),
  function_call_id: Schema.String,
  function_id: Schema.String,
  /** The worker that handed the call to the gate, as the engine names it: no proof, see the README. */
  held_by: optionalString,
  held_by_gate: Schema.optionalKey(Schema.Boolean),
  implicit_namespace: optionalString,
  kind: Schema.Literals(["function", "filesystem_access"]),
  /** When whoever asked from outside last asked about it. */
  last_heard_at: Schema.optionalKey(Schema.Int),
  namespace: optionalString,
  /** Asked from outside iii's chats. Missing for a call from a chat. */
  outside_chat: Schema.optionalKey(Schema.Boolean),
  pending_at: Schema.Int,
  session_id: Schema.String,
  summary: optionalString,
});
export type HeldCall = typeof Held.Type;

/** The gate's ids for calls from outside, which no chat has. */
const OUTSIDE_SESSION = /^out_[\da-f]{32}$/u;

/** Whether a call came from outside iii's chats. Either sign is enough. */
export const isOutside = ({
  outside_chat: outside,
  session_id: session,
}: Pick<HeldCall, "outside_chat" | "session_id">) =>
  outside === true || OUTSIDE_SESSION.test(session);

export const listPending = defineFunction({
  description: "Lists the calls approval-gate holds.",
  id: "approval::list-pending",
  input: Schema.Struct({
    cursor: optionalString,
    limit: Schema.optionalKey(Schema.Int),
  }),
  output: Schema.Struct({
    next_cursor: optionalString,
    /** Read one by one: a row this page does not know must not hide the others. */
    pending: Schema.Array(Schema.Unknown),
  }),
});

const ReadSchema = Schema.Struct({
  full_arguments: Schema.Literal(true),
  function_call_id: Schema.String,
  session_id: Schema.String,
});
const READ = "approval::get-pending";

export const readHeld = defineFunction({
  description: "Reads one held call with its whole arguments.",
  id: READ,
  input: Schema.Struct({
    ...ReadSchema.fields,
    nonce: Schema.String,
    signature: Schema.String,
  }),
  output: Schema.NullOr(
    Schema.Struct({
      /** Whether this page's Allow may also cover the function for the rest of the chat. */
      may_approve_always: Schema.optionalKey(Schema.Boolean),
      pending: Held,
    })
  ),
});

const DecisionSchema = Schema.Struct({
  /** With an allow: later calls of the same function in the same session go through too. */
  approve_always: Schema.optionalKey(Schema.Literal(true)),
  decision: Schema.Literals(["allow", "deny"]),
  expected: Schema.Struct({
    arguments_digest: optionalString,
    kind: Schema.Literals(["function", "filesystem_access"]),
    pending_at: Schema.Int,
  }),
  function_call_id: Schema.String,
  namespace: optionalString,
  session_id: Schema.String,
});
export type Decision = typeof DecisionSchema.Type;

const RESOLVE = "approval::resolve";

const TakeBackSchema = Schema.Struct({
  function_id: Schema.String,
  namespace: optionalString,
  session_id: Schema.String,
});
const TAKE_BACK = "approval::revoke-approve-always";

export const challenge = defineFunction({
  description: "Asks for the message to sign for one decision.",
  id: "approval::challenge",
  input: Schema.Struct({
    function_id: Schema.Literals([RESOLVE, READ, TAKE_BACK]),
    request: Schema.Union([DecisionSchema, ReadSchema, TakeBackSchema]),
  }),
  output: Schema.Struct({ message: Schema.String, nonce: Schema.String }),
});

export const resolve = defineFunction({
  description: "Applies a person's decision to one held call.",
  id: RESOLVE,
  input: Schema.Struct({
    ...DecisionSchema.fields,
    nonce: Schema.String,
    signature: Schema.String,
  }),
  output: Schema.Struct({
    /** Whether the gate lets later calls through, as the answer asked. */
    approved_always: Schema.optionalKey(Schema.Boolean),
    floor_refusal: optionalString,
    /** An open list: a value this page does not know means it is not known what happened. */
    outcome: optionalString,
    resolved: Schema.Boolean,
  }),
});

export const takeBack = defineFunction({
  description:
    "Ends an approval of one function for the rest of a session, so its next call asks again.",
  id: TAKE_BACK,
  input: Schema.Struct({
    ...TakeBackSchema.fields,
    nonce: Schema.String,
    signature: Schema.String,
  }),
  output: Schema.Struct({ revoked: Schema.Boolean }),
});

const MOST_LISTED = 200;

const readRow = Schema.decodeUnknownOption(Held);
const readIds = Schema.decodeUnknownOption(
  Schema.Struct({ function_call_id: Schema.String, session_id: Schema.String })
);

interface Listed {
  readonly calls: readonly HeldCall[];
  /** The links of rows this page can't read, as far as they have the two ids; empty ones among them. */
  readonly unreadable: readonly string[];
}

/** Every row of the gate's list, as it comes. */
export const pendingRows = Effect.gen(function* listRows() {
  const rows: unknown[] = [];
  let cursor: string | undefined;
  do {
    const page: typeof listPending.output.Type = yield* call(
      listPending,
      cursor === undefined
        ? { limit: MOST_LISTED }
        : { cursor, limit: MOST_LISTED },
      { timeout: "20 seconds" }
    );
    rows.push(...page.pending);
    cursor = page.next_cursor;
  } while (cursor !== undefined);
  return rows;
});

/** Every call the gate lists, one it released without learning how it ended among them. */
export const heldCalls = Effect.gen(function* listHeld() {
  const calls: HeldCall[] = [];
  const unreadable: string[] = [];
  for (const row of yield* pendingRows) {
    const held = readRow(row);
    if (Option.isSome(held)) {
      calls.push(held.value);
      continue;
    }
    unreadable.push(
      Option.match(readIds(row), {
        onNone: () => "",
        onSome: ({ function_call_id, session_id }) =>
          heldId(session_id, function_call_id),
      })
    );
  }
  return { calls, unreadable } satisfies Listed;
});

/** What the person can answer: `always` allows this call and the function's later ones in its chat. */
export type Answer = "allow" | "always" | "deny";

/** The decision on exactly the call `held` describes: the digest is of the arguments as read here. */
export const decisionOn = (held: HeldCall, answer: Answer): Decision => {
  const { kind, pending_at } = held;
  const base = {
    decision: answer === "deny" ? ("deny" as const) : ("allow" as const),
    expected:
      held.arguments === undefined
        ? { kind, pending_at }
        : {
            arguments_digest: argumentsDigest(held.arguments),
            kind,
            pending_at,
          },
    function_call_id: held.function_call_id,
    session_id: held.session_id,
    ...(answer === "always" && { approve_always: true as const }),
  };
  return held.namespace === undefined
    ? base
    : { ...base, namespace: held.namespace };
};

/**
 * Whether what waits now is exactly what a page showed: the same request with the same values, and
 * not allowed meanwhile. A call can come back under its link with another request, such as access to
 * a folder, and a Deny sent while an allowed call runs could end that one. This holds back a page from
 * before the Allow. One opened after it offers its Deny for the allowed call, and says so.
 */
export const isSameRequest = (shown: HeldCall, now: HeldCall) => {
  const asked = (held: HeldCall) => {
    const { expected, namespace } = decisionOn(held, "deny");
    const folder = held.access_request?.requested_root;
    return JSON.stringify([
      expected.pending_at,
      expected.kind,
      expected.arguments_digest ?? null,
      held.function_id,
      namespace ?? null,
      folder ?? null,
      held.approved === true,
    ]);
  };
  return asked(shown) === asked(now);
};

const Message = Schema.fromJsonString(
  Schema.Struct({
    decision: Schema.String,
    held: Schema.NullOr(
      Schema.Struct({ arguments_digest: Schema.NullOr(Schema.String) })
    ),
    nonce: Schema.String,
    request: Schema.Json,
  })
);

type Asked =
  | { readonly function_id: typeof RESOLVE; readonly request: Decision }
  | {
      readonly function_id: typeof READ;
      readonly request: typeof ReadSchema.Type;
    }
  | {
      readonly function_id: typeof TAKE_BACK;
      readonly request: typeof TakeBackSchema.Type;
    };

/** The request as the gate must repeat it in the text to sign. */
const wantedOf = (asked: Asked) => {
  if (asked.function_id === RESOLVE) {
    return Schema.encodeSync(DecisionSchema)(asked.request);
  }
  return asked.function_id === READ
    ? Schema.encodeSync(ReadSchema)(asked.request)
    : Schema.encodeSync(TakeBackSchema)(asked.request);
};

/** Whether the text to sign is this request, on this call, and nothing else. */
const isFor = (
  { decision, held, nonce: named, request }: typeof Message.Type,
  nonce: string,
  asked: Asked
) =>
  decision === asked.function_id &&
  named === nonce &&
  canonicalJson(request) === canonicalJson(wantedOf(asked)) &&
  (asked.function_id !== RESOLVE ||
    asked.request.decision === "deny" ||
    held?.arguments_digest === asked.request.expected.arguments_digest);

/**
 * This worker's signature for one request, over the gate's single-use challenge. For a decision the
 * gate also says when it holds no such call any more: someone answered it before.
 */
const signedFor = (key: KeyObject, asked: Asked) =>
  Effect.gen(function* signRequest() {
    const { message, nonce } = yield* call(challenge, asked);
    const read = Schema.decodeUnknownOption(Message)(message);
    if (Option.isNone(read)) {
      return "refused" as const;
    }
    if (asked.function_id === RESOLVE && read.value.held === null) {
      return "already_settled" as const;
    }
    return isFor(read.value, nonce, asked)
      ? { nonce, signature: sshSignature(key, message) }
      : ("refused" as const);
  });

/** A held call read whole, and whether an Allow may cover the function's later calls in its chat. */
export interface Found {
  readonly held: HeldCall;
  readonly mayAlways: boolean;
}

/** The held call a link names, whole. None when nothing waits under that name any more. */
export const heldNamed = (key: KeyObject, id: string) =>
  Effect.gen(function* findHeld() {
    const { calls, unreadable } = yield* heldCalls;
    if (unreadable.includes(id)) {
      return yield* new NotReadable();
    }
    const found = calls.find(
      (held) => heldId(held.session_id, held.function_call_id) === id
    );
    if (found === undefined) {
      // A row without its ids may be this one, so nobody can say that it is gone.
      if (unreadable.includes("")) {
        return yield* new NotReadable();
      }
      return Option.none<Found>();
    }
    const request = {
      full_arguments: true,
      function_call_id: found.function_call_id,
      session_id: found.session_id,
    } as const;
    const signed = yield* signedFor(key, { function_id: READ, request });
    if (Predicate.isString(signed)) {
      return yield* new InboxError({ reason: "unavailable" });
    }
    const whole = yield* call(readHeld, { ...request, ...signed });
    return Option.fromNullishOr(whole).pipe(
      Option.map(
        ({ may_approve_always: mayAlways = false, pending }): Found => ({
          held: pending,
          mayAlways,
        })
      )
    );
  });

/**
 * What became of a decision. `refused`: this answer ran nothing. `waiting`: released, and it waits for another
 * answer. `unknown`: the call may have run, may still run, or never started, and nothing here
 * repeats it.
 */
export type Outcome =
  | "already_settled"
  | "refused"
  | "settled"
  | "unknown"
  | "waiting";

/** An outcome, and whether later calls of the function in that chat go through from now on. */
export interface Told {
  readonly always: boolean;
  readonly outcome: Outcome;
}
const only = (outcome: Outcome): Told => ({ always: false, outcome });

/** Longer than the gate waits for the harness, so its own answer comes first. */
const RESOLVE_TIMEOUT = "45 seconds";
/**
 * Whether the gate refused before it released anything. Its own code comes first in the message;
 * what follows can quote a call.
 */
const isRefusal = (message: string) => {
  const code = /approval\/(?<code>\w+)/u.exec(message)?.groups?.code;
  return code === "invalid_payload" || code === "not_a_decider";
};
const isKnown = Schema.is(
  Schema.Literals(["already_settled", "refused", "settled", "waiting"])
);

/** Sends the decision once. Nothing here is retried. */
export const decide = (key: KeyObject, decision: Decision) =>
  Effect.gen(function* sendDecision() {
    const signed = yield* signedFor(key, {
      function_id: RESOLVE,
      request: decision,
    }).pipe(Effect.orElseSucceed(() => "refused" as const));
    if (Predicate.isString(signed)) {
      return only(signed);
    }
    return yield* call(
      resolve,
      { ...decision, ...signed },
      { timeout: RESOLVE_TIMEOUT }
    ).pipe(
      Effect.map(({ approved_always: always = false, outcome }): Told => ({
        always,
        outcome: isKnown(outcome) ? outcome : "unknown",
      })),
      Effect.catch((error) =>
        Effect.succeed(
          only(
            error instanceof CallFailed && isRefusal(error.message)
              ? "refused"
              : "unknown"
          )
        )
      )
    );
  });

/** The gate did not take a "Take back". */
class NotTakenBack extends Data.TaggedError("NotTakenBack") {}

/** Ends one approval for the rest of a chat, or fails when the gate did not say that it no longer counts. */
export const sendTakeBack = (
  key: KeyObject,
  request: typeof TakeBackSchema.Type
) =>
  Effect.gen(function* sendSigned() {
    const signed = yield* signedFor(key, { function_id: TAKE_BACK, request });
    if (Predicate.isString(signed)) {
      return yield* new NotTakenBack();
    }
    // Not there any more is as good: either way the next call asks.
    return yield* call(takeBack, { ...request, ...signed });
  });

/** The same for a button: whether it is known to have ended. */
export const endAlways = (
  key: KeyObject,
  request: typeof TakeBackSchema.Type
) => Effect.isSuccess(sendTakeBack(key, request));
