// Whether something else tells the person of what waits in a chat, such as notify's own chat notice,
// which opens that chat. Then Inbox stays silent about it, and tells only of what nobody else does.
// The machine's choice, from the environment: any caller of configuration::set can change a setting,
// and this one would leave questions unheard.
import { Config, Context, Effect, Layer } from "effect";

export const ChatNotice = Context.Reference<boolean>("inbox/ChatNotice", {
  defaultValue: () => false,
});

/** Off for a value that is neither yes nor no: a message too many beats one that never comes. */
export const configuredChatNotice = Layer.effect(ChatNotice)(
  Config.Boolean("INBOX_CHAT_NOTICE").pipe(
    Config.withDefault(false),
    Effect.tapError(() =>
      Effect.logWarning(
        "INBOX_CHAT_NOTICE must be true or false. Inbox goes on as if it were false."
      )
    ),
    Effect.orElseSucceed(() => false)
  )
);
