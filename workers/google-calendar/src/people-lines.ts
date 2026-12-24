// The line of a call that can name any number of people. Where they do not all fit, the person reads
// how many there are, at which domains most of them are, and everything else the call does; the call
// runs only once they were shown all of it.
import {
  approvalLine,
  bare,
  elseTotals,
  exactList,
  joined,
  line,
  mayGo,
  named,
  nothing,
} from "person-approval/line";
import type { ElseTotals, Said, Totals } from "person-approval/line";

const domainOf = (email: string) =>
  email.slice(email.lastIndexOf("@") + 1).toLowerCase();

/** The domains most of the invited are at: the largest, and the next where it is at least half of it. */
const mostAt = (invited: readonly string[]) => {
  const domains = [...Map.groupBy(invited, domainOf)]
    .map(([domain, those]) => ({ domain, many: those.length }))
    .toSorted(
      (one, other) =>
        other.many - one.many || (one.domain < other.domain ? -1 : 1)
    );
  const [most, next] = domains;
  return next !== undefined && most !== undefined && next.many * 2 >= most.many
    ? [most, next]
    : domains.slice(0, 1);
};

/** Whether somebody invited is at none of the domains the line names. */
export const isElsewhereOf = (invited: readonly string[]) => {
  const counted = new Set(mostAt(invited).map(({ domain }) => domain));
  return (email: string) => !counted.has(domainOf(email));
};

/**
 * Where those a call invites are, so somebody from elsewhere shows among many: `38 at example.com, 3
 * elsewhere. `. The call does not say which domain is the person's own, so neither does the line.
 */
const whereSaid = (invited: readonly string[]) => {
  const most = mostAt(invited);
  const [only] = most;
  if (only === undefined) {
    return nothing;
  }
  if (only.many === invited.length) {
    // That there is nobody from elsewhere may go, before the title does: the call holds every address.
    return mayGo(1, line`All at ${bare(only.domain)}. `);
  }
  const others = invited.filter(isElsewhereOf(invited)).length;
  const at = joined(
    most.map(({ domain, many }) => line`${many} at ${bare(domain)}`)
  );
  return line`${at}${others === 0 ? nothing : line`, ${others} elsewhere`}. `;
};

/** Optional guests, whose invitation is said once: `41 invited, 1 as optional`. */
export const asOptional = (
  names: readonly string[],
  isAlone: boolean,
  isElsewhere: (email: string) => boolean
) =>
  isAlone
    ? named(names, "invited as optional", "invited as optional", isElsewhere)
    : named(names, "as optional", "as optional", isElsewhere);

/** People with what is done to them before the first: `invite "a@example.com", "b@example.com"`. */
export const group = (what: Said, emails: readonly string[]) =>
  emails.length === 0 ? undefined : line`${what}${exactList(emails)}`;

export const orCounted = (
  /** The line with these people in it, or without any where they are counted beside it. */
  says: (people: Said | undefined) => Said,
  {
    account,
    invited,
    parts,
    people,
  }: {
    readonly account: string | undefined;
    /** Whom Google tells of an event they did not have. */
    readonly invited: readonly string[];
    readonly parts: Totals["parts"];
    readonly people: Said | undefined;
  }
): ElseTotals =>
  elseTotals(approvalLine(says(people), { account }), {
    actsFor: { account },
    always: line`${whereSaid(invited)}${says(undefined)}`,
    parts,
  });
