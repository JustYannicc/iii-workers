// What differs between networks, one module each under networks/ (`<network>.ts`), listed in
// index.ts: its row's name, which of its bridge's login flows a sign-in uses, and, where it knows
// better than the defaults, how its bridge's asked fields are drawn, how long what a sign-in shows
// lasts, what its own app does that this backend does not carry, and its ghosts' names. Everything
// else (the sign-in steps, chats, messages, events) is bridgev2's and the same for every network.

import type { BridgeLogin } from "../bridges.ts";
import { DEFAULT_LOGIN } from "../sign-in-words.ts";

/** The operations a network's own app may do that this backend answers with NotSupported. */
export const OPERATIONS = [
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
  "story",
  "typing",
  "update",
] as const;
export type Operation = (typeof OPERATIONS)[number];

/** How connect asks for a field: a password is never shown again; a phone and a code get keyboards. */
export type AskKind = "text" | "password" | "phone" | "code";

export interface NetworkModule {
  /** As the bridge's portals name it in their bridge info, and MESSAGES_BRIDGES_NETWORKS names it. */
  readonly network: string;
  /** The row's name on connect's page, as people know the network: "WhatsApp". */
  readonly label: string;
  /** Advice for the network's own provisioning errors, keyed by errcode. */
  readonly refusals?: ReadonlyMap<string, (label: string) => string>;
  /**
   * Which of the bridge's login flows a sign-in uses: `code` when the person asked for a code to
   * type rather than a QR code. None: the network signs in no such way.
   */
  readonly flow: (
    flows: readonly string[],
    asked: { readonly code: boolean }
  ) => string | undefined;
  /** How an asked field is drawn, by the bridge's field id, where the defaults are not right. */
  readonly fields?: Readonly<
    Record<
      string,
      {
        readonly kind?: AskKind;
        readonly label?: string;
        readonly retryLabel?: (instructions: string) => string | undefined;
      }
    >
  >;
  /** Seconds the first QR code, each one after it, and a code to type stay good. */
  readonly lasts?: {
    readonly first: number;
    readonly next: number;
    readonly code?: number;
  };
  /**
   * The most seconds a sign-in the person stops waits for what is on its way at the bridge (a code
   * the phone may have confirmed, an answer just sent) before its login is stopped there. For a
   * network whose bridge, stopped in that moment, forgets the session without ending it at the
   * network. None: the login is stopped at once.
   */
  readonly answersFirst?: number;
  /** What the network's own app does among the operations this backend does not carry. */
  readonly has?: ReadonlySet<Operation>;
  /** The Matrix localpart of a login's own ghost; `<network>_<login>` unless said. */
  readonly ghost?: (login: string) => string;
  /**
   * Whom a direct chat is with, by the id its bridge gives the chat: the user id of their ghost,
   * where they have one in the room. A bridge can leave them out of it, so the members alone do not
   * tell. `login` is the account's own id, which it gives for a chat with oneself. Undefined for an
   * id this worker cannot read; none: no id tells.
   */
  readonly otherIn?: (channel: string, login: string) => string | undefined;
  /**
   * Whether a ghost can be the login's own under a second id, which its bridge does not name. In a
   * direct chat with somebody else in the room, such a ghost is the login's. None: there is none.
   */
  readonly secondId?: (ghost: string) => boolean;
  /**
   * Whether a ghost in a chat is none of the people who see it: everybody in a channel or a status,
   * whose bridge does not say who follows it, or what stands for the channel itself.
   */
  readonly notAnother?: (channel: string, ghost: string) => boolean;
  /**
   * Whether the network takes several files and a text as one message, of which its bridge makes one
   * here each: deleting or editing one is then deleting or editing all of it.
   */
  readonly sendsAsOne?: boolean;
  /**
   * Refuses a field the bridge asks before it is shown, in plain words, ending the sign-in (its
   * login stopped at the bridge); none: the field is asked.
   */
  readonly refuseField?: (field: AskedByBridge) => string | undefined;
  /**
   * A network whose bridge signs in with a browser's cookies (X): the site this worker registers
   * with web-sessions for it, and where on it the person has signed in. A cookies step opens the
   * bridge's sign-in page in a tab of iii's browser (web-sessions' hand-over), which hands the
   * cookies the bridge names straight to the bridge once the tab reaches `done`.
   */
  readonly browserSignIn?: BrowserSignIn;
  /**
   * What the person calls one of their logins on the network, in "That WhatsApp number is already
   * connected here": "number" for a phone, "account" for a handle. "account" unless said.
   */
  readonly loginNoun?: string;
  /**
   * What became of an account whose login was signed in again under another name, said after
   * "That WhatsApp number is already connected here as work.": by then the bridge has already put
   * the new sign-in's session in place of the old one on that same login (bridgev2's NewLogin
   * reuses a login of the same id; mautrix-go v0.33.0 bridgev2/userlogin.go L195-262), so the
   * account goes on with it. What the person should do about the old one, if anything.
   */
  readonly relinked?: string;
  /** What removing an account does beyond this machine, said before the person agrees. */
  readonly removing?: string;
  /**
   * What connect's row says after a browser sign-in that reached the network's session and did not
   * finish: that it may be left there, and where the person ends it.
   */
  readonly sessionLeft?: string;
  /**
   * The bridge's error codes for an account the network holds back, where a new sign-in does not
   * help.
   */
  readonly heldBack?: ReadonlySet<string>;
  /**
   * What Connect and Messages show for a login. The bridge may give only the id at first,
   * then a name in the profile once the network has connected.
   */
  readonly nameOf?: (login: BridgeLogin) => string | undefined;
}

/** Where a network signs in in a browser, as web-sessions keeps its site. */
export interface BrowserSignIn {
  /** The site's id at web-sessions, the same as connect's row: `messages-bridges-<network>`. */
  readonly site: string;
  /** The origins the sign-in may use; the bridge's sign-in page must be on one. */
  readonly origins: readonly string[];
  /**
   * The page the network shows once the person has signed in, as web-sessions matches it (a path
   * pattern on one of the origins): there the tab's cookies are read and sent.
   */
  readonly done: string;
  /**
   * The site's pages, as web-sessions lists them in the site's description. They fence nothing: the
   * hand-over's tab goes wherever the person takes it, and only `done`, on one of the origins,
   * decides when the cookies are read.
   */
  readonly pages: readonly string[];
  /**
   * How web-sessions tells the site's page is signed in: an element on a page. Required of every
   * site it keeps; this worker runs nothing on the site, so the hand-over never relies on it.
   */
  readonly signedIn: { readonly css: string; readonly path: string };
  /** The cookies its bridge signs in with, all of them needed: what one brought from elsewhere has. */
  readonly cookies: readonly string[];
}

/** A field a bridge's login step asks, as bridgev2 describes it. */
export interface AskedByBridge {
  readonly id: string;
  readonly name?: string;
  readonly type: string;
  readonly options?: readonly string[];
}

/** A network as the shared code uses it: its module, with the defaults filled in. */
export interface Network {
  readonly network: string;
  readonly label: string;
  /** Whether a module describes it; only those get a row on connect's page. */
  readonly described: boolean;
  readonly answersFirst: number;
  readonly refusals: NetworkModule["refusals"];
  readonly flow: NetworkModule["flow"];
  readonly fields: NonNullable<NetworkModule["fields"]>;
  readonly lasts: NonNullable<NetworkModule["lasts"]>;
  readonly has: ReadonlySet<Operation>;
  readonly ghost: (login: string) => string;
  readonly otherIn: NonNullable<NetworkModule["otherIn"]>;
  readonly notAnother: NonNullable<NetworkModule["notAnother"]>;
  readonly secondId: NonNullable<NetworkModule["secondId"]>;
  readonly sendsAsOne: boolean;
  readonly refuseField: (field: AskedByBridge) => string | undefined;
  readonly browserSignIn: BrowserSignIn | undefined;
  readonly removing: string | undefined;
  readonly sessionLeft: string | undefined;
  readonly heldBack: ReadonlySet<string>;
  readonly loginNoun: string;
  readonly relinked: string;
  readonly nameOf: NonNullable<NetworkModule["nameOf"]>;
}

/** Refuses no field. */
const refuseNone = (_field: AskedByBridge): string | undefined => undefined;

/** Reads no chat's id. */
const readsNone = (_channel: string, _login: string): string | undefined =>
  undefined;

/** Who is in a network's chats, as far as its module reads it from their ids, and what a message is. */
const peopleFor = (module: NetworkModule | undefined) => ({
  notAnother: module?.notAnother ?? (() => false),
  otherIn: module?.otherIn ?? readsNone,
  secondId: module?.secondId ?? (() => false),
  sendsAsOne: module?.sendsAsOne ?? false,
});

/** How a network's module speaks of its logins to the person, or the defaults. */
const wordsFor = (module: NetworkModule | undefined) => ({
  loginNoun: module?.loginNoun ?? DEFAULT_LOGIN.loginNoun,
  nameOf: module?.nameOf ?? ((login: BridgeLogin) => login.name),
  relinked: module?.relinked ?? DEFAULT_LOGIN.relinked,
  removing: module?.removing,
  sessionLeft: module?.sessionLeft,
});

/** How long what a network's sign-in shows lasts, and what is on its way when it is stopped. */
const timesFor = (module: NetworkModule | undefined) => ({
  answersFirst: module?.answersFirst ?? 0,
  lasts: module?.lasts ?? { code: 180, first: 30, next: 30 },
});

/**
 * A network with its module's choices, or the defaults: the bridge's first flow, nothing it lacks
 * (every operation is sent to the network's own app), and QR codes good for 30 seconds.
 */
export const resolved = (
  network: string,
  module: NetworkModule | undefined
): Network => ({
  described: module !== undefined,
  refusals: module?.refusals,
  fields: module?.fields ?? {},
  flow: module?.flow ?? ((flows, asked) => (asked.code ? undefined : flows[0])),
  ghost: module?.ghost ?? ((login) => `${network}_${login}`),
  has: module?.has ?? new Set(OPERATIONS),
  heldBack: module?.heldBack ?? new Set(),
  label: module?.label ?? network,
  network,
  browserSignIn: module?.browserSignIn,
  ...peopleFor(module),
  ...timesFor(module),
  ...wordsFor(module),
  refuseField: module?.refuseField ?? refuseNone,
});
