// The chats the person has named as their own, one per network they read: where a plain text,
// such as a notification, goes without the person's approval, and only while the backend reports
// nobody else in it, checked at each send. A named chat that gains a member, or cannot be read,
// needs the approval like any other; looking like the person's own (`isOwn`) alone never spares
// a write.
//
// The list is a matter of whoever runs the engine, not a setting: any caller of
// configuration::set can change a setting, and this list lets a write past the approval. It comes
// from the hub's environment, `MESSAGES_OWN_CHATS`, chat ids separated by commas.
import { Config, Context, Effect, Layer } from "effect";

import type { Chat } from "./model.ts";

export class OwnChats extends Context.Service<OwnChats, readonly string[]>()(
  "messages/OwnChats"
) {}

/** The named chats from the hub's environment; none when it is unset. */
export const ownChatsFromEnvironment = Layer.effect(OwnChats)(
  Config.String("MESSAGES_OWN_CHATS").pipe(
    Config.withDefault(""),
    Effect.map((listed) =>
      listed
        .split(",")
        .map((each) => each.trim())
        .filter((each) => each !== "")
    ),
    Effect.orElseSucceed(() => [] as readonly string[])
  )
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
