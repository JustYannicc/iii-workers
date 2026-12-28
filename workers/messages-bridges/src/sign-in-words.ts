// Every sentence a sign-in ends with, as connect's row shows it to the person, in one place so a
// test reads them all. Plain words: no address, nothing of how the sign-in is built (a bridge,
// Matrix), no worker's name, and no machine code (an HTTP status, an error code, a field's id),
// which go on the wide event instead. Each takes the network's name as the person knows it.

import type { Network } from "./networks/network.ts";

export const DEFAULT_LOGIN = {
  loginNoun: "account",
  relinked:
    "It goes on with the sign-in you just made, in place of the one before.",
};

export const WHATSAPP_LOGIN = {
  loginNoun: "number",
  relinked:
    "It now runs on the device you just linked. In WhatsApp on your phone, open Linked devices and remove the older of the two entries for this server.",
};

// bridgev2/userlogin.go:234-245 disconnects the client but leaves its linked device.
export const SIGNAL_RELINKED =
  "It now uses the device you just linked. In Signal on your phone, open Linked devices and remove the older entry for this server to free a slot.";

// The bridge puts the new session on the same login and leaves the one before at Telegram
// (mautrix-telegram v0.2612.0 pkg/connector/login.go L336-L349).
export const TELEGRAM_RELINKED =
  "It now uses the sign-in you just made. In Telegram, open Devices in the settings and end the older session for this server.";

// The bridge's one way to drop a login asks X to sign its session out (mautrix-go v0.34.0
// bridgev2/userlogin.go L315-L340, mautrix-twitter's LogoutRemote), shared with a browser or not,
// and does not say whether X did.
export const X_REMOVING =
  "If iii uses the sign-in from your own browser, X may sign you out there too.";

/** Where X lists its sessions, by the names its settings give each page. */
export const X_SESSION_LEFT =
  "A recent X sign-in did not finish, so X may still list a session for it. You can end it on X, in Settings under Security and account access, Apps and sessions, Sessions.";

/** Some chats do not identify which account sends into them. */
export const secondAccount = ({ label, loginNoun }: Network) =>
  `This server is not set up for a second ${label} ${loginNoun} yet.`;

/** A finished login is another than the one kept, which still works. */
export const otherLogin = ({ label, loginNoun }: Network) =>
  `That was another ${label} ${loginNoun}. The one connected here still works and stays; remove it first to use another.`;

/** The bridge has already replaced the session of the account that keeps this login. */
export const sameLogin = (
  { label, loginNoun, relinked }: Network,
  holder: string
) =>
  `That ${label} ${loginNoun} is already connected here as ${holder}. ${relinked}`;

/** How a sign-in ends, by what happened. */
export const ENDS = {
  // A row this worker cannot sign in, or a sign-in it no longer holds.
  ended: () => "this sign-in ended; start again.",
  noNetwork: () => "This network can't be signed in on this machine.",
  setup: (label: string) =>
    `${label} sign-in is not set up on this machine yet.`,
  declined: (label: string) =>
    `${label} did not take the sign-in. Start again.`,
  loginLimit: (label: string) =>
    `${label} has reached its account limit. Remove an existing account first.`,
  pairingDenied: () =>
    "WhatsApp refused the pairing request. Check Linked devices in WhatsApp.",
  pairingLimited: () =>
    "WhatsApp is limiting pairing requests. Wait before trying again.",
  shortNumber: () =>
    "That phone number is too short. Enter the full number with its country code.",
  internationalNumber: () =>
    "Enter your phone number in international format, including the country code.",
  deviceLimit: (label: string) =>
    `${label} has five linked devices already. Remove one in Linked devices and try again.`,
  invalidQr: (label: string) =>
    `That ${label} QR code is invalid or already used. Start again for a new one.`,
  linkUpdate: (label: string) =>
    `This server needs an update to link ${label}. Ask whoever runs it to update it.`,
  linkLimited: (label: string) =>
    `${label} is limiting linking attempts. Wait a few minutes and try again.`,
  linkRejected: (label: string) =>
    `${label} refused to link this device. Check Linked devices on your phone.`,
  signInsLimited: (label: string) =>
    `${label} is limiting sign-ins. Wait before trying again.`,
  accountClosed: (label: string) =>
    `${label} has blocked this account. Open ${label} to see why; signing in here again does not help.`,
  noAccount: (label: string) =>
    `There is no ${label} account for that number. Create it in the ${label} app first.`,
  codeExpired: (label: string) =>
    `That ${label} code ran out. Start again for a new one.`,
  onlyQr: (label: string) =>
    `${label} does not send this account a code. Start again and scan the QR code.`,
  chatLocked: () => "X Chat is locked. Check X Chat in X first.",
  unexpectedPin: () =>
    "X asked for an unexpected sign-in step. Start again in the browser.",
  setPin: () => "Set up your X Chat PIN in X first, then sign in again.",
  checkPin: () =>
    "X could not verify your PIN. Check your X Chat PIN in X before trying again.",
  upgrade: () =>
    "X Chat sign-in needs an update on this machine. Ask whoever runs it to update it.",
  // The account itself (sign-in.ts).
  history: (label: string) =>
    `These ${label} chats belong to a different account. Sign in with the original account.`,
  loginEnded: (label: string) => `The ${label} sign-in has ended. Start again.`,
  changed: (label: string) =>
    `this ${label} account was signed in another way while this sign-in went on; start again.`,
  live: (label: string) =>
    `this ${label} account is signed in and working; it needs no new sign-in.`,
  heldBack: (label: string) =>
    `${label} is holding this account back. Open ${label} and do what it asks there; a new sign-in does not help meanwhile. Once ${label} is fine again, this can take ten minutes to clear. If it still shows an hour after that, remove the account in Connections and connect it again.`,
  noWay: (label: string) => `${label} offers no way to sign in here.`,
  noCode: (label: string) => `${label} offers no code to sign in here.`,
  goneBefore: (label: string) =>
    `${label} did not take the sign-in: it ran out of time or was stopped.`,
  stoppedWaiting: (label: string) =>
    `The ${label} sign-in stopped before it finished; start again.`,
  // A step connect cannot draw (sign-in-show.ts).
  confirmUnseen: (label: string) =>
    `${label} wants the person to confirm in a way this page cannot show; sign in again with a QR code or a code.`,
  asksTooMuch: (label: string) =>
    `${label} asks for more than this page can ask at once.`,
  browserNotCarried: (label: string) =>
    `${label} signs in with a browser here, which this page does not carry.`,
  // A browser sign-in that cannot start (sign-in-browser.ts).
  noPage: (label: string) =>
    `${label} named no page to sign in on; start again.`,
  asksScript: (label: string) =>
    `${label} asks for a script run on its sign-in page, which this sign-in cannot do yet.`,
  asksHidden: (label: string) =>
    `${label} asks for a sign-in page nobody sees, which this sign-in cannot do yet.`,
  asksPattern: (label: string) =>
    `${label} asks for the browser to wait for an address of its own pattern, which this sign-in cannot do yet.`,
  asksAgent: (label: string) =>
    `${label} asks for a browser that names itself its own way, which this sign-in cannot do yet.`,
  needsMore: (label: string) =>
    `${label} needs something from the browser this sign-in cannot take yet; start again later.`,
  offSite: (label: string) =>
    `${label} asks to sign in on a page off its own site, which this sign-in does not open.`,
  nothingToTake: (label: string) =>
    `${label} named nothing to take from the browser; start again.`,
  tabNotNow: (label: string) =>
    `${label}'s sign-in page could not be opened in iii's browser just now; try again.`,
  notSetUp: (label: string) =>
    `${label}'s browser sign-in is not set up on this machine yet.`,
  // A browser sign-in that ended in the tab (sign-in-browser.ts).
  tabUnseen: (label: string) =>
    `The ${label} sign-in in the browser wasn't seen to finish; start again.`,
  tabStopped: (label: string) =>
    `The ${label} sign-in in the browser was stopped; start again.`,
  tabClosed: (label: string) =>
    `The ${label} sign-in tab was closed, or iii's browser stopped, before ${label} finished signing in; start again.`,
  tabLeft: (label: string) =>
    `The ${label} sign-in in the browser ended before ${label} had finished signing in; start again.`,
  tabLost: (label: string) =>
    `The ${label} sign-in in the browser was lost. Start again.`,
  unreachable: (label: string) =>
    `${label} could not be reached on this machine to finish the sign-in; try again.`,
  // A sign-in taken over from the person's own browser (sign-in-waiting.ts).
  ownUnread: (label: string) =>
    `Your existing ${label} sign-in could not be read just now; try again in a moment.`,
  ownIncomplete: (label: string) =>
    `Your existing ${label} sign-in arrived incomplete. Send it from your browser again, then start again.`,
  ownRefused: (label: string) =>
    `${label} did not take your existing sign-in. Check that ${label} is still signed in in your browser, send it again, then start again.`,
  // What came after the browser (sign-in.ts).
  noNext: (label: string) =>
    `${label} took the sign-in from the browser but did not say what comes next; start again.`,
  whichAccount: (label: string) =>
    `${label} signed in, but which account it was could not be told; start again.`,
  unexpected: (label: string) =>
    `${label} went on in a way this sign-in did not expect; start again.`,
} as const satisfies Readonly<Record<string, (label: string) => string>>;

/** Keep the original help text and its address out of the masked field's label. */
export const pinRetry = (guesses: string | undefined) => {
  if (guesses === undefined) {
    return "Incorrect X Chat PIN. Try again.";
  }
  return `Incorrect X Chat PIN. You have ${guesses} ${guesses === "1" ? "guess" : "guesses"} left.`;
};

/** Why a sign-in cannot start, as the row says it, in the network's name. */
export const CANNOT_START = {
  bridge: (label: string) =>
    `${label} can't be signed in on this machine right now; try again in a moment.`,
  browser: (label: string) =>
    `iii's browser isn't running on this machine right now, so ${label} can't be signed in.`,
  handOver: (label: string) =>
    `${label}'s browser sign-in isn't available on this machine right now.`,
  site: (label: string) =>
    `${label}'s browser sign-in isn't set up on this machine yet.`,
  tab: (label: string) =>
    `${label}'s sign-in page can't be opened in iii's browser right now.`,
} as const;

/**
 * What X says at the end of the browser hand-over, by the HTTP status it answered with: what
 * mautrix-twitter v0.2609.0 answers each with (pkg/connector/login.go L276-L344, the cookies
 * step's at L316-L366) and bridgev2's own (mautrix-go v0.31.0 bridgev2/matrix/provisioninglogin.go
 * L80-L83). The status and the error code go on the wide event, never in the words.
 */
const BY_STATUS = new Map<number, (label: string) => string>([
  // FI.MAU.TWITTER.BAD_COOKIES: the cookies the browser handed over were not taken.
  [
    401,
    (label) =>
      `${label} did not take the sign-in from the browser; sign in to ${label} there again and start again.`,
  ],
  // ACCOUNT_SUSPENDED, ACCOUNT_LOCKED.
  [
    403,
    (label) =>
      `${label} refused this account's sign-in; it may be locked or suspended. Open ${label} to check, then start again.`,
  ],
  // LOGIN_CANCELLED, LOGIN_TIMED_OUT, LOGIN_ALREADY_FINISHED.
  [410, ENDS.goneBefore],
  // RATE_LIMITED, JUICEBOX_RATE_LIMITED.
  [
    429,
    (label) =>
      `${label} is holding back sign-ins right now; wait a few minutes, then start again.`,
  ],
  // LOGIN_FAILED, and JUICEBOX_TRANSIENT.
  ...[502, 503].map(
    (status) =>
      [
        status,
        (label: string) =>
          `${label} could not finish the sign-in just now; start again in a moment.`,
      ] as const
  ),
]);

export const refusedWith = (label: string, status: number | undefined) =>
  (status === undefined ? undefined : BY_STATUS.get(status))?.(label) ??
  ENDS.declined(label);

/** X's codes whose status says less than they do: v0.2612.0 answers both holds with 400 and 403. */
const HELD_BACK = new Set([
  "FI.MAU.TWITTER.LOGIN_BLOCKED",
  "FI.MAU.TWITTER.RATE_LIMITED",
]);
/** An account no sign-in helps, so what was sent is of no more use. */
const SUSPENDED = "FI.MAU.TWITTER.ACCOUNT_SUSPENDED";
const HOLDS_BACK = 429;
const NOT_TAKEN = 401;

/** What a refusal of the person's own sign-in comes to. */
interface OwnRefusal {
  readonly usedUp: boolean;
  readonly why: string;
}

/**
 * What the bridge's refusal of the person's own sign-in says, and whether it is used up: only one
 * the network no longer takes is. No status is a bridge that did not answer. A 401 without the network's own code is this machine's setup.
 */
export const ownRefusal = (
  label: string,
  status: number | undefined,
  code: string | undefined
): OwnRefusal => {
  if (code !== undefined && HELD_BACK.has(code)) {
    return { usedUp: false, why: refusedWith(label, HOLDS_BACK) };
  }
  if (status === undefined) {
    return { usedUp: false, why: ENDS.unreachable(label) };
  }
  if (status !== NOT_TAKEN) {
    return { usedUp: code === SUSPENDED, why: refusedWith(label, status) };
  }
  return code?.startsWith("FI.MAU.") === true
    ? { usedUp: true, why: ENDS.ownRefused(label) }
    : { usedUp: false, why: ENDS.setup(label) };
};

/** The statuses a refusal has words of its own for; any other is said generally. */
export const STATUSES_SAID = [...BY_STATUS.keys()];

/** Why a sign-in does not start, or a finished one is not kept, in the network's name. */
export const NOT_KEPT: Record<
  "changed" | "live" | "held" | "not_split" | "history" | "ended",
  (network: Network) => string
> = {
  history: ({ label }) => ENDS.history(label),
  ended: ({ label }) => ENDS.loginEnded(label),
  changed: ({ label }) => ENDS.changed(label),
  held: ({ label }) => ENDS.heldBack(label),
  live: ({ label }) => ENDS.live(label),
  not_split: secondAccount,
};

/** Why a finished sign-in is not kept: a live login of the name stays, one another keeps is theirs. */
export const notKept = (
  network: Network,
  kept:
    | { readonly holder: string; readonly why: "same_login" }
    | { readonly why: keyof typeof NOT_KEPT }
): string => {
  if (kept.why === "same_login") {
    return sameLogin(network, kept.holder);
  }
  return kept.why === "live"
    ? otherLogin(network)
    : NOT_KEPT[kept.why](network);
};
