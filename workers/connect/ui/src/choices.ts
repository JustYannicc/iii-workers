// What the checklist of a suite's services starts with, and the sign-in its ticks amount to: plain
// functions of the rows, so the rules are tested without drawing them. Everything the suite offers
// is ticked, but what the person left out before, a service whose description says why it is not,
// and what any worker can add: one that would send the account's access outside the provider, and one
// from a worker the suite is not of.
import type {
  AccountRow,
  Action,
  Mutable,
  ServiceChoice,
  SignInInput,
  SuiteRow,
} from "./suites.ts";

/** The services a person can tick or untick for an account: those not already on. */
const open = (suite: SuiteRow, row?: AccountRow): readonly ServiceChoice[] =>
  (suite.choices ?? []).filter(
    ({ id }) => row?.choice?.on.includes(id) !== true
  );

/** Whether a service starts ticked while the person has said nothing of it. */
const byDefault = ({
  addedBy,
  sendsTo,
  untickedBecause,
}: ServiceChoice): boolean =>
  addedBy === undefined &&
  sendsTo === undefined &&
  untickedBecause === undefined;

/** What the checklist has ticked when it opens, services already on aside. */
export const startsTicked = (
  suite: SuiteRow,
  row?: AccountRow
): ReadonlySet<string> =>
  new Set(
    open(suite, row)
      .filter(
        (service) =>
          byDefault(service) &&
          row?.choice?.leftOut.includes(service.id) !== true &&
          row?.choice?.cannot.includes(service.id) !== true
      )
      .map(({ id }) => id)
  );

/** A sign-in that asked for several services, kept so that trying again starts from its ticks. */
export const askedSeveral = (
  action: Action | undefined
): SignInInput | undefined =>
  (action?.input.services?.length ?? 0) > 1 ? action?.input : undefined;

/** The asked-for services only some accounts can use: the likely reason for a refusal. */
export const likelyRefused = (
  suite: SuiteRow,
  asked: SignInInput
): readonly ServiceChoice[] =>
  (suite.choices ?? []).filter(
    ({ id, limitedTo }) =>
      limitedTo !== undefined && asked.services?.includes(id) === true
  );

/**
 * What the checklist starts with when it is opened again after a sign-in that came to nothing: the
 * ticks of that sign-in, for its account alone, and only while none of them is on.
 */
export const ticksAgain = (
  asked: SignInInput | undefined,
  account?: string,
  row?: AccountRow
): ReadonlySet<string> | undefined => {
  const services = asked?.services ?? [];
  return services.length === 0 ||
    asked?.account !== account ||
    services.some((id) => row?.choice?.on.includes(id) === true)
    ? undefined
    : new Set(services);
};

/** The services an account lacks that nobody left out: what its one button adds. */
export const missingFrom = (
  suite: SuiteRow,
  row: AccountRow
): readonly ServiceChoice[] => {
  // A row that cannot sign in now offers nothing to turn on.
  const offered = new Set(row.turnOn.map(({ service }) => service));
  const ticked = startsTicked(suite, row);
  return open(suite, row).filter(({ id }) => offered.has(id) && ticked.has(id));
};

/**
 * What the account leaves out: what the person unticked, or left unticked after leaving it out
 * before or after the provider withheld it, and what was left out before and is not in the list
 * now, such as a service whose worker is stopped. One that starts unticked and stayed so is no
 * choice of theirs: it is ticked once its description no longer says why not.
 */
export const leftOutOf = (
  suite: SuiteRow,
  ticked: ReadonlySet<string>,
  row?: AccountRow
): readonly string[] => {
  const { leftOut = [], on = [] } = row?.choice ?? {};
  const listed = new Set((suite.choices ?? []).map(({ id }) => id));
  return [
    ...open(suite, row)
      .filter(
        (service) =>
          !ticked.has(service.id) &&
          (byDefault(service) ||
            leftOut.includes(service.id) ||
            row?.choice?.withheld.includes(service.id) === true)
      )
      .map(({ id }) => id),
    // One that is on is not left out, though the account may still say so.
    ...leftOut.filter((id) => !listed.has(id) && !on.includes(id)),
  ];
};

/**
 * What belongs to the account and is asked for again though it is on: it covers the tools of the
 * services that were on when it was made, and one of these has tools as well.
 */
const partAskedToo = (
  suite: SuiteRow,
  asked: readonly ServiceChoice[],
  row: AccountRow | undefined
): readonly string[] =>
  asked.some(({ agentTools }) => agentTools === true)
    ? (suite.choices ?? []).flatMap(({ apart, id }) =>
        apart?.ended !== undefined && row?.choice?.on.includes(id) === true
          ? [id]
          : []
      )
    : [];

/** The one sign-in that asks for everything ticked, or none when nothing new is. */
export const chosenInput = (
  suite: SuiteRow,
  ticked: ReadonlySet<string>,
  base: Omit<SignInInput, "service" | "services" | "left_out">,
  row?: AccountRow
): SignInInput | undefined => {
  const asked = open(suite, row).filter(({ id }) => ticked.has(id));
  const services = [
    ...asked.map(({ id }) => id),
    ...partAskedToo(suite, asked, row),
  ];
  // The press begins with the suite's own sign-in, and goes on to those kept apart from it. With
  // nothing new for its own, one that is on names the account, whose sign-in then stays as it is.
  const service = (
    asked.find(({ apart }) => apart === undefined) ??
    (suite.choices ?? []).find(
      ({ apart, id }) =>
        apart === undefined &&
        services.length > 0 &&
        row?.choice?.on.includes(id) === true
    ) ??
    asked[0]
  )?.id;
  if (service === undefined) {
    return undefined;
  }
  const input: Mutable<SignInInput> = {
    ...base,
    left_out: [...leftOutOf(suite, ticked, row)],
    service,
    services,
  };
  return input;
};

/** The most names a sentence lists: past it, the first ones and how many more. */
const MOST_NAMED = 4;

/** Names as a sentence has them: Drive, or Drive and Docs, or Drive, Docs, Sheets and 5 more. */
export const namesIn = (names: readonly string[]): string => {
  const shown =
    names.length > MOST_NAMED
      ? [
          ...names.slice(0, MOST_NAMED - 1),
          `${names.length - MOST_NAMED + 1} more`,
        ]
      : names;
  return shown.length < 2
    ? shown.join("")
    : `${shown.slice(0, -1).join(", ")} and ${shown.at(-1) ?? ""}`;
};

/**
 * The pages of the provider one press goes through: how many, and those kept apart from the suite's
 * own, each with what it is for and why.
 */
export const pagesOf = (
  suite: SuiteRow,
  asked: SignInInput | undefined,
  /** The account it adds to: one that has to be signed in again gets the suite's own page too. */
  row?: AccountRow
) => {
  const own = (suite.choices ?? []).filter(
    ({ apart: kept, id }) =>
      asked?.services?.includes(id) === true ||
      // Signing in again asks for what belongs to the account too, where that has ended.
      (asked?.again === true &&
        kept?.ended !== undefined &&
        row?.partEnded !== undefined)
  );
  const apart = [
    ...new Map(
      own.flatMap((each) =>
        each.apart === undefined ? [] : [[each.apart.suite, each.apart]]
      )
    ).values(),
  ];
  const first =
    own.some((each) => each.apart === undefined) ||
    (own.length > 0 && (row?.needsPerson === true || asked?.again === true))
      ? 1
      : 0;
  return { apart, count: apart.length + first };
};
