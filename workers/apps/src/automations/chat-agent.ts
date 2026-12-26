// The agent that a `chat` step talks to: a profile of the deployment's own, whose list of functions
// stands for as long as the chat does. What a send allows holds for that turn alone, and the console
// allows everything with each message, so without such a profile no chat is started.
import { Effect, Option, Schema } from "effect";
import { call } from "iii-effect";
import { defineFunction } from "iii-effect/contract";

import { settings } from "../settings.ts";
import type { Facts } from "./check.ts";
import { readFacts } from "./facts.ts";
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

/** A function's id whole: a pattern would let in what nobody looked at. */
const isWhole = (id: string) =>
  /^[a-zA-Z0-9_-]+(?:::[a-zA-Z0-9_-]+)+$/u.test(id);

/** Why a chat may not call it, or none. One the engine does not know could be anything once it is back. */
const refusalOf = (id: string, facts: Facts): string | undefined => {
  const known = facts.get(id);
  if (known === undefined) {
    return `${id} is not on this engine now, so nobody can tell what it does.`;
  }
  if (known.onlyReads !== true || known.private) {
    return `${id} does more than read, or does not say that it only reads.`;
  }
  return known.takesNoAddress === true
    ? undefined
    : `${id} may take an address, or does not say all that it takes.`;
};

export interface ChatAgent {
  readonly id: string;
  /** The functions a chat with it may call, by their whole ids. */
  readonly mayCall: readonly string[];
  readonly name: string;
  /** Why no chat may be started with it, or none. */
  readonly problems: readonly string[];
}

/** The profile, judged by what the engine says of its functions now. */
export const chatAgent = Effect.gen(function* readAgent() {
  const { chatAgent: id } = yield* settings.get;
  // Only read, and its worker may just be starting again: a mail would lose its chat over that.
  const found = Option.getOrUndefined(
    yield* call(getAgent, { id }, { timeout: "10 seconds" }).pipe(
      triedAgain(() => true),
      Effect.option
    )
  );
  const agent = { id, mayCall: [], name: found?.name ?? id };
  if (found === undefined) {
    return {
      ...agent,
      problems: [
        `The agent profile ${id}, which the chats of automations run as, cannot be read on this engine: the person adds it, or picks another one in the settings of Apps.`,
      ],
    } satisfies ChatAgent;
  }
  const mayCall = found.functions_policy?.allow ?? undefined;
  if (mayCall === undefined || !mayCall.every(isWhole)) {
    return {
      ...agent,
      problems: [
        `The agent profile ${id} does not list each function it may call by its whole id in functions_policy.allow, so nothing would hold its chats to reading.`,
      ],
    } satisfies ChatAgent;
  }
  const facts = yield* readFacts(mayCall);
  const problems = mayCall.flatMap((one) => {
    const why = refusalOf(one, facts);
    return why === undefined ? [] : [`Agent profile ${id}: ${why}`];
  });
  return { ...agent, mayCall, problems } satisfies ChatAgent;
});
