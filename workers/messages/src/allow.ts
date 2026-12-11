// Whether a write may reach another person. Sending to someone is treated like spending: it needs
// a person's allow, recorded for exactly this recipient, network and content, and used once. iii
// records no such allow yet (approval-gate keeps no decision a worker could check), so until it
// does every such write is refused, whatever approved the call, and says so.
//
// The one exception is a chat the person has named as their own in the messages settings
// (`ownChats`), matched by its exact id: that is how a notification reaches them. What a chat
// looks like (its participants, its kind) never decides it: a group whose new member the backend
// has not seen yet, a bridge that marks other identities as the account itself, or a channel
// whose audience is not counted would all look like the person's own. `isOwn` only proposes
// chats for the person to name.
import { Effect } from "effect";

import { AwaitingPersonAllow } from "./model.ts";
import type { Chat } from "./model.ts";

export const WAITS_ON =
  "writing to another person waits on a person's allow recorded for exactly this recipient, network and content and used once, which iii does not record yet; an approval that is not recorded, a standing rule or a permissive mode does not count";

/**
 * Whether a chat looks like the person's own: a direct chat whose every participant is the
 * account itself. Only to propose chats the person may name in `ownChats`; never to decide a write.
 */
export const isOwn = (chat: Chat) =>
  chat.kind === "direct" &&
  chat.participant_count >= 1 &&
  chat.participants.length === chat.participant_count &&
  chat.participants.every((each) => each.is_self === true);

/** Refuses a write that reaches another person; one to a chat the person named as theirs passes. */
export const allowed = (target: {
  readonly named: boolean;
  readonly to: string;
  readonly network: string;
}) =>
  target.named
    ? Effect.void
    : Effect.fail(
        new AwaitingPersonAllow({
          network: target.network,
          to: target.to,
          waits_on: WAITS_ON,
        })
      );
