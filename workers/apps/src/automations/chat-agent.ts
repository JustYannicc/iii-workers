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

const readsOnly = (id: string, facts: Facts): string | undefined => {
  const known = facts.get(id);
  if (known === undefined) {
    return undefined;
  }
  if (known.onlyReads !== true || known.private) {
    return `${id} does more than read, or does not say that it only reads.`;
  }
  return known.opens === false
    ? undefined
    : `${id} may open an address it is given.`;
};

export interface ChatAgent {
  readonly id: string;
  readonly name: string;
  /** Why no chat may be started with it, or none. */
  readonly problems: readonly string[];
}

type Profile = typeof getAgent.output.Type;

/** Why nothing would hold a chat with this profile to reading, or that it lacks one of `named`. */
const problemsOf = (id: string, profile: Profile, named: readonly string[]) =>
  Effect.gen(function* judgeAgent() {
    const allowed = profile.functions_policy?.allow ?? undefined;
    if (allowed === undefined || !allowed.every(isWhole)) {
      return [
        `The agent profile ${id} does not list each function it may call by its whole id in functions_policy.allow, so nothing would hold its chats to reading.`,
      ];
    }
    const facts = yield* readFacts(allowed);
    const has = allowed.length === 0 ? "none" : allowed.join(", ");
    return [
      ...allowed.flatMap((one) => {
        const why = readsOnly(one, facts);
        return why === undefined ? [] : [`Agent profile ${id}: ${why}`];
      }),
      ...named.flatMap((one) =>
        allowed.includes(one)
          ? []
          : [
              `${one} is not among the functions the agent profile ${id} may call: it has ${has}.`,
            ]
      ),
    ];
  });

/** The profile, judged by what the engine says of its functions now, and whether it has all of `named`. */
export const chatAgent = (named: readonly string[]) =>
  Effect.gen(function* readAgent() {
    const { chatAgent: id } = yield* settings.get;
    // Only read, and its worker may just be starting again: a mail would lose its chat over that.
    const found = Option.getOrUndefined(
      yield* call(getAgent, { id }, { timeout: "10 seconds" }).pipe(
        triedAgain(() => true),
        Effect.option
      )
    );
    const problems =
      found === undefined
        ? [
            `The agent profile ${id}, which the chats of automations run as, cannot be read on this engine: the person adds it, or picks another one in the settings of Apps.`,
          ]
        : yield* problemsOf(id, found, named);
    return { id, name: found?.name ?? id, problems } satisfies ChatAgent;
  });
