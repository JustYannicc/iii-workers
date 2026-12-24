// A backend's `chats::get` for tests about something else: every chat is a direct one on WhatsApp,
// which agents may read unless the settings say otherwise. The hub asks it which network a chat
// is on before it hands the chat to a caller that may not read them all.
import { Effect } from "effect";
import { implement } from "iii-effect";

import type { backendContracts } from "../../src/backend.ts";

export const chatOnWhatsApp = (backend: ReturnType<typeof backendContracts>) =>
  implement(backend.chat, ({ chat }) =>
    Effect.succeed({
      chat: {
        account: "acc",
        id: chat,
        kind: "direct" as const,
        network: "WhatsApp",
        participant_count: 2,
        participants: [],
        title: chat,
        unread_count: 0,
      },
    })
  );
