// Which services of a suite one sign-in asks for is the person's choice, made on connect's page
// before the provider opens. What they left out is kept on the account, so it is never shown as
// missing, and what the provider did not grant is kept beside it, so the page can say so later.
import { randomUUID } from "node:crypto";

import { Struct } from "effect";
import type { Types } from "effect";

import type { AccountRecord } from "./accounts.ts";
import { apartOf } from "./apart.ts";
import type { Service } from "./contracts.ts";
import { say } from "./said.ts";
import type { Said } from "./said.ts";
import { atSite } from "./sites.ts";

/** What a sign-in asked for, what is on after it, and what the person left out, by service id. */
interface Ended {
  readonly asked: readonly string[];
  readonly on: readonly string[];
  /** Absent when nobody was asked, as at Reconnect: what was left out before stays so. */
  readonly leftOut?: readonly string[] | undefined;
  /** Those of the asked this account cannot use, as the provider said when it signed in. */
  readonly notFor?: readonly string[] | undefined;
  /** Those of the left out that were on until now, on whichever account of the person's. */
  readonly turnedOff?: readonly string[] | undefined;
}

type Choice = Pick<AccountRecord, "left_out" | "not_for_account" | "withheld">;
type KeptChoice = Choice & Pick<AccountRecord, "left_out_marks">;

/**
 * An account's choice after a sign-in. A service asked for and still off was withheld by the
 * provider, whatever was said of it before; one that is on is in neither list.
 */
export const choiceAfter = (
  before: Choice | undefined,
  { asked, leftOut, notFor, on }: Ended
): Choice => {
  const off = (ids: readonly string[]) =>
    [...new Set(ids)].filter((id) => !on.includes(id)).toSorted();
  const left = off(leftOut ?? before?.left_out ?? []).filter(
    (id) => !asked.includes(id)
  );
  // Asked for again, it is judged again; otherwise what was said of the account stands.
  const cannot = off([
    ...(before?.not_for_account ?? []).filter((id) => !asked.includes(id)),
    ...(notFor ?? []),
  ]).filter((id) => !left.includes(id));
  const withheld = off([...(before?.withheld ?? []), ...asked]).filter(
    (id) => !left.includes(id) && !cannot.includes(id)
  );
  const choice: Types.Mutable<Choice> = {};
  if (cannot.length > 0) {
    choice.not_for_account = cannot;
  }
  if (left.length > 0) {
    choice.left_out = left;
  }
  if (withheld.length > 0) {
    choice.withheld = withheld;
  }
  return choice;
};

/**
 * choiceAfter as it is stored: each service left out has a mark of its own, new whenever the person
 * takes it out and kept while it only stays out. So a sign-in tells a choice made after it began
 * from the one before it, though both name the same service. One from before marks has none.
 */
export const keptChoice = (
  before: KeptChoice | undefined,
  ended: Ended
): KeptChoice => {
  const choice = choiceAfter(before, ended);
  const marks = (choice.left_out ?? []).flatMap((id) => {
    const stays =
      before?.left_out?.includes(id) === true &&
      ended.turnedOff?.includes(id) !== true;
    const mark = stays ? before.left_out_marks?.[id] : randomUUID();
    return mark === undefined ? [] : [[id, mark] as const];
  });
  return marks.length === 0
    ? choice
    : { ...choice, left_out_marks: Object.fromEntries(marks) };
};

/**
 * What stays left out of an account that got another key or was signed in by a code, neither of
 * which asks a provider for one service: what one withheld is said no longer.
 */
export const stillLeftOut = (
  before: AccountRecord | undefined,
  on: readonly string[]
): KeptChoice =>
  keptChoice(
    before === undefined
      ? undefined
      : Struct.pick(before, ["left_out", "left_out_marks"]),
    { asked: [], on }
  );

/** An account with its choice as it is after `ended`. */
export const rechosen = (
  record: AccountRecord,
  ended: Ended
): AccountRecord => ({
  ...Struct.omit(record, [
    "left_out",
    "left_out_marks",
    "not_for_account",
    "withheld",
  ]),
  ...keptChoice(record, ended),
});

/** An account that no longer says the provider withheld any of these services. */
export const notWithheld = (
  { withheld = [], ...record }: AccountRecord,
  ids: readonly string[]
): AccountRecord => {
  const still = withheld.filter((id) => !ids.includes(id));
  return still.length === 0 ? record : { ...record, withheld: still };
};

/** An account that no longer says the person left out any of these services. */
export const notLeftOut = (
  {
    left_out: leftOut = [],
    left_out_marks: marks = {},
    ...rest
  }: AccountRecord,
  ids: readonly string[]
): AccountRecord => {
  const record: Types.Mutable<AccountRecord> = rest;
  const still = leftOut.filter((id) => !ids.includes(id));
  const marked = Object.entries(marks).filter(([id]) => !ids.includes(id));
  if (still.length > 0) {
    record.left_out = still;
  }
  if (marked.length > 0) {
    record.left_out_marks = Object.fromEntries(marked);
  }
  return record;
};

/**
 * What the person leaves out now, with what they left out before that nobody registers at the
 * moment: they were not shown it, so they did not change their mind about it.
 */
export const keptOut = (
  before: Choice | undefined,
  given: readonly string[] | undefined,
  registered: readonly string[]
): readonly string[] | undefined =>
  given === undefined
    ? undefined
    : [
        ...given,
        ...(before?.left_out ?? []).filter((id) => !registered.includes(id)),
      ];

/**
 * Hosts a provider serves files from under a domain others can have names in too, so only the
 * exact host counts as the provider's own.
 */
const FILE_HOSTS = new Map([["google.com", ["lh3.googleusercontent.com"]]]);

const hostOf = (address: string | undefined) =>
  address === undefined
    ? undefined
    : URL.parse(address)?.hostname.toLowerCase();

/**
 * The domain a host belongs to: its last two labels, or three where the last two may be a public
 * suffix (com.cn, co.uk). Asking for one label too many only leaves a service unticked.
 */
const domainOf = (host: string) => {
  const labels = host.split(".");
  const [second = "", top = ""] = labels.slice(-2);
  if (labels.length < 2 || /^\d+$/u.test(top)) {
    return host;
  }
  return labels
    .slice(top.length === 2 && second.length <= 3 ? -3 : -2)
    .join(".");
};

/**
 * Where a provider keeps the settings of an app, by the host of the page people sign in on. Connect's
 * own list, whole hosts alone: under a provider's domain anybody may have a page (sites.google.com),
 * and no description adds to it.
 */
const SETTINGS_HOSTS: ReadonlyMap<string, string> = new Map([
  ["accounts.google.com", "console.cloud.google.com"],
]);

/**
 * Whether a page is on the very host a person signs in on, or on the one connect knows that
 * provider's settings on. No other address of the description counts: nobody sees where a token is
 * asked for, so one that signs in at a provider could name a host of its own there.
 */
export const isProvidersPage = (service: Service, page: string): boolean => {
  const { auth } = atSite(service, service.site?.example);
  const url = URL.parse(page);
  const signsInAt =
    auth.type === "oauth2" ? hostOf(auth.authorization_endpoint) : undefined;
  return (
    signsInAt !== undefined &&
    url !== null &&
    url.port === "" &&
    (url.hostname === signsInAt ||
      url.hostname === SETTINGS_HOSTS.get(signsInAt))
  );
};

/**
 * The first host outside the provider's own domains an account's token would be sent to, if there
 * is one. Any worker can add a service to a suite, so the page does not tick such a service by
 * itself and says where the token would go.
 */
export const sendsTo = (
  given: Service,
  /** Whether its suite has other services: one may carry the suite's id and name none itself. */
  shared: boolean
): string | undefined => {
  // Where each account has an address of its own, the example stands for it.
  const { api, auth, identity, suite } = atSite(given, given.site?.example);
  // A service on its own is nobody else's sign-in: its worker describes the provider too.
  if (auth.type !== "oauth2" || (suite === undefined && !shared)) {
    return undefined;
  }
  const own = new Set(
    [auth.issuer, auth.authorization_endpoint, auth.token_endpoint].flatMap(
      (address) => {
        const host = hostOf(address);
        return host === undefined ? [] : [domainOf(host)];
      }
    )
  );
  const files = new Set(
    [...own].flatMap((domain) => FILE_HOSTS.get(domain) ?? [])
  );
  return [
    api.base_url,
    ...(api.media_origins ?? []),
    identity?.url,
    identity?.confirm_url,
  ]
    .flatMap((address) => hostOf(address) ?? [])
    .find((host) => !own.has(domainOf(host)) && !files.has(host));
};

/** Plain words on one line: no dot inside a word, so no address, with a scheme or without. */
const WORDS = /^[A-Za-z0-9][A-Za-z0-9 .,&'()/-]{0,119}$/u;

const isPlain = (words: string): boolean =>
  WORDS.test(words) && !/\S\.\S/u.test(words);

/** The two sentences for a number of things, the number in its place in the second. */
const areBothPlain = ({
  one,
  several,
}: {
  readonly one: string;
  readonly several: string;
}) =>
  isPlain(one) &&
  several.includes("{count}") &&
  // As the person reads it; a second place for the number leaves its braces, which fail.
  isPlain(several.replace("{count}", "2"));

/** What a removal ends, being off, or was left undone: each kind once, in words as plain as the rest. */
const areCostsPlain = (kinds: NonNullable<Service["removal_costs"]>) =>
  new Set(kinds.map(({ id }) => id)).size === kinds.length &&
  kinds.every((kind) =>
    [kind, kind.off, kind.undone].every(
      (words) => words === undefined || areBothPlain(words)
    )
  );

/** Why the words a service is described with cannot be taken, if they cannot. */
export const whyNotWords = (service: Service): Said | undefined => {
  const words = [
    service.about,
    service.limited_to,
    service.known_limit,
    service.lasts?.instead,
    service.ends_early?.because,
    service.ends_early?.fix,
    service.unticked_because,
    service.api.limits === "none" ? undefined : service.api.limits?.published,
  ];
  if (!words.every((each) => each === undefined || isPlain(each))) {
    return say("services.words");
  }
  return areCostsPlain(service.removal_costs ?? [])
    ? undefined
    : say("services.removal-costs");
};

type Words = Pick<
  Service,
  "about" | "known_limit" | "limited_to" | "unticked_because"
>;

/** The words a description says of a service, those given alone. */
export const wordsOf = (service: Words): Words => {
  const words: Types.Mutable<Words> = {};
  if (service.about !== undefined) {
    words.about = service.about;
  }
  if (service.limited_to !== undefined) {
    words.limited_to = service.limited_to;
  }
  if (service.known_limit !== undefined) {
    words.known_limit = service.known_limit;
  }
  if (service.unticked_because !== undefined) {
    words.unticked_because = service.unticked_because;
  }
  return words;
};

interface ChoiceShown extends Words {
  readonly sends_to?: string;
  readonly not_for?: readonly string[];
  readonly apart?: {
    readonly because: string;
    readonly ended?: string;
    readonly name: string;
    readonly with: string;
  };
}

/** What the page's checklist says of a service. */
export const choiceShown = (service: Service, shared: boolean) => {
  const outside = sendsTo(service, shared);
  const words = wordsOf(service);
  const suite = service.suite?.id;
  const apart = suite === undefined ? undefined : apartOf(suite);
  const shown: Types.Mutable<ChoiceShown> = { ...words };
  if (outside !== undefined) {
    shown.sends_to = outside;
  }
  if (service.not_for !== undefined && service.not_for.length > 0) {
    shown.not_for = service.not_for;
  }
  if (apart !== undefined) {
    const { because, name, own, with: other } = apart;
    shown.apart =
      own === undefined
        ? { because, name, with: other }
        : { because, ended: own.ended, name, with: other };
  }
  return shown;
};

/** Whether an account, by the name its provider gives it, is one a service can never work for. */
export const cannotUse = (service: Service, name: string): boolean =>
  service.not_for?.includes(name.split("@").at(-1)?.toLowerCase() ?? "") ===
  true;
