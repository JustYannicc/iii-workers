import { Effect } from "effect";
import { Refused } from "messages/backend";

import { BeeperChat } from "./beeper.ts";
import { BACKEND, json } from "./client.ts";
import { chatPath } from "./shared.ts";

/** Check the account from the hub on the same read as the chat's capabilities. */
export const writeChat = (input: {
  readonly chat: string;
  readonly account: string;
}) =>
  Effect.gen(function* checking() {
    const found = yield* json(
      {
        method: "GET",
        ...chatPath(input.chat),
        query: { maxParticipantCount: 1 },
      },
      BeeperChat
    );
    if (found.id !== input.chat || found.accountID !== input.account) {
      return yield* new Refused({
        backend: BACKEND,
        reason: "The sending account changed. Open the chat again.",
      });
    }
    return found;
  });
