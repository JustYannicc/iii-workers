// Which chat a call comes from. The engine knows the caller's connection as the agent harness, and
// the harness stamps the chat's session on every call it makes for one. Nothing in the call's input
// is asked. Then the chat's own record has to agree: iii's own harness runs it, and its agent made
// this very call and has no answer to it yet. The harness writes a call there before it makes it.
import { isDeepStrictEqual } from "node:util";

import { Effect, Option, Schema } from "effect";
import { call, callerName, CurrentInvocation } from "iii-effect";

import { FileOf, NotPut, put } from "./contracts.ts";
import type { From } from "./contracts.ts";
import { chatFailed, givenTo, isOf, stepOf, unknownForm } from "./record.ts";
import type { Call } from "./record.ts";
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

/** A chat whose agent makes the call being served. */
export interface Chat {
  /** When its record began, in milliseconds. A fork has older steps in it, the first chat's. */
  readonly since: number;
  readonly session: string;
}

/**
 * What a call in the record asks for. Other fields may stand beside `from` there: a model can write
 * the function's name and the payload into one object, and the harness takes them apart.
 */
const readInput = Schema.decodeUnknownOption(Schema.Struct({ from: FileOf }));

/** Whether a call in the chat's record is this function, for this file. */
const isFor = (made: Call, from: From): boolean =>
  isOf(made, put.id) &&
  givenTo(made).some((given) =>
    readInput(given).pipe(
      Option.exists((input) => isDeepStrictEqual(input.from, from))
    )
  );

/** Whether the chat's agent made this call and has no answer to it yet. */
const stateOf = (
  { messages }: typeof tailOfMessages.output.Type,
  from: From
): "none" | "open" | "unknown" => {
  const made = new Set<string>();
  const open = new Set<string>();
  for (const entry of messages) {
    const step = stepOf(entry);
    if (step.is === "unknown") {
      return "unknown";
    }
    if (step.is === "calls") {
      for (const each of step.calls) {
        made.add(each.id);
        if (isFor(each, from)) {
          open.add(each.id);
        }
      }
    }
    if (step.is === "answer") {
      // An answer to a call the record does not show may be this call's, under another id.
      if (open.size > 0 && !made.has(step.to)) {
        return "unknown";
      }
      open.delete(step.to);
    }
  }
  return open.size > 0 ? "open" : "none";
};

/** The chat whose agent asks for the file `from` with the call being served. */
export const callingChat = (from: From) =>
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
    const state = stateOf(tail, from);
    if (state === "unknown") {
      return yield* unknownForm();
    }
    if (state === "none") {
      return yield* noChat(
        `Only the chat's own agent can hand on its files, and the chat's record holds no such call of it. An agent that made the call: send "from" as an object and call again, with exactly { "from": ${JSON.stringify(from)} }.`
      );
    }
    return { session, since: found.meta.created_at } satisfies Chat;
  });
