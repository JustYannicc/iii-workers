// What the page says of an account that ends. Plain data, so its tests need no browser.
import { dayOf } from "./declared.ts";

/** An account's `ends`, as connect answers it. */
export interface AccountEnd {
  readonly at: string;
  readonly latest: boolean;
  readonly open_app?: true | undefined;
  readonly soon: boolean;
}

/** What renews it: another key, the sign-in again, or linking the phone again. */
export type RenewKind = "key" | "sign_in" | "link";

const RENEW: Readonly<Record<RenewKind, string>> = {
  key: "New key",
  link: "Link again",
  sign_in: "Sign in again",
};
export const renewWords = (how: RenewKind): string => RENEW[how];

/** The line under the account's state, while it is time to act. */
export const endsLine = (ends: AccountEnd, name: string, now = new Date()) => {
  const day = dayOf(ends.at, now);
  if (ends.open_app === true) {
    return `Open ${name} on your phone before ${day}, or it unlinks this server.`;
  }
  return `Ends ${ends.latest ? "by" : "on"} ${day}.`;
};

/** The quiet line in the account's menu, when the end is known and far off; none otherwise. */
export const worksUntil = (
  ends: AccountEnd | undefined,
  now = new Date()
): string | undefined =>
  ends === undefined || ends.soon
    ? undefined
    : `Works until ${dayOf(ends.at, now)}${ends.latest ? " at most" : ""}.`;
