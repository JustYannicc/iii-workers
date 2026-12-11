// Whether a write may reach another person. Sending to someone is treated like spending: it needs
// a person's allow, recorded for exactly this recipient, network and content, and used once. iii
// records no such allow yet (approval-gate keeps no decision a worker could check), so until it
// does every write to another person is refused, whatever approved the call, and says so. The
// person's own chat (one whose every participant is the account itself) needs none: that is how a
// notification reaches them.
import { Effect } from "effect";

import { AwaitingPersonAllow } from "./model.ts";
import type { Chat } from "./model.ts";

export const WAITS_ON =
  "writing to another person waits on a person's allow recorded for exactly this recipient, network and content and used once, which iii does not record yet; an approval that is not recorded, a standing rule or a permissive mode does not count";

/** Whether the chat is the person's own: every participant is the account itself. */
export const isOwn = (chat: Chat) =>
  chat.participant_count >= 1 &&
  chat.participants.length === chat.participant_count &&
  chat.participants.every((each) => each.is_self === true);

/** Refuses a write that reaches another person; one to the person's own chat passes. */
export const allowed = (target: {
  readonly own: boolean;
  readonly to: string;
  readonly network: string;
}) =>
  target.own
    ? Effect.void
    : Effect.fail(
        new AwaitingPersonAllow({
          network: target.network,
          to: target.to,
          waits_on: WAITS_ON,
        })
      );
