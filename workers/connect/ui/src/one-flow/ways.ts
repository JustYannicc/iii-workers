// The ways into one service: most have one, some have another beside it, such as a website beside an
// app or a key beside a website. Each keeps its own accounts at connect; here they are one list,
// and a new account starts with the choice between them.
import { saysOldWorks } from "../failure-words.ts";
import { calledIn, noteOf } from "../look.ts";
import type { Mutable, SuiteRow } from "../suites.ts";
import type { Waiting } from "../waiting.ts";
import { MENU } from "./flow.ts";
import { accountsFrom, serviceFrom } from "./from-rows.ts";
import type { Account, Kind, Service, Way } from "./service.ts";
import type { Status } from "./status.ts";
import { freeApps } from "./website.ts";

const ABOUT: Readonly<Record<Kind, string>> = {
  code: "Approve a code",
  key: "Paste a key",
  mcp: "Sign in",
  oauth: "Sign in",
  website: "Sign in on the website",
};

const waysOf = (suites: readonly SuiteRow[]): readonly Way[] =>
  suites.map((suite) => {
    const { id, kind, name } = serviceFrom(suite);
    return { about: ABOUT[kind], id, name };
  });

/** Why this way takes no new account now, though its sign-in works. */
const noNewAccount = (
  { accounts, takes, webOptions }: SuiteRow,
  wait: Waiting | undefined
): string | undefined => {
  if (
    (takes === "web" && wait !== undefined) ||
    accounts.some(({ openSignIn }) => openSignIn !== undefined)
  ) {
    return "A sign-in is already open. Finish it or start it over first.";
  }
  if (freeApps(webOptions)?.length !== 0) {
    return;
  }
  return webOptions?.apps?.length === 0
    ? "Sign in to the app first."
    : "Every account of the app has its website already.";
};

/**
 * A website's choice of the app's account it belongs to, each by what it goes by on the app's row:
 * connect names one after its email, and an option has no room for a cover.
 */
const withAppAccounts = (
  service: Service,
  app: SuiteRow | undefined
): Service => {
  const shownAs = (account: string): string =>
    app?.accounts.some((row) => row.account === account) === true
      ? calledIn(app, { account }).tag
      : "An account that isn't listed yet";
  return service.asks === undefined
    ? service
    : {
        ...service,
        asks: service.asks.map((asked) =>
          asked.name === "app_account" && asked.options !== undefined
            ? {
                ...asked,
                options: asked.options.map((option) => ({
                  ...option,
                  label: shownAs(option.value),
                })),
              }
            : asked
        ),
      };
};

/** What the dialog needs for a new account through this way. */
export const forNew = (
  suite: SuiteRow,
  suites: readonly SuiteRow[],
  wait: Waiting | undefined
): Service => {
  const [app] = suites;
  const service = withAppAccounts(serviceFrom(suite), app);
  const said = service.blocked ?? noNewAccount(suite, wait);
  const offered =
    service.cannotStart === undefined && said !== undefined
      ? { ...service, cannotStart: { said } }
      : service;
  return suites.length > 1 ? { ...offered, ways: waysOf(suites) } : offered;
};

/** Asking the service again about an account's sign-in it had not confirmed, and what it said. */
export interface Asking {
  readonly busy: boolean;
  readonly said?: string | undefined;
}

/** What this page asked of each account of a way, by its id. */
export type AskingOf = (account: string) => Asking | undefined;

/** An account's state with what this page is doing with it, which offers nothing beside that. */
const statusNow = (
  { id, status }: Account,
  wait: Waiting | undefined,
  asking: Asking | undefined
): Status => {
  if (wait?.account === id) {
    const { fix: _fix, ...waits } = status;
    return wait.checking === true && status.state === "needs_sign_in"
      ? { state: "checking" }
      : waits;
  }
  if (asking === undefined || status.fix?.does !== "confirm") {
    return status;
  }
  if (asking.busy) {
    return { state: "checking" };
  }
  return asking.said === undefined ? status : { ...status, said: asking.said };
};

/** The sign-in kept beside an account's own, with what came of asking about it here. */
const keptNow = (
  { checksSignIn, id, kept, status }: Account,
  wait: Waiting | undefined,
  asking: Asking | undefined
): Pick<Account, "kept"> => {
  if (
    // Asked about again by now, here or elsewhere: what was said before waits for that.
    checksSignIn === true ||
    asking === undefined ||
    wait?.account === id ||
    // Its state says it then.
    status.fix?.does === "confirm"
  ) {
    return {};
  }
  if (asking.busy) {
    return kept === undefined ? {} : { kept: { ...kept, checking: true } };
  }
  const { said } = asking;
  if (said === undefined) {
    return {};
  }
  return { kept: kept === undefined ? { said, settled: true } : { said } };
};

/** An account while it is removed: who it is, and nothing to press. */
const asRemoving = ({
  about,
  called,
  id,
  isDefault,
  name,
  nameless,
}: Account): Account => {
  const shown: Mutable<Account> = {
    cannot: MENU,
    id,
    name,
    status: { state: "removing" },
  };
  if (about !== undefined) {
    shown.about = about;
  }
  if (called !== undefined) {
    shown.called = called;
  }
  if (isDefault !== undefined) {
    shown.isDefault = isDefault;
  }
  if (nameless !== undefined) {
    shown.nameless = nameless;
  }
  return shown;
};

/** A way's accounts as the row draws them. */
export const accountsThrough = (
  suite: SuiteRow,
  several: boolean,
  wait: Waiting | undefined,
  askingOf: AskingOf,
  /** The names of those that are being removed now. */
  removing: readonly string[]
): readonly Account[] => {
  const through = several ? { through: serviceFrom(suite) } : {};
  return accountsFrom(suite).map((account) => ({
    ...(removing.includes(account.id)
      ? asRemoving(account)
      : {
          ...account,
          ...keptNow(account, wait, askingOf(account.id)),
          ...(askingOf(account.id)?.busy === true && { checksSignIn: true }),
          status: statusNow(account, wait, askingOf(account.id)),
        }),
    ...through,
  }));
};

/** Whether a problem ends with what an account's line says already. */
const saysAs = (problem: string, note: string | undefined): boolean =>
  note !== undefined && problem.endsWith(note);

/** Whether an account's own line says a problem, beside what can be done about it. */
const saidOnAccount = (suite: SuiteRow, problem: string): boolean =>
  suite.accounts.some(
    (row) =>
      (row.unconfirmed !== undefined && saysAs(problem, noteOf(suite, row))) ||
      // Beside one that is kept its line says it, and by now a session that ended says otherwise.
      ((row.kept !== undefined || row.needsPerson) && saysOldWorks(problem))
  );

/** What a way's last try said, unless one of its accounts says it. */
export const problemLeft = (
  suite: SuiteRow,
  problem: string | null
): string | null =>
  problem === null || saidOnAccount(suite, problem) ? null : problem;
