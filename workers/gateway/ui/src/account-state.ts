// One account's state as the page names it, and one chip for a lab's accounts. Read only from
// what gateway::accounts::list says; nothing is checked against the vendor from here.
import type { Account } from "./types.ts";

export type AccountState =
  | { readonly kind: "available" }
  | { readonly kind: "cooling"; readonly until: string }
  | { readonly kind: "off" }
  | { readonly kind: "sign-in" }
  | { readonly kind: "unavailable" };

// The words vendors and the proxy use when a sign-in no longer holds.
const SIGNED_OUT =
  /authentication|unauthori[sz]ed|invalid_grant|invalid[_ ]token|token[^.]{0,20}(?:expired|revoked|invalid)|refresh[_ ]token|re-?authenticate|sign[_ -]?in again|log[_ -]?in again|\b401\b/iu;

/** The vendor no longer accepts the account's sign-in: someone has to sign in again. */
export const needsSignIn = (account: Account) =>
  SIGNED_OUT.test(`${account.status} ${account.lastError ?? ""}`) ||
  account.cooldowns.some((cooldown) => cooldown.httpStatus === 401);

const future = (at: string | undefined, now: number) =>
  at !== undefined && Date.parse(at) > now;

/** When the whole account can serve again, if it is pausing now. */
export const coolingUntil = (account: Account, now: number): string | null => {
  const ends = account.cooldowns
    .filter(
      (cooldown) =>
        cooldown.scope === "credential" && future(cooldown.retryAt, now)
    )
    .map((cooldown) => cooldown.retryAt);
  if (
    !account.available &&
    future(account.nextRetryAt, now) &&
    account.nextRetryAt !== undefined
  ) {
    ends.push(account.nextRetryAt);
  }
  return ends.toSorted((a, b) => Date.parse(b) - Date.parse(a))[0] ?? null;
};

export const accountState = (account: Account, now: number): AccountState => {
  if (!account.enabled) {
    return { kind: "off" };
  }
  if (needsSignIn(account)) {
    return { kind: "sign-in" };
  }
  const until = coolingUntil(account, now);
  if (until !== null) {
    return { kind: "cooling", until };
  }
  return account.available ? { kind: "available" } : { kind: "unavailable" };
};

/** It may take requests now or after a pause: turned on, and its sign-in holds. */
export const isServing = (account: Account) =>
  account.enabled && !needsSignIn(account);

/** Model-scoped pauses still running: one model of the account rests, the others serve. */
export const modelCooldowns = (account: Account, now: number) =>
  account.cooldowns.filter(
    (cooldown) =>
      cooldown.scope !== "credential" && future(cooldown.retryAt, now)
  );

export type Tone = "ok" | "warn" | "muted";

export interface HealthPart {
  readonly text: string;
  readonly tone: Tone;
}

export interface LabHealth {
  /** All of it in one line, for a label: "1 needs sign-in · 2 turned off". */
  readonly text: string;
  /** The worst of the parts. */
  readonly tone: Tone;
  /** One chip each, so a narrow column never has to hold the whole line. */
  readonly parts: readonly HealthPart[];
}

/** "All healthy", or what is wrong and with how many: "1 needs sign-in", "2 turned off". */
export const labHealth = (
  accounts: readonly Account[],
  now: number
): LabHealth => {
  const count = (kind: AccountState["kind"]) =>
    accounts.filter((account) => accountState(account, now).kind === kind)
      .length;
  const signIn = count("sign-in");
  const cooling = count("cooling");
  const unavailable = count("unavailable");
  const off = count("off");
  const candidates: readonly (HealthPart | false)[] = [
    signIn > 0 && {
      text: `${signIn} ${signIn === 1 ? "needs" : "need"} sign-in`,
      tone: "warn",
    },
    cooling > 0 && { text: `${cooling} cooling down`, tone: "warn" },
    unavailable > 0 && { text: `${unavailable} unavailable`, tone: "warn" },
    off > 0 && { text: `${off} turned off`, tone: "muted" },
  ];
  const parts = candidates.filter((part) => part !== false);
  if (parts.length === 0) {
    const healthy: HealthPart = {
      text: accounts.length === 1 ? "Healthy" : "All healthy",
      tone: "ok",
    };
    return { ...healthy, parts: [healthy] };
  }
  return {
    parts,
    text: parts.map((part) => part.text).join(" · "),
    tone: parts.some((part) => part.tone === "warn") ? "warn" : "muted",
  };
};
