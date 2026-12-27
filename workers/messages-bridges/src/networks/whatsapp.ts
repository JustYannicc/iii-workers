// WhatsApp through mautrix-whatsapp: a QR code by default, a pairing code typed into the phone when
// the person asks for one, which asks for their number first. The bridge shows its first QR code
// for a minute and each new one for 20 seconds (its qrIntervals); a pairing code stays good for a
// few minutes. https://github.com/mautrix/whatsapp/blob/v0.2611.0/pkg/connector/login.go
import { WHATSAPP_LOGIN } from "../sign-in-words.ts";
import type { NetworkModule } from "./network.ts";

export const whatsapp: NetworkModule = {
  // Once the phone confirmed, the bridge waits up to 10 seconds for WhatsApp to have it connect
  // anew. Stopped there it just disconnects, and the device stays under Linked devices. Then it
  // makes the login and waits up to 5 seconds for its keys before it says so: stopped there, the
  // login stays at the bridge, found (login.go, Wait, onLoginComplete and Cancel).
  answersFirst: 20,
  fields: {
    phone_number: {
      kind: "phone",
      label: "Phone number, with its country code",
    },
  },
  flow: (flows, asked) => {
    const wanted = asked.code ? "phone" : "qr";
    return flows.includes(wanted) ? wanted : undefined;
  },
  ghost: (login) => `whatsapp_${login}`,
  // A status goes to every contact and a channel to whoever follows it; the bridge puts only the
  // login into such a room (chatinfo.go L219-238 and L581-588, v0.2612.0).
  notAnother: (channel) => /@(?:broadcast|newsletter)$/u.test(channel),
  // In a chat by hidden numbers the bridge puts the login in under its own hidden one (wrapDMInfo,
  // chatinfo.go L173-177, v0.2612.0).
  secondId: (ghost) => /^lid-\d+$/u.test(ghost),
  // pkg/waid/id.go L27-54: a number, a hidden one (LID) or a business's bot.
  otherIn: (channel) => {
    const chat = /^(?<user>\d+)@(?:s\.whatsapp\.net|(?<kind>lid|bot))$/u.exec(
      channel
    )?.groups;
    return chat?.kind === undefined ? chat?.user : `${chat.kind}-${chat.user}`;
  },
  has: new Set([
    "admins",
    "arrange",
    "block",
    "call",
    "create",
    "forward",
    "leave",
    "location",
    "markUnread",
    "members",
    "pin",
    "poll",
    "profile",
    "report",
    "start",
    "typing",
    "update",
  ]),
  label: "WhatsApp",
  lasts: { code: 180, first: 60, next: 20 },
  // The bridge names a login by its number, `+<number>` (login.go L409).
  // The number is known only once the phone has linked the new device (login.go L406-424): the
  // bridge then holds the new device's session for that login, and the device linked before stays
  // in the phone's list, no longer used.
  ...WHATSAPP_LOGIN,
  network: "whatsapp",
};
