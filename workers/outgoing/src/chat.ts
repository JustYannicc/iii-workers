// Which chat a call comes from. The engine knows the caller's connection as the agent harness, and
// the harness stamps the chat's session on every call it makes for one. Nothing in the call's input
// is asked. Then the chat's own record has to agree: iii's own harness runs it, and its agent made
// this very call and has no answer to it yet. The harness writes a call there before it makes it.
import { Effect, Option, Predicate, Schema } from "effect";
import { call, callerName, CurrentInvocation } from "iii-effect";
import type { CallFailed } from "iii-effect/contract";

import { NotPut, put } from "./contracts.ts";
import { getSession, tailOfMessages } from "./stock.ts";

const readStamp = Schema.decodeUnknownOption(
  Schema.Struct({ __harness_session: Schema.NonEmptyString })
);

const noChat = (explanation: string) =>
  new NotPut({ explanation, reason: "no_chat" });

/** What session-manager calls the harness that is iii's own. */
const OWN_HARNESS = "iii";

/** How many steps of the conversation are looked at: the call is in the last one with calls. */
const STEPS = 5;

const unknownForm = () =>
  new NotPut({
    explanation:
      "iii's session-manager keeps the chat in a form this version of outgoing does not know, so nothing was handed on. outgoing needs an update.",
    reason: "unavailable",
  });

/** A failed read of the chat. Its own words stay out: they can name a path. */
export const chatFailed = (failed: CallFailed) => {
  if (failed.code === "invalid_output") {
    return unknownForm();
  }
  return new NotPut({
    explanation:
      failed.code === "function_not_found"
        ? "iii's session-manager is not running on this engine."
        : "iii's session-manager did not answer. Try again later.",
    reason: "unavailable",
  });
};

const isCall = Schema.is(
  Schema.Struct({ type: Schema.Literal("function_call") })
);
const FunctionCall = Schema.Struct({
  arguments: Schema.Record(Schema.String, Schema.Json),
  function_id: Schema.String,
  id: Schema.NonEmptyString,
});
const readCall = Schema.decodeUnknownOption(FunctionCall);
const readFields = Schema.decodeUnknownOption(
  Schema.Record(Schema.String, Schema.Json)
);
const readJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Json));

/** This function's id, and how a model that is given it as a tool of its own writes it. */
const NAMES: ReadonlySet<string> = new Set([
  put.id,
  put.id.replaceAll("::", "__"),
]);

/**
 * A field of a value, and what it holds when a model wrote it as text. The record has what the
 * model wrote, and the harness reads such text as the value it stands for before it makes the call.
 */
const field = (value: Schema.Json | undefined, name: string) => {
  const held = Option.getOrUndefined(readFields(value))?.[name];
  return Option.getOrElse(readJson(held), () => held);
};

/**
 * Whether a call in the chat's record is this function with this attachment. The harness gives a
 * model one tool that names the function beside its payload, or each function as a tool. A model
 * may also write the payload's fields beside the name.
 */
const isFor = (made: typeof FunctionCall.Type, attachment: string): boolean => {
  const { function: wrapped } = made.arguments;
  const named = Predicate.isString(wrapped) ? wrapped : made.function_id;
  return (
    NAMES.has(named) &&
    [made.arguments, field(made.arguments, "payload")].some(
      (given) => field(field(given, "from"), "attachment") === attachment
    )
  );
};

/** Who speaks in a record. Anything else could be an answer this version does not know as one. */
const KNOWN_ROLES: ReadonlySet<string> = new Set([
  "assistant",
  "custom",
  "function_result",
  "user",
]);

/**
 * Whether the chat's agent made this call and has no answer to it yet. `unknown` as soon as the
 * record leaves a doubt: an answer that cannot be read would leave an answered call open.
 */
const stateOf = (
  { messages }: typeof tailOfMessages.output.Type,
  attachment: string
): "none" | "open" | "unknown" => {
  const made = new Set<string>();
  const open = new Set<string>();
  for (const { message } of messages) {
    if (message === undefined || !KNOWN_ROLES.has(message.role)) {
      return "unknown";
    }
    if (message.role === "assistant") {
      for (const block of (message.content ?? []).filter(isCall)) {
        const read = readCall(block);
        if (Option.isNone(read)) {
          return "unknown";
        }
        made.add(read.value.id);
        if (isFor(read.value, attachment)) {
          open.add(read.value.id);
        }
      }
    }
    if (message.role === "function_result") {
      const answers = message.function_call_id;
      // An answer to a call the record does not show may be this call's, under another id.
      if (
        answers === undefined ||
        answers === "" ||
        (open.size > 0 && !made.has(answers))
      ) {
        return "unknown";
      }
      open.delete(answers);
    }
  }
  return open.size > 0 ? "open" : "none";
};

/** The session of the chat whose agent asks for `attachment` with the call being served. */
export const callingChat = (attachment: string) =>
  Effect.gen(function* chatOfCaller() {
    const caller = yield* callerName;
    const invocation = yield* CurrentInvocation;
    const stamp = readStamp(invocation?.metadata);
    if (caller !== "harness" || Option.isNone(stamp)) {
      return yield* noChat(
        "Only an agent in one of iii's own chats can hand on a file, and this call came from no such chat."
      );
    }
    const session = stamp.value.__harness_session;
    const found = yield* call(getSession, { session_id: session }).pipe(
      Effect.mapError(chatFailed)
    );
    // A chat that does not say which harness runs it is refused too.
    if (found?.meta.harness !== OWN_HARNESS) {
      return yield* noChat(
        "Files can be handed on in iii's own chats only, and this one is not known to be one."
      );
    }
    const tail = yield* call(tailOfMessages, {
      include_custom: false,
      include_image_data: false,
      limit: STEPS,
      session_id: session,
    }).pipe(Effect.mapError(chatFailed));
    const state = stateOf(tail, attachment);
    if (state === "unknown") {
      return yield* unknownForm();
    }
    if (state === "none") {
      return yield* noChat(
        `Only the chat's own agent can hand on its files, and the chat's record holds no such call of it. An agent that made the call: send "from" as an object and call again, with exactly { "from": { "attachment": "${attachment}" } }.`
      );
    }
    return session;
  });
