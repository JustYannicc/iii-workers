// The agent that a `chat` step talks to: a profile of the deployment's own that may call nothing. The
// profile's list stands for as long as the chat does; what a send allows holds for that turn alone, and
// the console allows everything with each message. So without such a profile no chat is started.
import { Effect, Option, Schema } from "effect";
import { call } from "iii-effect";
import { defineFunction } from "iii-effect/contract";

import { settings } from "../settings.ts";
import { triedAgain } from "./tried.ts";

export const getAgent = defineFunction({
  description: "One agent profile.",
  id: "directory::agents::get",
  input: Schema.Struct({ id: Schema.String }),
  output: Schema.Struct({
    functions_policy: Schema.optionalKey(
      Schema.NullOr(
        Schema.Struct({
          allow: Schema.optionalKey(Schema.NullOr(Schema.Array(Schema.String))),
        })
      )
    ),
    name: Schema.optionalKey(Schema.NullOr(Schema.String)),
  }),
});

export interface ChatAgent {
  readonly id: string;
  readonly name: string;
  /** Why no chat may be started with it, or none. */
  readonly problem?: string;
}

/** The profile, and whether it holds a chat to calling nothing. */
export const chatAgent = Effect.gen(function* readAgent() {
  const { chatAgent: id } = yield* settings.get;
  // Only read, and its worker may just be starting again: a mail would lose its chat over that.
  const found = Option.getOrUndefined(
    yield* call(getAgent, { id }, { timeout: "10 seconds" }).pipe(
      triedAgain(() => true),
      Effect.option
    )
  );
  const agent: ChatAgent = { id, name: found?.name ?? id };
  if (found === undefined) {
    return {
      ...agent,
      problem: `The agent profile ${id}, which the chats of automations run as, cannot be read on this engine: the person adds it, or picks another one in the settings of Apps.`,
    };
  }
  // None listed is no list: then everything is allowed.
  return found.functions_policy?.allow?.length === 0
    ? agent
    : {
        ...agent,
        problem: `The agent profile ${id} may call functions: with a stranger's text in the chat it may call none, so its front matter has functions_policy with an empty allow.`,
      };
});
