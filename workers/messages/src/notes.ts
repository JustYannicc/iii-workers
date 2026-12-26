// Telling the person something: a plain text to their own chat, which reaches nobody else, so it
// needs no approval (`sends_to_person`). The chat comes from `theOwnChat`, asked at the send, never
// from the call; the send keeps a person's pace like any other.
import { Effect } from "effect";
import { implement } from "iii-effect";

import { askToWrite } from "./backends.ts";
import { notesSend } from "./contracts.ts";
import { tag } from "./ids.ts";
import { theOwnChat } from "./own-chat.ts";
import { pace } from "./pace.ts";

export const notesSendLive = implement(notesSend, (input) =>
  Effect.gen(function* tellingThePerson() {
    const own = yield* theOwnChat();
    yield* pace(own.network, tag(own.backend).id(own.account));
    const answer = yield* askToWrite(own.backend, (b) => b.send, {
      account: own.account,
      chat: own.native,
      text: input.text,
    });
    return { ...answer, chat: tag(own.backend).id(answer.chat) };
  })
);
