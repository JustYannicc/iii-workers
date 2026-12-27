// What the harness asks before a turn or a call in a chat of this worker's. A chat an automation started
// goes on only as an agent profile that calls nothing, and no call in it passes. In a run's own chat
// only the run calls: whoever writes there later, with whatever model, gets answers and no call.
import { Effect, Option, Schedule } from "effect";
import { EvlogLogger, implement, observe, sayingChanges } from "iii-effect";

import { PREFIX as ABOUT } from "./agent-chat.ts";
import { agentCalled } from "./chat-agent.ts";
import { holdChat } from "./contracts.ts";
import { PROVIDER } from "./harness.ts";
import { PREFIX as RUN, messagesOf, runOfChat } from "./runs.ts";
import { triedAgain } from "./tried.ts";

type Answer = typeof holdChat.output.Type;

const goesOn: Answer = { decision: "continue" };
const refused = (reason: string): Answer => ({ decision: "deny", reason });

const beforeTurn = (agent: string | null | undefined) =>
  Effect.gen(function* lookAtAgent() {
    const problem =
      agent === undefined || agent === null
        ? "It no longer runs as an agent profile that calls nothing."
        : (yield* agentCalled(agent)).problem;
    return problem === undefined
      ? goesOn
      : refused(
          `This chat does not go on: an automation started it about a text somebody else wrote. ${problem} Start a new chat for anything else.`
        );
  });

/** Whether the run made this call itself: this worker is its model, and the chat keeps who said what. */
const isOfRun = (chat: string, id: string) =>
  messagesOf(chat).pipe(
    triedAgain(() => true),
    Effect.map(
      (messages) =>
        messages.findLast(
          ({ content, role }) =>
            role === "assistant" && content.some((block) => block.id === id)
        )?.provider === PROVIDER
    ),
    // One that cannot be told is not let through.
    Effect.option,
    Effect.map(Option.getOrElse(() => false))
  );

export const holdChatLive = implement(
  holdChat,
  ({ agent_id: agent, call: made, point, session_id: chat }) =>
    Effect.gen(function* holdOne() {
      const isAbout = chat.startsWith(ABOUT);
      const isRun = runOfChat(chat) !== undefined;
      if (!(isAbout || isRun)) {
        return goesOn;
      }
      const log = yield* EvlogLogger;
      log.set({ automation: { chat, held: point } });
      if (point === "pre_turn") {
        return isAbout ? yield* beforeTurn(agent) : goesOn;
      }
      if (isAbout) {
        return refused(
          "The agent of a chat an automation started calls no function: somebody else's text is in it."
        );
      }
      return made !== undefined && (yield* isOfRun(chat, made.id))
        ? goesOn
        : refused(
            "In the chat of an automation's run only the run itself calls functions. Start a new chat for anything else."
          );
    })
);

const HOOKS = [
  { at: "turn", more: {}, seconds: 15, sessions: [`${ABOUT}*`] },
  {
    at: "call",
    more: { functions: ["*"], input: ["call.id"] },
    seconds: 45,
    sessions: [`${ABOUT}*`, `${RUN}_*`],
  },
];

/** Asks to be asked, for these chats alone; the harness refuses a turn or a call it gets no answer to. */
export const holdingChats = Effect.forEach(
  HOOKS,
  ({ at, more, seconds, sessions }) =>
    observe(
      {
        args: {
          ...more,
          on_error: "fail_closed",
          priority: -1000,
          sessions,
          timeout_ms: seconds * 1000,
        },
        function_id: `harness::hook::on-pre-${at}`,
      },
      holdChat,
      { id: `apps-hold-chat-${at}` }
    ).pipe(
      sayingChanges(`holding the chats of automations before each ${at}`),
      Effect.retry(Schedule.spaced("10 seconds"))
    ),
  { concurrency: "unbounded", discard: true }
);
