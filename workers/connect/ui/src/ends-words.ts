// What the page says of an account that ends. Plain data, so its tests need no browser.
import type { Called } from "./called.ts";
import { dayOf } from "./declared.ts";

/** An account's `ends`, as connect answers it. */
export interface AccountEnd {
  readonly at: string;
  readonly latest: boolean;
  /** A new sign-in or key of the same kind ends that day too: nothing to press. */
  readonly final?: true | undefined;
  readonly open_app?: true | undefined;
  readonly soon: boolean;
  /** With final: what the service takes from then on. */
  readonly instead?: string | undefined;
}

/** What renews it: another key, the sign-in again, or linking the phone again. */
export type RenewKind = "key" | "sign_in" | "link";

/** The words on the button that renews it, whatever it takes: one action, one name. */
export const RENEW = "Sign in again";

const DAY = 86_400_000;

/** The day, with the time once less than a day is left. */
const whenOf = (at: string, now: Date) => {
  const day = dayOf(at, now);
  const end = new Date(at);
  return end.getTime() - now.getTime() < DAY
    ? `${day} at ${end.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}`
    : day;
};

/** The line under the account's state, while it is time to act. */
export const endsLine = (ends: AccountEnd, name: string, now = new Date()) => {
  const day = whenOf(ends.at, now);
  if (ends.open_app === true) {
    return `Open ${name} on your phone before ${day}, or it unlinks this server.`;
  }
  if (ends.final === true) {
    return `Ends on ${day}, and so does a new one. ${ends.instead ?? ""}`.trim();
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

/** What an account needs from its person that no new sign-in or key gives it. */
export type Wants =
  | { readonly what: "payment" }
  | {
      /** The APIs of its services, switched off at the provider. */
      readonly what: "apis";
      /** Those services, as one list in words. */
      readonly names: string;
      readonly one: boolean;
      /** The page that switches them on, and the words on the link to it. */
      readonly at?: { readonly button: string; readonly url: string };
    }
  | {
      /** The client secret of the OAuth app it signs in through. */
      readonly what: "secret";
      /** The words on the button that leads to its form, or the service it is given for. */
      readonly give: { readonly button: string } | { readonly on: string };
      /** It works until its sign-in has to be renewed. */
      readonly works?: true;
    }
  | {
      /** A website no account of its app is tied to: its row says what to do instead. */
      readonly what: "untied";
      readonly said: string;
    }
  | {
      /** What belongs to it has ended, while the account itself still works. */
      readonly what: "part";
      readonly said: string;
    };

/** An account as the list at the top of the page needs it. */
export interface EndsAccount {
  /** Its stored name, such as main. */
  readonly account: string;
  readonly ends?: AccountEnd | undefined;
  readonly how: RenewKind;
  /** Its list is not this visit's yet: its button waits for that. */
  readonly locked?: boolean | undefined;
  /** The person gave it its name. */
  readonly named: boolean;
  /** It stopped working and only its person can renew it. */
  readonly needsPerson: boolean;
  readonly service: string;
  readonly serviceName: string;
  /** A sign-in of it is open right now. */
  readonly signingIn?: boolean | undefined;
  /** It is being removed right now. */
  readonly leaving?: boolean | undefined;
  /** What its row calls it, readable. */
  readonly title: string;
  /** What it goes by, where its name is covered: the title stands for that name. */
  readonly covered?: Called | undefined;
  /** Its stored name was made from an email or a phone number, so no line says it. */
  readonly made?: true | undefined;
  readonly wants?: Wants | undefined;
}

/** One line of that list: who, then what it needs. */
export interface EndsLine {
  readonly account: EndsAccount;
  /** The words on its button; none where nothing pressed here helps. */
  readonly button?: string;
  /** Where its button leads, when that is a page of the provider's. */
  readonly url?: string;
  readonly text: string;
  readonly who: string;
  /** What is drawn covered beside who it is. */
  readonly covered?: Called;
}

/** What an account that stopped working needs, after who it is. */
export const NEEDS: Readonly<Record<RenewKind, string>> = {
  key: " needs a new key.",
  link: " needs you to link it again.",
  sign_in: " needs you to sign in again.",
};

const uncapped = (line: string): string =>
  `${line.charAt(0).toLowerCase()}${line.slice(1)}`;

const apisLine = (
  account: EndsAccount,
  { at, names, one }: Extract<Wants, { what: "apis" }>,
  who: string
): EndsLine => {
  const [its, it] = one ? ["its API is", "it"] : ["their APIs are", "them"];
  // A service of its own is named already.
  const work = names === account.serviceName ? "work" : `use ${names}`;
  const text = ` can't ${work} yet: ${its} switched off.`;
  return at === undefined
    ? {
        account,
        text: `${text} Whoever owns its app's project can switch ${it} on.`,
        who,
      }
    : { account, ...at, text, who };
};

const wantsLine = (
  account: EndsAccount,
  wants: Wants,
  who: string
): EndsLine => {
  if (wants.what === "payment") {
    return { account, text: " wants a payment before it works again.", who };
  }
  if (wants.what === "untied") {
    return { account, text: `: ${uncapped(wants.said)}`, who };
  }
  if (wants.what === "apis") {
    return apisLine(account, wants, who);
  }
  if (wants.what === "part") {
    return { account, button: RENEW, text: `: ${uncapped(wants.said)}`, who };
  }
  const { give, works } = wants;
  const needs =
    works === true
      ? " works for now, but needs its app's client secret again."
      : " needs its app's client secret again.";
  return "button" in give
    ? { account, button: give.button, text: needs, who }
    : {
        account,
        text: `${needs} Give it for ${give.on}, under OAuth apps.`,
        who,
      };
};

/** Whether it is time to say its end: a page left open may still hold one that is over. */
const endsSoon = (ends: AccountEnd | undefined, now: Date): boolean =>
  ends?.soon === true && Date.parse(ends.at) > now.getTime();

/** The end of one that lacks something else as well, as a sentence of its own. */
const endsToo = (
  { ends, how, serviceName }: EndsAccount,
  now: Date
): string => {
  if (ends === undefined || !endsSoon(ends, now)) {
    return "";
  }
  const line = endsLine(ends, serviceName, now);
  return ends.open_app === true
    ? ` ${line}`
    : ` Its ${how === "key" ? "key" : "sign-in"} ${uncapped(line)}`;
};

const lineOf = (account: EndsAccount, who: string, now: Date): EndsLine => {
  const { ends, how, needsPerson, serviceName, wants } = account;
  if (wants !== undefined) {
    const line = wantsLine(account, wants, who);
    return wants.what === "apis"
      ? { ...line, text: `${line.text}${endsToo(account, now)}` }
      : line;
  }
  if (needsPerson || ends === undefined) {
    return { account, button: RENEW, text: NEEDS[how], who };
  }
  const inside = uncapped(endsLine(ends, serviceName, now));
  if (ends.open_app === true) {
    return { account, text: `: ${inside}`, who };
  }
  const text = ` ${inside}`;
  return ends.final === true
    ? { account, text, who }
    : { account, button: RENEW, text, who };
};

/** The account beside its service, where that tells more than the service alone. */
const whoIs = (
  { account, covered, made, named, serviceName, title }: EndsAccount,
  others: readonly EndsAccount[]
): string => {
  if (covered !== undefined && others.length === 0) {
    // Its service's only one: "Account" would say nothing.
    return serviceName;
  }
  const alike = others.some((each) => each.title === title);
  if (title === "" || (title === serviceName && !alike)) {
    return serviceName;
  }
  if (alike) {
    const names = [title === serviceName ? [] : title, made ? [] : account];
    const told = names.flat().join(", ");
    return told === "" ? serviceName : `${serviceName} (${told})`;
  }
  if (!named && others.length === 0) {
    return serviceName;
  }
  // A numbered one is called after its service already, such as Spotify 2.
  return title.startsWith(`${serviceName} `)
    ? title
    : `${serviceName} (${title})`;
};

/** One account's line, with its covered name where the line would say that name. */
const drawn = (
  account: EndsAccount,
  accounts: readonly EndsAccount[],
  now: Date
): EndsLine => {
  const others = accounts.filter(
    (each) =>
      each.service === account.service && each.account !== account.account
  );
  const line = lineOf(account, whoIs(account, others), now);
  const { covered, named } = account;
  return covered === undefined ||
    covered.details.length === 0 ||
    (!named && others.length === 0)
    ? line
    : { ...line, covered };
};

/**
 * When it is due: at once where it stopped, next where it works for now, or in part without its APIs,
 * then by the day it ends.
 */
const dueOf = ({ ends, needsPerson, wants }: EndsAccount): number => {
  if (wants !== undefined) {
    const works = wants.what === "secret" && wants.works === true;
    return works || wants.what === "apis" || wants.what === "part" ? 1 : 0;
  }
  return needsPerson || ends === undefined ? 0 : Date.parse(ends.at);
};

/**
 * What the person has to do soon, of every account on the page: the ones that stopped working
 * first, then the ones that end, the earliest first. An account is named beside its service when
 * the service has several, or the person named it.
 */
export const endsLines = (
  accounts: readonly EndsAccount[],
  now = new Date()
): readonly EndsLine[] =>
  accounts
    .filter(
      ({ ends, leaving, needsPerson, signingIn, wants }) =>
        signingIn !== true &&
        leaving !== true &&
        (needsPerson || wants !== undefined || endsSoon(ends, now))
    )
    .toSorted(
      (one, other) =>
        dueOf(one) - dueOf(other) ||
        one.serviceName.localeCompare(other.serviceName) ||
        one.title.localeCompare(other.title)
    )
    .map((account) => drawn(account, accounts, now));
