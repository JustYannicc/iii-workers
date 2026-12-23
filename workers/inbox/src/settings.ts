// What a person may choose about Inbox's messages. That a call waits for their approval is always
// told: no setting turns that off, since any caller of configuration::set can change one.
import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

export const settings = defineSettings({
  description: "Choose which waiting items Inbox sends a message about.",
  schema: Schema.Struct({
    questionMessages: Schema.Boolean.annotate({
      title: "Messages about questions",
      description:
        "Sends a message when an agent or an automation asks a question. Off: questions wait in Inbox without one. Requests for approval always send one, and so does an item whose details Inbox cannot read, since it may be one.",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(true))),
  }),
});
