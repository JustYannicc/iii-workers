import type { PersonalSpeed } from "../../src/contracts.ts";
// What the page reads and sends, as plain types: the shapes of the gateway's contracts
// (src/contracts.ts, src/accounts-contract.ts). tests/ui-contract.test.ts fails to type-check when
// the two drift apart.

export interface LimitWindow {
  readonly name: string;
  readonly leftPercent?: number;
  readonly usedPercent?: number;
  readonly limitReached?: boolean;
  readonly resetsAt?: string;
  readonly status?: string;
  readonly windowMinutes?: number;
}

export interface Limits {
  readonly observedAt?: string;
  readonly status?: string;
  readonly signals: Readonly<Record<string, string>>;
  readonly windows: readonly LimitWindow[];
}

export interface Cooldown {
  readonly httpStatus?: number;
  readonly model?: string;
  readonly reason: string;
  readonly remainingSeconds: number;
  readonly retryAt: string;
  readonly scope: string;
}

export interface Account {
  readonly available: boolean;
  readonly cooldowns: readonly Cooldown[];
  readonly enabled: boolean;
  readonly email?: string;
  readonly index: string;
  readonly kind: string;
  readonly label: string;
  readonly lastError?: string;
  readonly lastRefreshAt?: string;
  readonly limits: Limits;
  readonly modelLimits: Readonly<Record<string, Limits>>;
  readonly nextRetryAt?: string;
  readonly plan?: string;
  readonly priority?: number;
  readonly status: string;
  readonly subscriptionUntil?: string;
  readonly weight?: number;
}

/** `gateway::accounts::list` */
export interface AccountList {
  readonly weeklyReservePercent?: number;
  readonly speeds?: readonly (typeof PersonalSpeed.Type)[];
  readonly learningSpeed?: readonly string[];
  readonly accounts: readonly Account[];
  readonly instance: string;
  readonly observedAt: string;
}

/** The vendors whose sign-in the proxy runs itself (`gateway::sign-in::start`). */
export const SIGN_IN_PROVIDERS = [
  "claude",
  "codex",
  "xai",
  "antigravity",
  "kimi",
  "devin",
  "meta",
] as const;
export type SignInProvider = (typeof SIGN_IN_PROVIDERS)[number];

export const isSignInProvider = (kind: string): kind is SignInProvider =>
  (SIGN_IN_PROVIDERS as readonly string[]).includes(kind);

// What each call sends: the contracts' input types (tests/ui-contract.test.ts holds them equal).

/** `gateway::accounts::list` */
export interface ListInput {
  readonly instance?: string;
}

/** `gateway::accounts::set-enabled` */
export interface SetEnabledInput {
  readonly enabled: boolean;
  readonly index: string;
  readonly instance?: string;
}

/** `gateway::accounts::remove` */
export interface RemoveInput {
  readonly index: string;
  readonly instance?: string;
}

/** `gateway::sign-in::start` */
export interface SignInStartInput {
  readonly instance?: string;
  readonly provider: SignInProvider;
}

/** `gateway::sign-in::finish` */
export interface SignInFinishInput {
  readonly instance?: string;
  readonly provider: SignInProvider;
  readonly redirectUrl: string;
  readonly state: string;
}

/** `gateway::sign-in::status` and `gateway::sign-in::cancel` */
export interface SignInStateInput {
  readonly instance?: string;
  readonly state: string;
}

/** `gateway::sign-in::start` */
export interface SignInStarted {
  /** device: enter `userCode` at `url`, then only follow the status. Absent means redirect. */
  readonly flow?: "device" | "redirect";
  readonly provider: string;
  readonly state: string;
  readonly url: string;
  readonly userCode?: string;
}

/** `gateway::sign-in::finish` and `gateway::sign-in::status` */
export interface SignInProgress {
  readonly status: "wait" | "ok" | "error";
  readonly error?: string;
}

// The balancer (`gateway::balance::explain`); tests/ui-contract.test.ts holds these to the contract.

export type BalanceMode = "off" | "watch";

export type BalanceReason =
  | "reading"
  | "even"
  | "no-reading"
  | "pinned"
  | "skipped"
  | "off"
  | "unavailable"
  | "cooling"
  | "used-up"
  | "refused"
  | "reserve";

export interface BalanceAccount {
  readonly email?: string;
  readonly index: string;
  readonly label: string;
  readonly left?: number;
  readonly proxyWeight?: number;
  readonly reason: BalanceReason;
  readonly resetsAt?: string;
  readonly share: number;
  readonly until?: string;
  readonly usable: boolean;
  readonly weight: number;
  readonly why: string;
}

export interface BalanceVendor {
  readonly accounts: readonly BalanceAccount[];
  readonly even: boolean;
  readonly kind: string;
  readonly mode: BalanceMode;
  readonly trigger: readonly string[];
  readonly workedOutAt: string;
}

/** Whose shares are written to the proxy, and what was left as somebody else changed it. */
export interface BalanceApplying {
  readonly notes: readonly string[];
  readonly providers: readonly string[];
  readonly unfinished: boolean;
}

/** `gateway::balance::explain` */
export interface BalanceExplain {
  readonly applying?: BalanceApplying;
  readonly issue?: string;
  readonly instance: string;
  readonly vendors: readonly BalanceVendor[];
}
