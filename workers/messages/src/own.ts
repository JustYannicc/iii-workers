// The chats the person has named as their own, one per network they read. A write to one needs
// the person's approval like any other; there, and only while the backend reports nobody else in
// it, checked at each write, the write may leave out who receives it. messages::notes::send sends
// there without approval, its chat from `theOwnChat` (own-chat.ts). Looking like the person's own
// (`isOwn`) alone decides nothing.
//
// The list is a matter of whoever runs the engine, not a setting: any caller of
// configuration::set can change a setting, and this list says where a write may go without
// naming who receives it. It comes from the hub's environment, `MESSAGES_OWN_CHATS`, chat ids
// separated by commas (environment.ts).
import { Context, Layer } from "effect";

import { listed, OWN_CHATS } from "./environment.ts";
import type { Chat } from "./model.ts";

export class OwnChats extends Context.Service<OwnChats, readonly string[]>()(
  "messages/OwnChats"
) {}

/** The named chats from the hub's environment; none when it is unset. */
export const ownChatsFromEnvironment = Layer.effect(OwnChats)(
  listed(OWN_CHATS)
);

/**
 * Whether the chat, as the backend reports it now, holds nobody but the account itself: a direct
 * chat, every participant listed, each the account.
 */
export const isOwn = (chat: Chat) =>
  chat.kind === "direct" &&
  chat.participant_count >= 1 &&
  chat.participants.length === chat.participant_count &&
  chat.participants.every((each) => each.is_self === true);
