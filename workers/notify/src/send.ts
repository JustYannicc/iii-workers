// notify::send: the notification as a plain text in the person's own chat, through
// messages::notes::send, which picks the chat (the first named in MESSAGES_OWN_CHATS, in the
// messages hub's environment, that holds nobody but the account when it is sent). It reaches only
// the person, so it asks nobody first. With NOTIFY_BACKEND=ntfy every notice goes to the device
// instead and is kept for iii's own page (outbox.ts), and no chat is needed.
import { Effect } from "effect";
import {
  call,
  EvlogLogger,
  implement,
  knownCaller,
  neverLanded,
} from "iii-effect";
import { notesSend } from "messages/contracts";

import { NowhereToTell, notify } from "./contracts.ts";
import { enqueue } from "./outbox.ts";

const MARK = { low: "", normal: "", urgent: "‼️ " } as const;

/** The message's text: title, body, details, link, then each action with its link. */
export const textOf = (input: typeof notify.input.Type) =>
  [
    `${MARK[input.urgency ?? "normal"]}${input.title}`,
    input.body,
    ...(input.details === undefined ? [] : [input.details]),
    ...(input.link === undefined ? [] : [input.link]),
    ...(input.actions ?? []).map(
      (action) => `→ ${action.label}: ${action.link}`
    ),
  ].join("\n");

export const notifyLive = implement(notify, (input) =>
  Effect.gen(function* notifying() {
    const log = yield* EvlogLogger;
    log.set({
      notify: {
        actions: input.actions?.length ?? 0,
        urgency: input.urgency ?? "normal",
      },
    });
    if (process.env.NOTIFY_BACKEND === "ntfy") {
      const { name, recognition } = yield* knownCaller;
      // Said as nothing sent, which it is: a caller that keeps its notices sends it again.
      if (recognition === "unanswered") {
        return yield* new NowhereToTell({
          passing: true,
          reason: "the engine did not say who called; try again",
        });
      }
      return yield* enqueue(
        recognition === "recognised" ? (name ?? "") : "",
        input
      );
    }
    return yield* call(notesSend, { text: textOf(input) }).pipe(
      Effect.catchTag("NoOwnChat", (failure) =>
        Effect.fail(new NowhereToTell({ reason: failure.reason }))
      ),
      // Passed on as it is, it would say nothing of whether notify had sent something: said here,
      // where it is known, so a caller that keeps its notices sends it again.
      Effect.catchIf(
        (failure) => neverLanded(failure, notesSend),
        () =>
          Effect.fail(
            new NowhereToTell({
              passing: true,
              reason:
                "messages could not take it now, so nothing was sent; try again",
            })
          )
      )
    );
  })
);
