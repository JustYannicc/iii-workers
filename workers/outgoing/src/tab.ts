// Whose a browser tab is. The browser does not know which chat opened a tab, so the chat's record is
// asked: the agent opened the tab itself when the record holds its call of browser::sessions::start
// and an answer with the tab's id. Which function was called is what the harness writes on the
// answer, since a call's own arguments can name any. Two times keep that apart from what looks the
// same. Tab numbers can start over, so the tab has to have been made between that call and its
// answer. And a fork has the first chat's steps in its record, so the call has to be younger than
// the record. A tab a person took over is theirs, and stays that when they give it back. While one
// waits for a person to do something in it, nothing is taken from it either.
import { Effect, Option, Schema } from "effect";
import { call } from "iii-effect";
import type { CallFailed } from "iii-effect/contract";

import type { Chat } from "./chat.ts";
import { NotPut } from "./contracts.ts";
import { chatFailed, stepOf, unknownForm } from "./record.ts";
import type { Step } from "./record.ts";
import { listTabs, tailOfMessages, wholeMessages } from "./stock.ts";

const START = "browser::sessions::start";

/**
 * How far back the record is searched: pages, and steps in one. A run of calls is one step, and a
 * page holds the answers of its last call only. The harness keeps an answer to 256 KiB, so only
 * a page full of several such answers side by side would pass the 64 MiB iii carries in one message.
 */
const PAGES = 100;
const STEPS = 200;

/** A failed call to the browser. Its own words stay out: they can quote the page. */
export const browserFailed = (failed: CallFailed) => {
  if (failed.code === "function_not_found") {
    return new NotPut({
      explanation: "iii's browser is not running on this engine.",
      reason: "unavailable",
    });
  }
  return new NotPut({
    explanation:
      failed.code === "invalid_output"
        ? "iii's browser answered in a form this version of outgoing does not know, so nothing was handed on. outgoing needs an update."
        : "The browser did not hand it out. The tab may be closed or waiting for the person. Look at it, then try again.",
    reason: "unavailable",
  });
};

const notItsTab = (explanation: string) =>
  new NotPut({ explanation, reason: "not_its_tab" });

/** The tab as the browser has it now, when it is still the agents' and no person is busy in it. */
export const openTab = (id: string) =>
  Effect.gen(function* looking() {
    const { sessions } = yield* call(listTabs, {}).pipe(
      Effect.mapError(browserFailed)
    );
    const tab = sessions.find(({ session_id }) => session_id === id);
    if (tab === undefined) {
      return yield* new NotPut({
        explanation: "The browser has no such tab.",
        reason: "not_found",
      });
    }
    if (
      tab.agents === undefined ||
      tab.agents_changed === undefined ||
      tab.handoffs === undefined
    ) {
      return yield* new NotPut({
        explanation:
          "This version of iii's browser does not say whether a person took a tab over or is busy in it, so nothing can be handed on from one. It needs an update.",
        reason: "unavailable",
      });
    }
    if (tab.agents !== "use" || tab.agents_changed) {
      return yield* notItsTab(
        "The person decided about this tab themselves, so nothing is handed on from it. Open the page in a tab of your own with browser::sessions::start."
      );
    }
    if (tab.handoffs.length > 0) {
      return yield* new NotPut({
        explanation:
          "This tab waits for the person to do something in it, such as signing in, so nothing is handed on from it now. Call again once they are done.",
        reason: "unavailable",
      });
    }
    return tab;
  });

const readStarted = Schema.decodeUnknownOption(
  Schema.Struct({ session_id: Schema.String })
);

type Answer = Extract<Step, { readonly is: "answer" }>;

/**
 * The answers that could have made a tab at `created`, by their entries. An agent makes one step
 * after the other, so only the calls of the newest step before that moment can have made it, and the
 * search ends there.
 */
const candidates = ({ session, since }: Chat, created: number) =>
  Effect.gen(function* searching() {
    const answers = new Map<string, Answer>();
    let before: string | undefined;
    for (let page = 0; page < PAGES; page += 1) {
      const request = {
        include_custom: false,
        include_image_data: false,
        limit: STEPS,
        session_id: session,
      };
      const found: typeof tailOfMessages.output.Type = yield* call(
        tailOfMessages,
        before === undefined ? request : { ...request, before_entry_id: before }
      ).pipe(Effect.mapError(chatFailed));
      for (const entry of found.messages.toReversed()) {
        const step = stepOf(entry);
        if (step.is === "unknown") {
          return yield* unknownForm();
        }
        if (step.is === "answer") {
          answers.set(step.to, step);
        }
        if (
          step.is === "calls" &&
          step.calls.length > 0 &&
          step.at <= created
        ) {
          return step.at <= since
            ? []
            : step.calls
                .flatMap(({ id }) => answers.get(id) ?? [])
                .filter(({ at, of }) => of === START && created <= at)
                .map(({ entry: answer }) => answer);
        }
      }
      if (!found.has_more || found.oldest_entry_id === undefined) {
        return [];
      }
      before = found.oldest_entry_id;
    }
    return yield* notItsTab(
      "This tab was opened too long ago to find who opened it. Open the page in a new tab with browser::sessions::start, and call again."
    );
  });

/** The tab `id`, when `chat`'s own agent opened it and it is still the agents'. */
export const ownTab = (chat: Chat, id: string) =>
  Effect.gen(function* proving() {
    const tab = yield* openTab(id);
    const entries = yield* candidates(chat, tab.created_ms);
    const { messages } =
      entries.length === 0
        ? { messages: [] }
        : yield* call(wholeMessages, {
            entry_ids: entries,
            include_image_data: false,
            session_id: chat.session,
          }).pipe(Effect.mapError(chatFailed));
    const opened = messages.some(({ message }) =>
      readStarted(message?.details).pipe(
        Option.exists(({ session_id }) => session_id === id)
      )
    );
    if (!opened) {
      return yield* notItsTab(
        "This chat's agent did not open this tab itself. Open the page in a tab of your own with browser::sessions::start."
      );
    }
    return tab;
  });
