// WhatsApp through mautrix-whatsapp: a QR code by default, a pairing code typed into the phone when
// the person asks for one, which asks for their number first. The bridge shows its first QR code
// for a minute and each new one for 20 seconds (its qrIntervals); a pairing code stays good for a
// few minutes. https://github.com/mautrix/whatsapp/blob/v0.2611.0/pkg/connector/login.go
import type { NetworkModule } from "./network.ts";

export const whatsapp: NetworkModule = {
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
  loginNoun: "number",
  network: "whatsapp",
};
