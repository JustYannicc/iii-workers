// The chats the person has named as their own, one per network they read: where a notification
// may go without a recorded allow. A matter of whoever runs the engine, not a setting: any caller
// of configuration::set can change a setting, and this list lets a write past the allow. It comes
// from the hub's environment, `MESSAGES_OWN_CHATS`, chat ids separated by commas.
import { Config, Context, Effect, Layer } from "effect";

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
