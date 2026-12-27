// Telegram through mautrix-telegram: a QR code scanned in Telegram by default, or a code Telegram
// sends when the person asks for one, which asks for their number first. Either is followed by the
// account's password where two-step verification is on. A wrong number, code or password is asked
// again by a step of its own, whose fields keep their ids.
// Telegram's app does every operation this backend does not carry, and the ghosts have the default
// localpart (telegram_<user id>), so neither is said below.
// https://github.com/mautrix/telegram/blob/v0.2612.0/pkg/connector/login.go
import { ENDS, TELEGRAM_RELINKED } from "../sign-in-words.ts";
import type { NetworkModule } from "./network.ts";

// loginphone.go:33-40.
const PHONE = "fi.mau.telegram.login.phone_number";
const CODE = "fi.mau.telegram.login.code";
const PASSWORD = "fi.mau.telegram.login.password";

/** The only fields its two flows ask, and the type each is asked as (loginphone.go, login.go). */
const ASKED = new Map([
  [PHONE, "phone_number"],
  [CODE, "2fa_code"],
  [PASSWORD, "password"],
]);

/** What to ask again, once the bridge says the answer before was wrong (l10n.go:53-57). */
const again =
  (wrong: string, label: string) =>
  (instructions: string): string | undefined =>
    instructions.startsWith(wrong) ? label : undefined;

export const telegram: NetworkModule = {
  // Stopped between Telegram's yes and its own record of the login, the bridge drops the session
  // without signing it out (login.go:212-216,307-349; mautrix-go v0.34.0 userlogin.go:202), or
  // finishes the login and answers only that it was stopped (provisioninglogin.go:849-862). A code
  // is answered for within the 30 seconds it lasts, an answer the person typed within 45.
  answersFirst: 45,
  fields: {
    [CODE]: {
      kind: "code",
      label: "Code from Telegram (look in the Telegram app first)",
      retryLabel: again(
        "Incorrect code",
        "That code was not right. Enter the code from Telegram again."
      ),
    },
    [PASSWORD]: {
      kind: "password",
      label: "Your Telegram password (two-step verification)",
      retryLabel: again(
        "Incorrect password",
        "That password was not right. Enter your Telegram password again."
      ),
    },
    [PHONE]: {
      kind: "phone",
      label: "Phone number, with its country code",
      retryLabel: again(
        "Invalid phone number",
        "Telegram does not know that number. Enter it with its country code."
      ),
    },
  },
  flow: (flows, asked) => {
    const wanted = asked.code ? "phone" : "qr";
    return flows.includes(wanted) ? wanted : undefined;
  },
  // client.go:475-478: Telegram closed the account. Signing in again cannot open it.
  heldBack: new Set(["tg-user-deactivated"]),
  label: "Telegram",
  // Telegram's codes last about 30 seconds; the bridge fetches the next one 3 seconds before.
  lasts: { first: 30, next: 30 },
  network: "telegram",
  // pkg/connector/ids/ids.go L37-42 and L186-198: a channel, or a group of its kind, has a ghost too.
  notAnother: (channel, ghost) =>
    ghost === `channel-${/^channel:(?<id>\d+)/u.exec(channel)?.groups?.id}`,
  otherIn: (channel) => /^user:(?<id>\d+)$/u.exec(channel)?.groups?.id,
  // client.go:545-564: the username without its @, else the phone number, else the full name.
  nameOf: ({ name, profile }) => {
    if (name === undefined || name === "") {
      return;
    }
    const isUsername =
      !name.startsWith("+") && !name.startsWith("@") && name !== profile?.name;
    return isUsername ? `@${name}` : name;
  },
  refuseField: ({ id, type }) =>
    ASKED.get(id) === type ? undefined : ENDS.unexpected("Telegram"),
  // login.go:55-92,105-148. Every limit Telegram sets comes as M_LIMIT_EXCEEDED.
  refusals: new Map([
    ["M_LIMIT_EXCEEDED", ENDS.signInsLimited],
    ["FI.MAU.TELEGRAM.API_ID_INVALID", ENDS.setup],
    ["FI.MAU.TELEGRAM.LOGIN_EMAIL_REQUIRED", ENDS.onlyQr],
    ["FI.MAU.TELEGRAM.PHONE_CODE_EXPIRED", ENDS.codeExpired],
    ["FI.MAU.TELEGRAM.PHONE_NUMBER_BANNED", ENDS.accountClosed],
    ["FI.MAU.TELEGRAM.PHONE_NUMBER_UNOCCUPIED", ENDS.noAccount],
    ["FI.MAU.TELEGRAM.SIGN_UP_NOT_SUPPORTED", ENDS.noAccount],
    ["FI.MAU.TELEGRAM.USER_DEACTIVATED", ENDS.accountClosed],
    ["FI.MAU.TELEGRAM.USER_DEACTIVATED_BAN", ENDS.accountClosed],
  ]),
  relinked: TELEGRAM_RELINKED,
};
