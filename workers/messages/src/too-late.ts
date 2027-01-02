// How long a network lets a message be edited or deleted for everyone, where that is the same in all
// its chats: a call past it is refused before the person is asked, and again when it runs after their
// yes, before the approval is spent. A backend knows a chat's own limits and holds the rest to them.
import { NOBODY_ELSE } from "./approval-labels.ts";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

/** As the networks' bridges have them (mautrix v0.2612.0, pkg/connector/capabilities.go of each). */
const LIMITS = [
  {
    change: "delete",
    most: DAY,
    network: "signal",
    why: "Signal deletes a message for everyone only within a day, and this one is older",
  },
  {
    change: "delete",
    most: 2 * DAY,
    network: "whatsapp",
    why: "WhatsApp deletes a message for everyone only within two days, and this one is older",
  },
  {
    change: "edit",
    most: DAY,
    network: "signal",
    why: "Signal changes a message only within a day, and this one is older",
  },
  {
    change: "edit",
    most: 15 * MINUTE,
    network: "whatsapp",
    why: "WhatsApp changes a message only within 15 minutes, and this one is older",
  },
  {
    change: "edit",
    most: 15 * MINUTE,
    network: "x",
    why: "X changes a message only within 15 minutes, and this one is older",
  },
] as const;

/** The networks as the sentences above name them: each begins with its own. */
export const networkNames = () =>
  LIMITS.flatMap(({ why }) => why.split(" ", 1));

/**
 * Why the network no longer takes the change, by the time the call gives, which the hub then holds
 * to the message; one that is no time can be no message's. In a chat of the person's own Signal has
 * no limit, so there the backend says.
 */
export const tooLate = (
  change: "delete" | "edit",
  {
    network,
    recipients = NOBODY_ELSE,
    sent_at,
  }: {
    readonly network: string;
    readonly recipients?: string;
    readonly sent_at: string;
  }
) => {
  const age = Date.now() - Date.parse(sent_at);
  if (Number.isNaN(age)) {
    return "sent_at is no time; messages::get gives it as it has to stand";
  }
  return recipients === NOBODY_ELSE
    ? undefined
    : LIMITS.find(
        (each) =>
          each.change === change &&
          each.network === network.trim().toLowerCase() &&
          age > each.most
      )?.why;
};
