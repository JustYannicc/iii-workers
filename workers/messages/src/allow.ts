// Whether a write may reach the network. Anything another person sees (a message, an edit, a
// reaction, a read receipt, a group's new name, leaving, typing, a block, a profile, a story) is
// treated like spending: it needs a person's allow, recorded for exactly this recipient, network
// and content, and used once. iii records no such allow yet (approval-gate keeps no decision a
// worker could check), so until it does every such write is refused, whatever approved the call,
// and says so.
//
// The one exception is a plain text to a chat the person named as their own (OwnChats, from the
// hub's environment), and only while the backend reports nobody else in it, checked at each send:
// that is how a notification reaches them. A named chat that gains a member, or cannot be read, is
// refused like any other. `isOwn` alone never decides a write.
import { Effect } from "effect";

import { AwaitingPersonAllow } from "./model.ts";
import type { Chat } from "./model.ts";

export const WAITS_ON =
  "a write another person sees waits on a person's allow recorded for exactly this recipient, network and content and used once, which iii does not record yet; an approval that is not recorded, a standing rule or a permissive mode does not count";

/**
 * Whether the chat, as the backend reports it now, holds nobody but the account itself: a direct
 * chat, every participant listed, each the account.
 */
export const isOwn = (chat: Chat) =>
  chat.kind === "direct" &&
  chat.participant_count >= 1 &&
  chat.participants.length === chat.participant_count &&
  chat.participants.every((each) => each.is_self === true);

/** Refuses a write others see, unless it is exempt (a plain text to a named chat of nobody else). */
export const allowed = (target: {
  readonly exempt: boolean;
  readonly chat: string;
  readonly to: string;
  readonly network: string;
}) =>
  target.exempt
    ? Effect.void
    : Effect.fail(
        new AwaitingPersonAllow({
          chat: target.chat,
          network: target.network,
          to: target.to,
          waits_on: WAITS_ON,
        })
      );
