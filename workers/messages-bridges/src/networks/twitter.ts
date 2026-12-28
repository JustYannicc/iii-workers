// The bridge calls the browser flow "cookies". The person signs in on X's
// own page, in a tab of iii's browser; once X shows its home page the tab's
// ct0 and auth_token cookies go straight to the bridge. Only the existing
// X Chat PIN belongs on the Connections page.
// https://github.com/mautrix/twitter/blob/v0.2609.0/pkg/connector/login.go
import {
  ENDS,
  pinRetry,
  X_REMOVING,
  X_SESSION_LEFT,
} from "../sign-in-words.ts";
import type { NetworkModule } from "./network.ts";

// login.go:643-652,919-938. Only the first line carries the error. Never display it verbatim.
const retryLabel = (instructions: string) => {
  const [line] = instructions.split("\n", 1);
  const retry =
    /^Invalid passcode\.(?: You have (?<left>[1-9]\d?) (?:guess|guesses) remaining\.)?$/u.exec(
      line ?? ""
    );
  return retry === null ? undefined : pinRetry(retry.groups?.left);
};

export const twitter: NetworkModule = {
  browserSignIn: {
    cookies: ["auth_token", "ct0"],
    done: "https://x.com/home",
    origins: ["https://x.com"],
    pages: ["/i/flow/**", "/home"],
    signedIn: { css: '[data-testid="AppTabBar_Home_Link"]', path: "/home" },
    site: "messages-bridges-twitter",
  },
  fields: {
    pin: { kind: "password", label: "4-digit X Chat PIN", retryLabel },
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
  // v0.2612.0 pkg/connector/client.go:985-997: suspended, not active, locked for a while, or a check
  // to do at X. It comes as BAD_CREDENTIALS, and the bridge mostly tries again by itself.
  heldBack: new Set(["twitter-account-restricted"]),
  label: "X",
  // The bridge names a login by its screen name, without the @ (login.go L1645, L1654).
  nameOf: ({ name }) => {
    if (name === undefined || name === "") {
      return;
    }
    return name.startsWith("@") ? name : `@${name}`;
  },
  network: "twitter",
  // pkg/connector/ids.go L48-59, v0.2612.0: both people's ids, in a chat with oneself the same twice.
  otherIn: (channel, login) => {
    const both = /^(?<one>\d+)-(?<two>\d+)$/u.exec(channel)?.groups;
    if (both?.one === login) {
      return both.two;
    }
    return both?.two === login ? both.one : undefined;
  },
  removing: X_REMOVING,
  sessionLeft: X_SESSION_LEFT,
  // pkg/connector/msgconv.go: each file after the first is a message of its own here.
  sendsAsOne: true,
  refuseField: (field) => {
    if (field.id === "pin" && field.name === "Create your PIN code") {
      return ENDS.setPin();
    }
    // A 2fa_code until v0.2609.0, a password from v0.2612.0 (login.go L951).
    const existingPin =
      field.id === "pin" &&
      (field.type === "2fa_code" || field.type === "password") &&
      field.name === "Passcode";
    return existingPin ? undefined : ENDS.unexpectedPin();
  },
};
