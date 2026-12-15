// What differs between networks, one module each under networks/ (`<network>.ts`), listed in
// index.ts: its row's name, which of its bridge's login flows a sign-in uses, and, where it knows
// better than the defaults, how its bridge's asked fields are drawn, how long what a sign-in shows
// lasts, what its own app does that this backend does not carry, and its ghosts' names. Everything
// else (the sign-in steps, chats, messages, events) is bridgev2's and the same for every network.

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
    Record<string, { readonly kind?: AskKind; readonly label?: string }>
  >;
  /** Seconds the first QR code, each one after it, and a code to type stay good. */
  readonly lasts?: {
    readonly first: number;
    readonly next: number;
    readonly code: number;
  };
  /** What the network's own app does among the operations this backend does not carry. */
  readonly has?: ReadonlySet<Operation>;
  /** The Matrix localpart of a login's own ghost; `<network>_<login>` unless said. */
  readonly ghost?: (login: string) => string;
  /**
   * Refuses a field the bridge asks before it is shown, in plain words, ending the sign-in (its
   * login stopped at the bridge); none: the field is asked.
   */
  readonly refuseField?: (field: AskedByBridge) => string | undefined;
  /**
   * A network whose bridge signs in with a browser's cookies (X, LinkedIn): the site web-sessions
   * keeps it as. The seam for connect's `{ browser: { site, account } }` step answer and
   * web-sessions' hand-over; until both exist, a cookies step ends the sign-in.
   */
  readonly browserSignIn?: { readonly site: string };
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
  readonly flow: NetworkModule["flow"];
  readonly fields: NonNullable<NetworkModule["fields"]>;
  readonly lasts: NonNullable<NetworkModule["lasts"]>;
  readonly has: ReadonlySet<Operation>;
  readonly ghost: (login: string) => string;
  readonly refuseField: (field: AskedByBridge) => string | undefined;
  readonly browserSignIn: { readonly site: string } | undefined;
}

/** Refuses no field. */
const refuseNone = (_field: AskedByBridge): string | undefined => undefined;

/**
 * A network with its module's choices, or the defaults: the bridge's first flow, nothing it lacks
 * (every operation is sent to the network's own app), and QR codes good for 30 seconds.
 */
export const resolved = (
  network: string,
  module: NetworkModule | undefined
): Network => ({
  described: module !== undefined,
  fields: module?.fields ?? {},
  flow: module?.flow ?? ((flows, asked) => (asked.code ? undefined : flows[0])),
  ghost: module?.ghost ?? ((login) => `${network}_${login}`),
  has: module?.has ?? new Set(OPERATIONS),
  label: module?.label ?? network,
  lasts: module?.lasts ?? { code: 180, first: 30, next: 30 },
  network,
  browserSignIn: module?.browserSignIn,
  refuseField: module?.refuseField ?? refuseNone,
});
