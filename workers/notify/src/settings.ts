// What a person can change in iii while the worker runs, with `configuration::set`.
import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

export const settings = defineSettings({
  description: "Where notify::send tells the person things.",
  schema: Schema.Struct({
    chat: Schema.String.annotate({
      description:
        "A chat of the person's own, as messages::chats::list gives its id: Message yourself on WhatsApp, Note to Self on Signal, Saved Messages on Telegram. Empty until set; notify::send refuses until then.",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(""))),
  }),
});
