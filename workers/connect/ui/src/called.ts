// What an account goes by on the page, worked out once for every kind of service, for its row, a
// label and what the page says. On a console of the person's own that is the name they gave it, else
// its email, else who it is, else its service. On a stream or a shared screen (`live`) no email, login or
// phone number is readable: a stand-in takes the place of a name that is one or was made from one, and
// the details are only drawn covered (one-flow/covered.tsx).
import { isOwnLabel } from "../../src/own-label.ts";
import { isMadeFrom, isPersonal, whatIs } from "./personal.ts";

/** An account as its lists have it. */
export interface Listed {
  /** connect's fixed name for it. */
  readonly id: string;
  /** What it is called: the name the person gave it, else who it is, else its service's. */
  readonly name: string;
  /** Who it is at the service, where its name is another. */
  readonly who?: string | undefined;
  /** For a website that belongs to an app: who the app's accounts are, which can have named it. */
  readonly appNames?: readonly string[] | undefined;
  /** Its email or phone number, where one is known (account-name.ts's emailOf). */
  readonly email?: string | undefined;
  /** Whether the person gave it its name. */
  readonly isGiven?: boolean | undefined;
  readonly fromEmail?: boolean | undefined;
  /** An older MCP account goes back to its typed label when its title comes off. */
  readonly originalLabel?: boolean;
  /** Where nothing names it: what stands in on a console of one's own, its service's name. */
  readonly service?: string | undefined;
  /** Its site, which tells it from another one of the same email. */
  readonly place?: string | undefined;
}

/** What an account goes by while nobody gave it a name: `name` is whatever its service calls it. */
export type OwnName =
  | "original"
  | "email"
  | "name"
  | "phone number"
  | "service";

export interface Called {
  /** What stands readable for it, and tells it from the others of its service. */
  readonly tag: string;
  /** What stands beside it: who else it is; live, its personal details, drawn covered. */
  readonly details: readonly string[];
  /** Live: the tag stands for its name, which is one of these details or was made from one. */
  readonly hidden?: true;
  /**
   * Live: its names that were made from one of them, connect's fixed one among them: covered too.
   * The login itself is covered wherever it appears in a sentence about this account.
   */
  readonly made?: readonly string[];
  /** Live: those of them made from a login, which can be as short as ada: covered as a word alone. */
  readonly words?: readonly string[];
  /** The person gave it this name; what it would go by without. Not said where another does live. */
  readonly given?: OwnName;
  /** The tag is its service's name: alone, or with a number, for the second and later ones. */
  readonly service?: "alone" | "numbered";
}

/** What a service's only account goes by while its name is covered. */
const ALONE = "Account";

const NONE: readonly string[] = [];

const partsOf = ({
  appNames = NONE,
  fromEmail,
  email,
  id,
  name,
  who,
}: Listed) => {
  // Where an email already stands beside the name, there is no need for a second cover for a login.
  const details = [...new Set([name, who, email])].filter(
    (text): text is string =>
      text !== undefined &&
      text !== "" &&
      ((text === who && email === undefined) ||
        text === email ||
        isPersonal(text) ||
        (text === name && fromEmail === true))
  );
  const sources = [...details, ...appNames].filter(isPersonal);
  const fromDetails = [...new Set([id, name])].filter(
    (each) =>
      (fromEmail === true && each === name) ||
      sources.some((detail) => isMadeFrom(each, detail))
  );
  const logins = [who, ...appNames].filter(
    (text): text is string =>
      text !== undefined && text !== "" && !isPersonal(text)
  );
  const words = [
    ...new Set([
      ...(who !== undefined && logins.includes(who) ? [who] : []),
      ...[id, name].filter(
        (each) =>
          !isOwnLabel(each) &&
          !fromDetails.includes(each) &&
          logins.some((login) => isMadeFrom(each, login))
      ),
    ]),
  ];
  const made = [...fromDetails, ...words];
  return {
    details,
    isHidden: details.includes(name) || made.includes(name),
    // The longer first: it can hold the other.
    made: made.toSorted((a, b) => b.length - a.length),
    words,
  };
};

/** What it goes by while nobody gave it a name; none where only the name it has is known. */
const ownNameOf = ({
  email,
  isGiven,
  name,
  service,
  who,
}: Listed): string | undefined =>
  email ??
  who ??
  (isGiven === true || service !== undefined ? undefined : name);

const kindOf = (own: string | undefined): OwnName =>
  own === undefined ? "service" : whatIs(own);

/** What it would go by without the name the person gave it, where it has one that shows. */
const givenOf = (listed: Listed, isShown: boolean): Pick<Called, "given"> =>
  listed.isGiven === true && (isShown || listed.originalLabel === true)
    ? {
        given:
          listed.originalLabel === true
            ? "original"
            : kindOf(ownNameOf(listed)),
      }
    : {};

/** On a stream or a shared screen. One whose name is covered is numbered past those of the others. */
const amongLive = (listed: readonly Listed[]): ReadonlyMap<string, Called> => {
  const all = listed.map((each) => ({ ...partsOf(each), listed: each }));
  const taken = new Set(
    all.flatMap(({ isHidden, listed: { name } }) => (isHidden ? [] : [name]))
  );
  // The one called Account alone is the first.
  let number = taken.has(ALONE) ? 1 : 0;
  const next = (): string => {
    if (all.length === 1) {
      return ALONE;
    }
    do {
      number += 1;
    } while (taken.has(`${ALONE} ${number}`));
    return `${ALONE} ${number}`;
  };
  return new Map(
    all.map(({ details, isHidden, listed: each, made, words }) => [
      each.id,
      {
        details,
        tag: isHidden ? next() : each.name,
        ...(isHidden && { hidden: true as const }),
        ...(made.length > 0 && { made }),
        ...(words.length > 0 && { words }),
        ...givenOf(each, !isHidden),
      },
    ])
  );
};

/** On a console of one's own: its name before it is told from another that reads the same. */
const openOf = (listed: Listed) => {
  const { email, isGiven, name, service, who } = listed;
  const own = ownNameOf(listed);
  // An email typed in Rename becomes ada-example-com: that is the email again, not a name.
  const isEmail = [email, who].some(
    (each) =>
      each !== undefined &&
      isPersonal(each) &&
      (name === each || isMadeFrom(name, each))
  );
  const isShown = isGiven === true && !isEmail;
  const base = isShown ? name : (own ?? service ?? name);
  return {
    base,
    details: [...new Set([email, who])].flatMap((each) =>
      each === undefined || each === base ? [] : [each]
    ),
    isService: !isShown && own === undefined && service !== undefined,
    listed,
    ...givenOf(listed, isShown),
  };
};

const amongOpen = (listed: readonly Listed[]): ReadonlyMap<string, Called> => {
  const all = listed.map(openOf);
  const alike = Map.groupBy(all, ({ base }) => base);
  const placed = all.map((each) => {
    const { place } = each.listed;
    return {
      ...each,
      name:
        !each.isService &&
        place !== undefined &&
        (alike.get(each.base)?.length ?? 0) > 1
          ? `${each.base} at ${place}`
          : each.base,
    };
  });
  const taken = new Set(
    placed.flatMap(({ isService, name }) => (isService ? [] : [name]))
  );
  const used = new Set<string>();
  /** The first keeps the name, a later one that reads the same gets a number no other has. */
  const numbered = (name: string, isService: boolean, number = 1): string => {
    const free = number === 1 ? name : `${name} ${number}`;
    const isTaken = taken.has(free) && (isService || number > 1);
    if (used.has(free) || isTaken) {
      return numbered(name, isService, number + 1);
    }
    used.add(free);
    return free;
  };
  return new Map(
    placed.map(({ details, given, isService, listed: { id }, name }) => {
      const tag = numbered(name, isService);
      const service = tag === name ? ("alone" as const) : ("numbered" as const);
      return [
        id,
        {
          details,
          tag,
          ...(given !== undefined && { given }),
          ...(isService && { service }),
        },
      ];
    })
  );
};

/**
 * What each account of a service goes by. `listed`: all of them, in the order they were connected,
 * in which those that need a number get theirs. `live`: on a stream or a shared screen.
 */
export const calledAmong = (
  listed: readonly Listed[],
  live: boolean
): ReadonlyMap<string, Called> =>
  live ? amongLive(listed) : amongOpen(listed);

/**
 * Where an account stands among its service's by connect's own name for it (main, main-2), for a
 * list that doesn't say when each was connected.
 */
export const labelNumber = (label: string): number =>
  isOwnLabel(label) ? Number(/\d+$/u.exec(label)?.[0] ?? 1) : 1;

/** For the row: kept only where there is more to it than its tag. */
export const withCalled = (called: Called): { readonly called?: Called } =>
  called.details.length === 0 && called.made === undefined ? {} : { called };

/** One with nothing to say beside it. */
export const openly = (tag: string): Called => ({ details: [], tag });

/**
 * Whether its buttons say the service too, since an account of another one can be called the same:
 * live by its stand-in, else by its email, phone number or its own service's name.
 */
export const isShared = ({ given, hidden, service, tag }: Called): boolean =>
  hidden === true ||
  service !== undefined ||
  (given === undefined && isPersonal(tag));

/** What a sentence begins with: the service and which of its accounts, unless that names it already. */
export const ofService = (service: string, who: string): string =>
  who.startsWith(`${service} `) ? who : `${service}: ${who}`;

/** An account beside its service's name, said once where the account goes by that already. */
export const atService = (tag: string, service: string): string =>
  tag === service || tag.startsWith(`${service} `)
    ? tag
    : `${tag} at ${service}`;

/**
 * How the page's messages name it: `alone` where its tag says nothing the message doesn't, for a
 * service's only account whose name is covered and for one that goes by its service's name.
 */
export const aloud = (
  { hidden, service, tag }: Called,
  alone: string
): string =>
  service === "alone" || (hidden === true && tag === ALONE) ? alone : tag;

/**
 * How a question before something that can't be taken back names it: with what stands beside it,
 * since nobody should have to guess there. `live`: by its tag alone.
 */
export const inQuestion = ({ details, tag }: Called, live: boolean): string =>
  live || details.length === 0 ? tag : `${tag} (${details.join(", ")})`;
