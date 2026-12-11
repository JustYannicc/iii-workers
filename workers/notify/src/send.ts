// notify::send: the notification as a message in a chat the person named as their own in the
// messages settings (ownChats), sent through messages. Only a chat named there is used: the hub
// lets a write reach it without a recorded allow, and refuses any other.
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
    const [first] = chats;
    if (first === undefined) {
      return yield* new NowhereToTell({
        reason:
          "the person has named no chat of their own: add one to ownChats in the messages settings (messages::chats::own-candidates proposes some)",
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
