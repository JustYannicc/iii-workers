// The line of a call that can name any number of people. Where they do not all fit, the person reads
// how many there are of each kind, at which domains most of them are, and everything else the call
// does; the call runs only once they were shown all of it.
import {
  addressList,
  approvalLine,
  asAddresses,
  bareAddress,
  count,
  elseTotals,
  isOddAddress,
  joined,
  line,
  mayGo,
  named,
  nothing,
  own,
  shorter,
} from "person-approval/line";
import type { ElseTotals, Said } from "person-approval/line";

/**
 * How the address of a room or a thing ends, as Google's help shows one
 * (https://support.google.com/a/answer/6326205). It is booked as a guest is invited, but nobody from
 * elsewhere. One with any other address counts as a guest.
 */
const ROOM = "@resource.calendar.google.com";
const isRoom = (email: string) => email.toLowerCase().endsWith(ROOM);
const isPerson = (email: string) => !isRoom(email);

const domainOf = (email: string) =>
  email.slice(email.lastIndexOf("@") + 1).toLowerCase();

/** Whom a call names, by what it does to them. */
export interface Everyone {
  readonly invited: readonly string[];
  readonly invitedAsOptional: readonly string[];
  readonly madeOptional?: readonly string[];
  readonly madeRequired?: readonly string[];
  readonly takenOff?: readonly string[];
}

/** How many are at each domain, most first. */
const domainsOf = (emails: readonly string[]) =>
  [...Map.groupBy(emails, domainOf)]
    .map(([domain, those]) => ({ domain, many: those.length }))
    .toSorted(
      (one, other) =>
        other.many - one.many || (one.domain < other.domain ? -1 : 1)
    );

/** The domains most of them are at: the largest, and the next where it is at least half of it. */
const mostAt = (emails: readonly string[]) => {
  const domains = domainsOf(emails);
  const [most, next] = domains;
  return next !== undefined && most !== undefined && next.many * 2 >= most.many
    ? [most, next]
    : domains.slice(0, 1);
};

/** The people of each kind a call names, those it takes something from first. */
const kindsOf = (everyone: Everyone) =>
  [
    { emails: everyone.takenOff ?? [], kind: own("TAKEN OFF") },
    {
      emails: [...everyone.invited, ...everyone.invitedAsOptional],
      kind: own("invited"),
    },
    { emails: everyone.madeOptional ?? [], kind: own("made optional") },
    { emails: everyone.madeRequired ?? [], kind: own("made required") },
  ].flatMap(({ emails, kind }) => {
    const people = emails.filter(isPerson);
    return people.length === 0 ? [] : [{ emails: people, kind }];
  });

/**
 * The domains the line names: those of most, or, where a call does several things, the one that most
 * of the invited are at, so that each kind can be held against it.
 */
const namedDomains = (everyone: Everyone) => {
  const kinds = kindsOf(everyone);
  const invited = [...everyone.invited, ...everyone.invitedAsOptional].filter(
    isPerson
  );
  const all = kinds.flatMap(({ emails }) => emails);
  const most = mostAt(invited.length > 0 ? invited : all);
  return kinds.length > 1 ? most.slice(0, 1) : most;
};

const isElsewhereOf = (everyone: Everyone) => {
  const counted = new Set(namedDomains(everyone).map(({ domain }) => domain));
  return (email: string) => isPerson(email) && !counted.has(domainOf(email));
};

/**
 * Where those a call names are, so somebody from elsewhere shows among many: `38 at example.com, 3
 * elsewhere. `. Where it does several things it says of which kind they are: `NOT at example.com: 3 TAKEN
 * OFF. `, since what is said of the invited would be read of the others too. The call does not say
 * which domain is the person's own, so neither does the line.
 */
const whereSaid = (everyone: Everyone) => {
  const kinds = kindsOf(everyone);
  const all = kinds.flatMap(({ emails }) => emails);
  const most = namedDomains(everyone);
  const [home] = most;
  if (home === undefined) {
    return nothing;
  }
  const at = bareAddress(home.domain);
  const isElsewhere = isElsewhereOf(everyone);
  const elsewhere = kinds.flatMap(({ emails, kind }) => {
    const many = emails.filter(isElsewhere).length;
    return many === 0 ? [] : [{ kind, many }];
  });
  if (elsewhere.length === 0 && most.length === 1) {
    const hasRooms = Object.values(everyone).flat().some(isRoom);
    return line`All${hasRooms ? own(" guests") : nothing} at ${at}. `;
  }
  if (kinds.length === 1) {
    const others = all.filter(isElsewhere).length;
    const many = line`${shorter(own("They are at "), own("At "))}${count(domainsOf(all).length, "domain")}. `;
    if (others * 2 > all.length) {
      return many;
    }
    const split = line`${joined(
      most.map((each) => line`${each.many} at ${bareAddress(each.domain)}`)
    )}${others === 0 ? nothing : line`, ${others} elsewhere`}. `;
    // Where no domain has most of them, that there are several says it in the end.
    return home.many * 2 > all.length ? split : mayGo(2, split, many);
  }
  return line`NOT at ${at}: ${joined(
    elsewhere.map(({ kind, many }) => line`${many} ${kind}`)
  )}. `;
};

type Done =
  | "TAKEN OFF"
  | "invited"
  | "invited as optional"
  | "made optional"
  | "made required"
  | "more optional";
/** People by what is done to them, the same words for one and for many. */
const those = (
  emails: readonly string[],
  done: Done,
  isFirst: (email: string) => boolean
) => asAddresses(named(emails, done, done, isFirst));

/**
 * The same, in few words where an address with something odd about it takes the room: somebody to look at
 * comes before where all the others are.
 */
const whereOf = (everyone: Everyone) => {
  const people = kindsOf(everyone).flatMap(({ emails }) => emails);
  const where = whereSaid(everyone);
  if (!people.some(isOddAddress)) {
    return where;
  }
  // An odd one is named beside this, or counted.
  const isElsewhere = isElsewhereOf(everyone);
  const others = people.filter(
    (email) => isElsewhere(email) && !isOddAddress(email)
  ).length;
  return mayGo(2, where, others === 0 ? nothing : line`${others} elsewhere. `);
};

/** How many there are of each kind; those from elsewhere are the first to be named. */
const partsOf = (everyone: Everyone) => {
  const {
    invited,
    invitedAsOptional,
    madeOptional = [],
    madeRequired = [],
    takenOff = [],
  } = everyone;
  const isElsewhere = isElsewhereOf(everyone);
  const optional = invitedAsOptional.filter(isPerson);
  return [
    those(takenOff.filter(isPerson), "TAKEN OFF", isElsewhere),
    named(takenOff.filter(isRoom), "room TAKEN OFF", "rooms TAKEN OFF"),
    those(invited.filter(isPerson), "invited", isElsewhere),
    // Said beside the others, so that nobody takes them for some of those: `40 invited, 1 more optional`.
    invited.some(isPerson)
      ? those(optional, "more optional", isElsewhere)
      : those(optional, "invited as optional", isElsewhere),
    named([...invited, ...invitedAsOptional].filter(isRoom), "room"),
    those(madeOptional.filter(isPerson), "made optional", isElsewhere),
    those(madeRequired.filter(isPerson), "made required", isElsewhere),
    named(
      [...madeOptional, ...madeRequired].filter(isRoom),
      "room made optional or required",
      "rooms made optional or required"
    ),
  ];
};

/** People with what is done to them before the first: `invite "a@example.com", "b@example.com"`. */
export const group = (what: Said, emails: readonly string[]) =>
  emails.length === 0 ? undefined : line`${what}${addressList(emails)}`;

export const orCounted = (
  /** The line with these people in it, or without any where they are counted beside it. */
  says: (people: Said | undefined) => Said,
  {
    account,
    everyone,
    people,
  }: {
    readonly account: string | undefined;
    readonly everyone: Everyone;
    readonly people: Said | undefined;
  }
): ElseTotals =>
  elseTotals(approvalLine(says(people), { account }), {
    actsFor: { account },
    always: line`${whereOf(everyone)}${says(undefined)}`,
    parts: partsOf(everyone),
  });
