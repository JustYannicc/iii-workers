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

/** An account as the list at the top of the page needs it. */
export interface EndsAccount {
  /** Its stored name, such as main. */
  readonly account: string;
  readonly ends?: AccountEnd | undefined;
  readonly how: RenewKind;
  /** The person gave it its name. */
  readonly named: boolean;
  /** It stopped working and only its person can renew it. */
  readonly needsPerson: boolean;
  readonly service: string;
  readonly serviceName: string;
  /** A sign-in of it is open right now. */
  readonly signingIn?: boolean | undefined;
  /** What its row calls it. */
  readonly title: string;
}

/** One line of that list: who, then what it needs. */
export interface EndsLine {
  readonly account: EndsAccount;
  /** The words on its button; none when opening its app is what keeps it. */
  readonly button?: string;
  readonly text: string;
  readonly who: string;
}

const NEEDS: Readonly<Record<RenewKind, string>> = {
  key: " needs a new key.",
  link: " needs you to link it again.",
  sign_in: " needs you to sign in again.",
};

const lineOf = (account: EndsAccount, who: string, now: Date): EndsLine => {
  const { ends, how, needsPerson, serviceName } = account;
  const button = renewWords(how);
  if (needsPerson || ends === undefined) {
    return { account, button, text: NEEDS[how], who };
  }
  const line = endsLine(ends, serviceName, now);
  const inside = `${line.charAt(0).toLowerCase()}${line.slice(1)}`;
  return ends.open_app === true
    ? { account, text: `: ${inside}`, who }
    : { account, button, text: ` ${inside}`, who };
};

/**
 * What the person has to do soon, of every account on the page: the ones that stopped working
 * first, then the ones that end, the earliest first. An account is named beside its service when
 * the service has several, or the person named it.
 */
export const endsLines = (
  accounts: readonly EndsAccount[],
  now = new Date()
): readonly EndsLine[] => {
  const perService = new Map<string, number>();
  for (const { service } of accounts) {
    perService.set(service, (perService.get(service) ?? 0) + 1);
  }
  const due = ({ ends, needsPerson }: EndsAccount) =>
    needsPerson || ends === undefined ? 0 : Date.parse(ends.at);
  return accounts
    .filter(
      ({ ends, needsPerson, signingIn }) =>
        signingIn !== true && (needsPerson || ends?.soon === true)
    )
    .toSorted(
      (one, other) =>
        due(one) - due(other) ||
        one.serviceName.localeCompare(other.serviceName) ||
        one.title.localeCompare(other.title)
    )
    .map((account) => {
      const { named, service, serviceName, title } = account;
      const several = (perService.get(service) ?? 0) > 1;
      const who =
        (named || several) && title !== serviceName
          ? `${serviceName} (${title})`
          : serviceName;
      return lineOf(account, who, now);
    });
};
