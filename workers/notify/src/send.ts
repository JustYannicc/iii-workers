// notify::send: the notification as a message in the person's own chat, sent through messages.
// The chat is checked to be the person's own (every participant the account itself) before
// anything is sent, so a setting pointed at someone else's chat delivers nothing.
import { Effect } from "effect";
import { call, EvlogLogger, implement } from "iii-effect";
import { chatsGet, isOwn, send } from "messages/contracts";

import { NowhereToTell, notify } from "./contracts.ts";
import { settings } from "./settings.ts";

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
    const { chat } = yield* settings.get;
    if (chat === "") {
      return yield* new NowhereToTell({
        reason:
          "set the notify settings' chat to a chat of the person's own, from messages::chats::list",
      });
    }
    const found = yield* call(chatsGet, { chat });
    if (!isOwn(found.chat)) {
      return yield* new NowhereToTell({
        reason: `the chat in the notify settings (${found.chat.title} on ${found.chat.network}) is not the person's own: its participants include someone else`,
      });
    }
    log.set({
      notify: {
        actions: input.actions?.length ?? 0,
        network: found.chat.network,
        urgency: input.urgency ?? "normal",
      },
    });
    return yield* call(send, {
      chat,
      network: found.chat.network,
      text: textOf(input),
      to: found.chat.title,
    });
  })
);
