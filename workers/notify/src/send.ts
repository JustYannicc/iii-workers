// notify::send: the notification as a plain text in a chat named as the person's own
// (MESSAGES_OWN_CHATS, in the messages hub's environment), sent through messages. Only a named chat
// that holds nobody else right now is used; messages checks the same again when it sends.
import { Effect } from "effect";
import { call, EvlogLogger, implement } from "iii-effect";
import { chatsOwn, send } from "messages/contracts";

import { NowhereToTell, notify } from "./contracts.ts";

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
    const { chats } = yield* call(chatsOwn, {});
    const first = chats.find((each) => each.alone === true);
    if (first === undefined) {
      return yield* new NowhereToTell({
        reason:
          chats.length === 0
            ? "no chat is named as the person's own: whoever runs the engine names one in MESSAGES_OWN_CHATS, in the messages hub's environment (messages::chats::own-candidates proposes some)"
            : "no chat named as the person's own holds only the person now, so nothing goes out",
      });
    }
    log.set({
      notify: {
        actions: input.actions?.length ?? 0,
        network: first.network,
        urgency: input.urgency ?? "normal",
      },
    });
    return yield* call(send, {
      chat: first.chat,
      network: first.network,
      text: textOf(input),
      to: first.title,
    });
  })
);
