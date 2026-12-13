// notify::send: the notification as a plain text in the person's own chat, through
// messages::notes::send, which picks the chat (the first named in MESSAGES_OWN_CHATS, in the
// messages hub's environment, that holds nobody but the account when it is sent). It asks the
// person first, before it calls messages.
import { Effect } from "effect";
import { call, EvlogLogger, implement } from "iii-effect";
import { notesSend } from "messages/contracts";
import { implementDescription, requirePersonApproval } from "person-approval";

import { describeNotify, NowhereToTell, notify } from "./contracts.ts";

const MARK = { low: "", normal: "", urgent: "‼️ " } as const;

/** The message's text: title, body, link, then each action with its link. */
export const textOf = (input: typeof notify.input.Type) =>
  [
    `${MARK[input.urgency ?? "normal"]}${input.title}`,
    input.body,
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
    yield* requirePersonApproval(notify);
    return yield* call(notesSend, { text: textOf(input) }).pipe(
      Effect.catchTag("NoOwnChat", (failure) =>
        Effect.fail(new NowhereToTell({ reason: failure.reason }))
      )
    );
  })
);

/** What the person approving a notification reads: how urgent, its title and its body. */
export const describeNotifyLive = implementDescription(
  describeNotify,
  (input: typeof notify.input.Type) =>
    `Tell the person, in their own chat${input.urgency === "urgent" ? ", marked urgent" : ""}: "${input.title}": ${input.body}`
);
