// The bridge calls the browser flow "cookies". The person signs in on X's
// own page. Only the existing X Chat PIN belongs on the Connections page.
// https://github.com/mautrix/twitter/blob/v0.2609.0/pkg/connector/login.go
import type { NetworkModule } from "./network.ts";

export const twitter: NetworkModule = {
  browserSignIn: { site: "messages-bridges-twitter" },
  fields: {
    pin: { kind: "password", label: "4-digit X Chat PIN" },
  },
  flow: (flows, asked) =>
    !asked.code && flows.includes("cookies") ? "cookies" : undefined,
  has: new Set([
    "arrange",
    "block",
    "call",
    "create",
    "forward",
    "leave",
    "markUnread",
    "members",
    "profile",
    "report",
    "start",
    "typing",
    "update",
  ]),
  label: "X",
  network: "twitter",
  refuseField: (field) => {
    if (field.id === "pin" && field.name === "Create your PIN code") {
      return "Set up your X Chat PIN in X first, then sign in again.";
    }
    const existingPin =
      field.id === "pin" &&
      field.type === "2fa_code" &&
      field.name === "Passcode";
    return existingPin
      ? undefined
      : "X asked for an unexpected sign-in step. Start again in the browser.";
  },
};
