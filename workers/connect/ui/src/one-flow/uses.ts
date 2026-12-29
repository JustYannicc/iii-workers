// What an account may be used for: what each is, what starts ticked, and what is off though nobody
// left it out. The rules themselves are choices.ts's.
import {
  leftOutOf,
  missingFrom,
  namesIn,
  startsTicked,
  ticksAgain,
} from "../choices.ts";
import { anotherLabel } from "../suites.ts";
import type {
  AccountRow,
  Mutable,
  ServiceChoice,
  SignInInput,
  SuiteRow,
} from "../suites.ts";
import type { Use } from "./service.ts";

/** Whose a service is that another worker added to the suite, and what it could use. */
const whoseOf = (
  { name }: SuiteRow,
  { could_use: couldUse, worker }: NonNullable<ServiceChoice["addedBy"]>
): string =>
  `From ${worker === undefined ? "a worker iii can't name" : `the worker ${worker}`}. It could use ${couldUse ?? `this whole ${name} account`} as you`;

const aboutOf = (
  suite: SuiteRow,
  use: ServiceChoice,
  row: AccountRow | undefined
): string | undefined => {
  const { choice } = row ?? {};
  const notes = [
    // First, before anything its worker says of itself.
    use.addedBy === undefined ? undefined : whoseOf(suite, use.addedBy),
    choice?.on.includes(use.id) === true ? "Already on" : undefined,
    choice?.cannot.includes(use.id) === true
      ? "Can't be used with this account"
      : undefined,
    choice?.withheld.includes(use.id) === true
      ? `${suite.name} did not allow it at the last sign-in`
      : undefined,
    use.about,
    use.limitedTo,
    use.knownLimit,
    use.alsoSentBy === undefined
      ? undefined
      : `The ${use.alsoSentBy.length === 1 ? "worker" : "workers"} ${namesIn(use.alsoSentBy)} may use it too`,
    use.untickedBecause,
    use.sendsTo === undefined
      ? undefined
      : `Sends this account's access to ${use.sendsTo}, which is not ${suite.name}'s own address`,
  ].filter((note) => note !== undefined);
  return notes.length === 0 ? undefined : `${notes.join(". ")}.`;
};

/** The ids an account has on now. */
export const onNow = (suite: SuiteRow, row: AccountRow): readonly string[] =>
  row.choice?.on ??
  suite.services
    .filter(({ name }) => row.on.includes(name))
    .map(({ id }) => id);

/** Everything an account may be used for, as its list shows it. */
export const usesFrom = (suite: SuiteRow, row?: AccountRow): readonly Use[] => {
  const on = row === undefined ? [] : onNow(suite, row);
  const offered = row?.turnOn.map(({ service }) => service);
  const all: readonly ServiceChoice[] = suite.choices ?? suite.services;
  const listed = all.filter(
    // What belongs to an account is on its list alone, where it has it or can get it.
    ({ apart, id }) =>
      apart?.ended === undefined ||
      on.includes(id) ||
      offered?.includes(id) === true
  );
  return listed.map((each) => {
    const use: Mutable<Use> = { id: each.id, name: each.name };
    const about = aboutOf(suite, each, row);
    if (about !== undefined) {
      use.about = about;
    }
    if (on.includes(each.id)) {
      use.on = true;
      // Where each is turned on by itself there is no list of what is left out to keep it in.
      if (suite.choices === undefined) {
        use.fixed = "on";
      }
    } else if (offered?.includes(each.id) === false) {
      use.fixed = "off";
    }
    return use;
  });
};

/** Whether a use shows its tick, with these left out. */
export const isTicked = (
  { fixed, id }: Use,
  leftOut: readonly string[]
): boolean => (fixed === undefined ? !leftOut.includes(id) : fixed === "on");

/** The name connect is asked under: the account's own, or the next free one. None for the first. */
export const askedAs = (
  suite: SuiteRow,
  own: string | undefined
): string | undefined =>
  own ?? (suite.accounts.length === 0 ? undefined : anotherLabel(suite));

/**
 * What starts unticked: what is off and was left out before, says why it is not, or can never be
 * used. After a sign-in that came to nothing, what that one did not ask for.
 */
export const untickedFor = (
  suite: SuiteRow,
  row: AccountRow | undefined,
  asked: SignInInput | undefined
): readonly string[] => {
  const ticked =
    ticksAgain(asked, askedAs(suite, row?.account), row) ??
    startsTicked(suite, row);
  const on = row === undefined ? [] : onNow(suite, row);
  return (suite.choices ?? suite.services)
    .map(({ id }) => id)
    .filter((id) => !ticked.has(id) && !on.includes(id));
};

/** What the account then leaves out, or nothing when that is what it leaves out already. */
export const leftOutNow = (
  suite: SuiteRow,
  row: AccountRow,
  unticked: readonly string[]
): readonly string[] | undefined => {
  if (row.choice === undefined) {
    return;
  }
  const { leftOut, on } = row.choice;
  const next = [
    ...leftOutOf(
      suite,
      new Set(
        (suite.choices ?? [])
          .map(({ id }) => id)
          .filter((id) => !unticked.includes(id))
      ),
      row
    ),
    ...on.filter((id) => unticked.includes(id)),
  ];
  // One that is on is not left out, though the account may still say so.
  const before = new Set(leftOut.filter((id) => !on.includes(id)));
  return next.length === before.size && next.every((id) => before.has(id))
    ? undefined
    : next;
};

/** What is off though the person did not leave it out, said on the account's row. */
export const offLine = (
  suite: SuiteRow,
  row: AccountRow
): string | undefined => {
  const missing =
    suite.choices === undefined
      ? row.turnOn
      : suite.choices.filter(
          ({ id }) =>
            row.choice?.withheld.includes(id) === true ||
            missingFrom(suite, row).some((each) => each.id === id)
        );
  return missing.length === 0
    ? undefined
    : `${namesIn(missing.map(({ name }) => name))} ${missing.length === 1 ? "is" : "are"} off.`;
};

/** What is ticked and not there yet. */
export const turnedOn = (
  uses: readonly Use[] | undefined,
  leftOut: readonly string[]
): readonly string[] =>
  (uses ?? []).flatMap(({ fixed, id, on }) =>
    on === true || fixed !== undefined || leftOut.includes(id) ? [] : [id]
  );

/** What the account has and is taken out: it goes off without a trip to the service. */
export const turnedOff = (
  uses: readonly Use[],
  leftOut: readonly string[]
): readonly Use[] =>
  uses.filter(({ id, on }) => on === true && leftOut.includes(id));

/** The sign-ins kept apart that go with this: connect deletes one once nothing it has on is left. */
export const signInsGone = (
  { choice }: AccountRow,
  leftOut: readonly string[]
): readonly string[] =>
  (choice?.apart ?? []).flatMap(({ name, on }) =>
    on.length > 0 && on.every((id) => leftOut.includes(id)) ? [name] : []
  );

/** Whether the account would have nothing left of what it signed in for itself. */
export const nothingOn = (
  suite: SuiteRow,
  uses: readonly Use[],
  leftOut: readonly string[]
): boolean => {
  const apart = new Set(
    (suite.choices ?? []).flatMap(({ apart: kept, id }) =>
      kept === undefined ? [] : [id]
    )
  );
  const own = uses.filter(({ id, on }) => on === true && !apart.has(id));
  return own.length > 0 && own.every(({ id }) => leftOut.includes(id));
};
