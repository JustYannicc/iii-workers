// Telling the person something: a plain text to their own chat, which reaches nobody else. It asks
// the person first today, like every send (contracts.ts says why). The chat comes from
// `theOwnChat`, asked at the send, never from the call; the send keeps a person's pace like any
// other.
import { Effect } from "effect";
import { implement } from "iii-effect";
import { requirePersonApproval } from "person-approval";

import { ask } from "./backends.ts";
import { notesSend } from "./contracts.ts";
import { tag } from "./ids.ts";
import { theOwnChat } from "./own-chat.ts";
import { pace } from "./pace.ts";

export const notesSendLive = implement(notesSend, (input) =>
  Effect.gen(function* tellingThePerson() {
    yield* requirePersonApproval(notesSend);
    const own = yield* theOwnChat();
    yield* pace(own.network);
    const answer = yield* ask(own.backend, (b) => b.send, {
      chat: own.native,
      text: input.text,
    });
    return { ...answer, chat: tag(own.backend).id(answer.chat) };
  })
);
