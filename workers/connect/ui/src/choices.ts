// What the checklist of a suite's services starts with, and the sign-in its ticks amount to: plain
// functions of the rows, so the rules are tested without drawing them. Everything the suite offers
// is ticked, but what the person left out before, a service whose description says why it is not,
// and one that would send the account's access outside the provider, which any worker can add.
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
const byDefault = ({ sendsTo, untickedBecause }: ServiceChoice): boolean =>
  sendsTo === undefined && untickedBecause === undefined;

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

/** The same sign-in without some of its services, which the account then leaves out. */
export const without = (
  asked: SignInInput,
  dropped: readonly ServiceChoice[]
): SignInInput | undefined => {
  const gone = dropped.map(({ id }) => id);
  const services = (asked.services ?? []).filter((id) => !gone.includes(id));
  const service = gone.includes(asked.service) ? services[0] : asked.service;
  return services.length === 0 || service === undefined
    ? undefined
    : {
        ...asked,
        left_out: [...(asked.left_out ?? []), ...gone],
        service,
        services,
      };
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
  const listed = new Set((suite.choices ?? []).map(({ id }) => id));
  return [
    ...open(suite, row)
      .filter(
        (service) =>
          !ticked.has(service.id) &&
          (byDefault(service) ||
            row?.choice?.leftOut.includes(service.id) === true ||
            row?.choice?.withheld.includes(service.id) === true)
      )
      .map(({ id }) => id),
    ...(row?.choice?.leftOut ?? []).filter((id) => !listed.has(id)),
  ];
};

/** The one sign-in that asks for everything ticked, or none when nothing new is. */
export const chosenInput = (
  suite: SuiteRow,
  ticked: ReadonlySet<string>,
  base: Omit<SignInInput, "service" | "services" | "left_out">,
  row?: AccountRow
): SignInInput | undefined => {
  const asked = open(suite, row).filter(({ id }) => ticked.has(id));
  const services = asked.map(({ id }) => id);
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

/** What the provider did not grant at the last sign-in, said on the account's row. */
export const withheldLine = (
  suite: SuiteRow,
  row: AccountRow
): string | undefined => {
  const names = (suite.choices ?? [])
    .filter(({ id }) => row.choice?.withheld.includes(id) === true)
    .map(({ name }) => name);
  if (names.length === 0) {
    return undefined;
  }
  const [them, are, they, were] =
    names.length === 1
      ? ["it", "is", "it", "was"]
      : ["them", "are", "they", "were"];
  const off = `${namesIn(names)} ${were} not connected at the last sign-in, so ${they} ${are} off.`;
  // The menu entry is there only while something can be turned on.
  return row.turnOn.length === 0
    ? off
    : `${off} To add ${them}, tick ${them} under Choose services in this account's menu, then tick every box on ${suite.name}'s page. You can also leave ${them} out there.`;
};

/** What the account can never use, said once on its row: nothing went wrong, and nothing is to do. */
export const cannotLine = (
  suite: SuiteRow,
  row: AccountRow
): string | undefined => {
  const names = (suite.choices ?? [])
    .filter(({ id }) => row.choice?.cannot.includes(id) === true)
    .map(({ name }) => name);
  return names.length === 0
    ? undefined
    : `${namesIn(names)} can't be used with this account, so ${names.length === 1 ? "it is" : "they are"} off.`;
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
    ({ id }) => asked?.services?.includes(id) === true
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
    (own.length > 0 && row?.needsPerson === true)
      ? 1
      : 0;
  return { apart, count: apart.length + first };
};

/** What may keep services that are on from working, each limit said once. */
export const limitLines = (
  suite: SuiteRow,
  row: AccountRow
): readonly string[] => {
  const on = (suite.choices ?? []).filter(
    ({ id }) => row.choice?.on.includes(id) === true
  );
  return [...Map.groupBy(on, ({ knownLimit }) => knownLimit)].flatMap(
    ([limit, services]) =>
      limit === undefined
        ? []
        : [
            `${namesIn(services.map(({ name }) => name))} may not work yet. ${limit}.`,
          ]
  );
};

/** What the button that adds the missing services says. */
export const addLabel = (missing: readonly ServiceChoice[]): string =>
  missing.length === 1
    ? `Add ${missing[0]?.name ?? "it"}`
    : `Add all ${missing.length} services`;
