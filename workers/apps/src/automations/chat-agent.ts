// The agent that a `chat` step talks to: a profile of the deployment's own that may call nothing. The
// profile's list stands for as long as the chat does; what a send allows holds for that turn alone, and
// the console allows everything with each message. So without such a profile no chat is started.
import { Effect, identity, Option, Schedule, Schema } from "effect";
import { call } from "iii-effect";
import { defineFunction } from "iii-effect/contract";

import { settings } from "../settings.ts";
import { NOT_READ } from "./next.ts";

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

const read = (id: string) => call(getAgent, { id }, { timeout: "10 seconds" });

type Trying = (once: ReturnType<typeof read>) => ReturnType<typeof read>;

/** The profile `id`, and whether it holds a chat to calling nothing; `trying` says how often it is read. */
export const agentCalled = Effect.fn("agentCalled")(function* readAgent(
  id: string,
  trying: Trying = identity
) {
  const found = Option.getOrUndefined(
    yield* trying(read(id)).pipe(Effect.option)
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

const SWITCHED_OFF =
  "Automations may start no chats here: the person switches that on in the settings of Apps.";

/** Before the settings are read they are the defaults, and those start none: a mail would lose its chat over that. */
const settingsRead = settings.loaded.pipe(
  Effect.repeat({
    schedule: Schedule.spaced("500 millis"),
    times: 20,
    until: (isLoaded) => isLoaded,
  })
);

/** The same for the profile the settings name, which new chats run as, while they may start any. */
export const chatAgent = (trying?: Trying) =>
  Effect.gen(function* readChosen() {
    const isRead = yield* settingsRead;
    const { chatAgent: id, startsChats } = yield* settings.get;
    return isRead && startsChats
      ? yield* agentCalled(id, trying)
      : ({
          id,
          name: id,
          problem: isRead ? SWITCHED_OFF : `${NOT_READ} Try again in a minute.`,
        } satisfies ChatAgent);
  });
