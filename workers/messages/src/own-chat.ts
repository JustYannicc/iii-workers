// The person's own chat, as a recipient: the first chat named in the hub's environment
// (`MESSAGES_OWN_CHATS`, own.ts) that its backend reports, now, holds nobody but the account. A
// function that sends to the person themselves takes its chat from here, never from its
// arguments, and asks at each send: a chat that gained a member since anyone looked is skipped,
// and when none is left the send is refused before anything is sent.
import { Effect } from "effect";

import { ask } from "./backends.ts";
import { titleOf } from "./display.ts";
import { split } from "./ids.ts";
import { BadId, NoOwnChat } from "./model.ts";
import { isOwn, OwnChats } from "./own.ts";
import { note } from "./route.ts";

/** The person's own chat as a send needs it: the hub's id, and the backend's. */
export interface OwnChat {
  /** The chat's id as the hub gives it (`bridges:…`). */
  readonly id: string;
  readonly network: string;
  readonly title: string;
  readonly backend: string;
  /** The account that holds it, as its backend has it. */
  readonly account: string;
  /** The chat's id as its backend has it. */
  readonly native: string;
}

/**
 * One named chat as its backend reports it now, and whether it holds nobody but the account.
 * `BadId` for an id that names no backend; the backend's failure when it cannot be read.
 */
export const namedNow = (id: string) =>
  Effect.gen(function* reading() {
    const { backend, native } = yield* split(id);
    const { chat } = yield* ask(backend, (b) => b.chat, { chat: native });
    const own: OwnChat = {
      account: chat.account,
      backend,
      id,
      native,
      network: chat.network,
      title: titleOf(chat),
    };
    return { ...own, alone: isOwn(chat) };
  });

/**
 * The first named chat that holds nobody but the account, as its backend reports it at this call;
 * `NoOwnChat` when there is none. The named chats are asked in order, one at a time; one that
 * cannot be read now reaches nobody, so the next is asked. An id that names no backend is a
 * mistake in the hub's environment, and fails as `BadId`.
 */
export const theOwnChat = () =>
  Effect.gen(function* finding() {
    const named = yield* OwnChats;
    let unreadable = 0;
    for (const id of named) {
      const now = yield* Effect.result(namedNow(id));
      if (now._tag === "Failure") {
        if (now.failure instanceof BadId) {
          return yield* now.failure;
        }
        unreadable += 1;
      } else if (now.success.alone) {
        const { alone: _alone, ...own } = now.success;
        yield* note({ named: named.length, network: own.network });
        return own;
      }
    }
    return yield* new NoOwnChat({
      reason:
        named.length === 0
          ? "no chat is named in MESSAGES_OWN_CHATS in the hub's environment"
          : `none of the ${named.length} chats named in MESSAGES_OWN_CHATS holds only the account now${unreadable === 0 ? "" : ` (${unreadable} could not be read)`}`,
    });
  });
