// What the person gave in the dialog, as what connect is asked: a sign-in or a key, for a new account
// or for one that signs in again. And where that stands, read from what the page knows of it.
import { chosenInput } from "../choices.ts";
import { waitsOnKey, withPasteAgain } from "../declared.ts";
import { NOT_FINISHED } from "../failure-words.ts";
import { NOTHING_TO_RENEW, renews } from "../look.ts";
import { siteGiven, whyNotSite } from "../site.ts";
import { anotherAction } from "../suites.ts";
import type {
  AccountRow,
  Action,
  AppInput,
  KeyInput,
  Mutable,
  SignInInput,
  SuiteRow,
} from "../suites.ts";
import type { Waiting } from "../waiting.ts";
import { ownAppName } from "./app-name.ts";
import { appsForNew, nextFlow } from "./flow.ts";
import type { Flow, Happened } from "./flow.ts";
import { accountsFrom } from "./from-rows.ts";
import { AUTOMATIC, ITS_OWN } from "./service.ts";
import type { Account, App, AppGiven, Given } from "./service.ts";
import { freeApps, websiteHomes } from "./website.ts";

/** What the dialog says once the account it is for is gone. */
const GONE =
  "This account isn't here any more. It may have been removed in another window.";

/** Why what the person gave cannot be used, before anything is sent. */
export const whyNotGiven = (
  suite: SuiteRow,
  row: AccountRow | undefined,
  { asked, turnsOn }: Given
): string | undefined => {
  if (row !== undefined && turnsOn === undefined && !renews(suite, row)) {
    return NOTHING_TO_RENEW;
  }
  return suite.asksSite === undefined || row !== undefined
    ? undefined
    : whyNotSite(
        suite.asksSite,
        (asked.site ?? "").toLowerCase(),
        (asked.region ?? "").toLowerCase()
      )?.message;
};

/** Which website, and for which account of its app; the site's first address needs no naming. */
const websiteFrom = (
  suite: SuiteRow,
  { app_account: appAccount, origin }: Given["asked"]
): Pick<Action, "appAccount" | "origin"> => {
  const website: Mutable<Pick<Action, "appAccount" | "origin">> = {};
  const [first] = websiteHomes(suite.webOptions);
  if (origin !== undefined && origin !== "" && origin !== first) {
    website.origin = origin;
  }
  if (appAccount !== undefined && appAccount !== "") {
    website.appAccount = appAccount;
  }
  return website;
};

const startOf = (suite: SuiteRow, row: AccountRow | undefined): Action => {
  if (row === undefined) {
    // A website that belongs to an app is named by connect, for the app's account.
    return suite.accounts.length === 0 ||
      freeApps(suite.webOptions) !== undefined
      ? suite.connect
      : anotherAction(suite);
  }
  // Starting an open sign-in over ends the one before.
  const again = row.again ?? row.openSignIn?.over;
  if (again !== undefined) {
    return again;
  }
  const site = row.turnOn[0]?.action.input.site;
  const own =
    site === undefined
      ? { account: row.account }
      : { account: row.account, site };
  const [first] = suite.services;
  return first === undefined
    ? suite.connect
    : {
        input: { ...own, service: first.id },
        kind: "sign-in",
      };
};

/** What the sign-in asks for: what the person left ticked, or what the account has, once more. */
const askingFor = (
  suite: SuiteRow,
  row: AccountRow | undefined,
  { leftOut, turnsOn = [] }: Given,
  base: SignInInput
): SignInInput => {
  const [first, ...more] = turnsOn;
  if (row !== undefined && first === undefined) {
    return base;
  }
  // A renewal asks for nothing more than the account has, so adding to one is none.
  const { again: _again, service: _service, ...asking } = base;
  if (suite.choices !== undefined) {
    const ticked =
      row === undefined
        ? suite.choices
            .map(({ id }) => id)
            .filter((id) => !leftOut.includes(id))
        : turnsOn;
    return chosenInput(suite, new Set(ticked), asking, row) ?? base;
  }
  if (first === undefined) {
    return base;
  }
  return more.length === 0
    ? { ...asking, service: first }
    : { ...asking, service: first, services: turnsOn };
};

/** The sign-in to start, asking for everything the person left ticked. */
export const signInFrom = (
  suite: SuiteRow,
  row: AccountRow | undefined,
  given: Given
): Action => {
  if (given.part === true && row?.partEnded !== undefined) {
    return row.partEnded.renew;
  }
  const { input: started, ...rest } = startOf(suite, row);
  const { site, region } = given.asked;
  const base: Mutable<SignInInput> = { ...started };
  if (site !== undefined && site !== "") {
    base.site = site.toLowerCase();
  }
  if (region !== undefined && region !== "") {
    base.region = region.toLowerCase();
  }
  if (
    given.app !== undefined &&
    given.app !== AUTOMATIC &&
    given.app !== ITS_OWN
  ) {
    base.client_ref = given.app;
  }
  // The dialog showed the app and its address beside the button.
  return {
    ...rest,
    ...websiteFrom(suite, given.asked),
    confirmed: true,
    input: askingFor(suite, row, given, base),
  };
};

/** The key to link, on the account it replaces when there is one. */
export const keyFrom = (
  suite: SuiteRow,
  row: AccountRow | undefined,
  { asked, key }: Given
): KeyInput => {
  const input: Mutable<KeyInput> = {};
  if (key !== undefined) {
    input.key = key;
  }
  if (row !== undefined) {
    input.account = row.account;
  }
  if (asked.site !== undefined && asked.site !== "") {
    input.site = siteGiven(suite.keyHere?.keyFrom, asked.site);
  }
  if (asked.user !== undefined && asked.user !== "") {
    input.user = asked.user;
  }
  const fields = suite.keyHere?.fields ?? [];
  if (fields.length > 0) {
    input.fields = Object.fromEntries(
      fields.map(({ name }) => [name, asked[name] ?? ""])
    );
  }
  return input;
};

/** An app's own name, which the page can only stand for. */
const ownNameOf = ({ name, saved = name }: App): string => saved;

/** The first name nobody asks for that no other app of the service has. */
const freeAppName = (service: string, apps: readonly App[]): string => {
  const taken = new Set(apps.map((app) => ownNameOf(app).toLowerCase()));
  const base = ownAppName(service);
  let name = base;
  for (let count = 2; taken.has(name.toLowerCase()); count += 1) {
    name = `${base} ${count}`;
  }
  return name;
};

export const appInputFrom = (
  suite: SuiteRow,
  apps: readonly App[],
  { agents, clientId, makeDefault, name, secret, site }: AppGiven,
  editing: string | undefined
): AppInput => {
  const current = apps.find(({ ref }) => ref === editing);
  const input: Mutable<AppInput> = {
    clientId,
    name:
      name ??
      (current === undefined
        ? freeAppName(suite.name, apps)
        : ownNameOf(current)),
  };
  if (editing !== undefined) {
    input.clientRef = editing;
  }
  if (secret !== "") {
    input.secret = secret;
  }
  if (site !== undefined) {
    input.site = site.toLowerCase();
  }
  if (makeDefault === true) {
    input.makeDefault = true;
  }
  if (agents !== undefined) {
    input.agents =
      agents !== "remove" && agents.secret === ""
        ? { clientId: agents.clientId }
        : agents;
  }
  return input;
};

/** What the page knows of a sign-in the dialog started. */
export interface Standing {
  /** The accounts when it started, by id, and which of them worked. */
  readonly before: ReadonlyMap<string, boolean>;
  /** Whether the dialog says already that it is saved: reading the lists again takes nothing back. */
  readonly kept?: boolean;
  readonly opening: boolean;
  readonly own: string | undefined;
  /** It signs in only what belongs to the account and had ended: the account itself worked all along. */
  readonly part?: boolean;
  readonly problem: string | null;
  /** Whether the lists are being read again, so an account may stand as it did before. */
  readonly reading?: boolean;
  readonly suite: SuiteRow;
  readonly wait: Waiting | undefined;
}

/** The accounts a sign-in starts beside, to tell the one it brings. */
export const accountsNow = (suite: SuiteRow): ReadonlyMap<string, boolean> =>
  new Map(
    accountsFrom(suite).map(({ id, status }) => [
      id,
      status.state === "connected",
    ])
  );

/** What a sign-in that is over came to: its account as the lists show it now. */
export const endedAs = (name: string, mine: Account | undefined): Happened => {
  if (mine === undefined) {
    return { type: "checking" };
  }
  switch (mine.status.state) {
    case "connected": {
      return {
        account: mine.name,
        type: "connected",
        ...(mine.called !== undefined && { called: mine.called }),
        ...(mine.off !== undefined && { off: mine.off }),
      };
    }
    case "error": {
      if (mine.status.saved === true) {
        const { fix, said } = mine.status;
        const page = fix !== undefined && "url" in fix ? fix : undefined;
        return {
          page,
          said,
          type: "kept",
          ...(mine.called !== undefined && { called: mine.called }),
        };
      }
      return {
        said:
          mine.status.refused ??
          mine.status.said ??
          `${name} did not accept it.`,
        type: "stopped",
      };
    }
    case "needs_sign_in": {
      return { said: NOT_FINISHED, type: "stopped" };
    }
    // Its row says nothing of the sign-in while it is removed; then there is no account to look at.
    case "checking":
    case "removing": {
      return { type: "checking" };
    }
    case undefined: {
      // Saved, and nothing can show that it works: its row says the same.
      return { said: mine.status.said, type: "kept" };
    }
    default: {
      return mine.status.state satisfies never;
    }
  }
};

/**
 * Whether what belongs to the account has ended still. The account says it works either way, so only
 * its part being back is the end of a sign-in for that alone.
 */
const stillEnded = (suite: SuiteRow, own: string | undefined): boolean =>
  suite.accounts.find(({ account }) => account === own)?.partEnded !==
  undefined;

/**
 * What happened to it since: nothing yet while its answer is on its way. An ended sign-in is known
 * by its account, never by a sentence: the new one, or the one that signed in again and works.
 */
export const standingOf = ({
  before,
  kept = false,
  opening,
  own,
  part,
  problem,
  reading = false,
  suite,
  wait,
}: Standing): Happened | undefined => {
  if (problem !== null) {
    // A key's field is blank again: what to do next is said with why.
    const said =
      suite.keyHere === undefined || suite.keyHere.labels !== undefined
        ? problem
        : withPasteAgain(problem);
    return { said, type: "refused" };
  }
  if (wait !== undefined) {
    if (wait.checking === true) {
      return { type: "checking" };
    }
    if (wait.code === undefined) {
      return { type: "started" };
    }
    const { code, link, use } = wait.code;
    return { code: { code, link, use }, type: "started" };
  }
  if (opening) {
    return;
  }
  // A key given once makes no account to wait for.
  if (suite.declared?.kind === "one_time") {
    return { type: "kept" };
  }
  if (part === true && stillEnded(suite, own)) {
    return reading
      ? { type: "checking" }
      : { said: NOT_FINISHED, type: "stopped" };
  }
  const accounts = accountsFrom(suite);
  const mine = accounts.find(({ id }) =>
    own === undefined ? !before.has(id) : id === own
  );
  // Until the lists are read again an account stands as it did before.
  return reading && !kept && mine?.status.state !== "connected"
    ? { type: "checking" }
    : endedAs(suite.name, mine);
};

/** The dialog as the person left it: what they pressed last, and what it waits for. */
export interface Open {
  readonly flow: Flow;
  /** The way in it is on, where the service has several. */
  readonly way?: string;
  /** The account that signs in again; none for a new one. */
  readonly own: string | undefined;
  /** For a website: the app's account it is signed in for, when its line was pressed. */
  readonly appAccount?: string;
  /** It adds to what that account may do. */
  readonly adds?: true;
  /** The accounts when the sign-in started; none until it did. */
  readonly before?: ReadonlyMap<string, boolean>;
  /** It says now that the account is saved, though it cannot be used yet. */
  readonly kept?: boolean;
  /** The app being saved: the one edited, or the apps there were before a new one. */
  readonly saving?:
    | { readonly editing: string }
    | { readonly refs: readonly string[] };
  /** It opened on an app's form for want of any app. */
  readonly noApp?: true;
  /**
   * The account a brought sign-in is for, by name, where it has no row to name it: one whose first
   * sign-in is open.
   */
  readonly brings?: string;
  /** The sign-in that failed or is open, in whose place one is brought: its choices go on. */
  readonly inPlaceOf?: Action;
  /** The account a brought one connected, by connect's name for it: the lists say how to call it. */
  readonly landed?: string;
  /** What the sign-in was started with, to open its tab again. */
  readonly given?: Given;
}

/** Whether it signs in only what belongs to the account (Given's `part`). */
const partOf = ({ given }: Open): Pick<Standing, "part"> => ({
  part: given?.part === true,
});

/** The app a save ended with, once the lists have it. */
const savedApp = (
  saving: NonNullable<Open["saving"]>,
  apps: readonly App[]
): App | undefined =>
  apps.find(({ ref }) =>
    "editing" in saving ? ref === saving.editing : !saving.refs.includes(ref)
  );

const withApp = (flow: Flow, { ref, site }: App): Flow =>
  nextFlow(flow, { app: ref, site, type: "saved-app" });

/** The dialog's step now, and whether an app's form waits for its save. */
export interface FlowNow {
  readonly flow: Flow | undefined;
  readonly savingApp: boolean;
}

/** The dialog's step once the account it is for is gone, such as removed in another window. */
export const goneFrom = ({ flow }: Open): FlowNow => ({
  flow: nextFlow(flow, { said: GONE, type: "stopped" }),
  savingApp: false,
});

/** The dialog's step now: what the person last did, and what has happened to it since. */
export const flowNow = ({
  apps,
  open,
  problem,
  reading = false,
  sending,
  suite,
  wait,
}: {
  readonly apps: readonly App[];
  readonly open: Open | undefined;
  readonly problem: string | null;
  readonly reading?: boolean;
  /** Whether what the person gave is still on its way to connect. */
  readonly sending: boolean;
  readonly suite: SuiteRow;
  readonly wait: Waiting | undefined;
}): FlowNow => {
  if (open === undefined) {
    return { flow: undefined, savingApp: false };
  }
  const { before, own, saving } = open;
  const saved = saving === undefined ? undefined : savedApp(saving, apps);
  const flow = saved === undefined ? open.flow : withApp(open.flow, saved);
  if (before !== undefined) {
    // The app's form stays until the app is kept: what was typed is still there if it is refused.
    if (saving !== undefined && saved === undefined && wait === undefined) {
      return problem === null || sending
        ? { flow, savingApp: true }
        : {
            flow: nextFlow(flow, { said: problem, type: "refused" }),
            savingApp: false,
          };
    }
    const stands = standingOf({
      before,
      kept: open.kept ?? false,
      opening: sending,
      own,
      ...partOf(open),
      problem,
      reading,
      suite,
      wait,
    });
    return {
      flow: nextFlow(flow, stands ?? { type: "checking" }),
      savingApp: false,
    };
  }
  if (saving === undefined) {
    // An app given in another tab meanwhile: this form is not needed any more.
    const free =
      open.noApp === true && flow.step.at === "app"
        ? appsForNew(suite, apps)
        : [];
    const given =
      free.find(({ isDefault }) => isDefault === true) ??
      free.find(({ outdated }) => outdated !== true);
    return {
      flow: given === undefined ? flow : withApp(flow, given),
      savingApp: false,
    };
  }
  if (sending) {
    return { flow: open.flow, savingApp: true };
  }
  if (problem !== null) {
    return {
      flow: nextFlow(open.flow, { said: problem, type: "refused" }),
      savingApp: false,
    };
  }
  return { flow, savingApp: saved === undefined };
};

/**
 * The service whose key, kept on the server by somebody else, this sign-in or key would take the
 * place of; none where it takes no place. The dialog says so before the button that does it.
 */
export const replacedBy = (
  suite: SuiteRow,
  row: AccountRow | undefined,
  given: Given
): string | undefined => {
  // A sign-in by code takes no consent, so it replaces no key: nothing says that it does.
  if (suite.declared === undefined || suite.byCode === true) {
    return;
  }
  const { account, service } =
    suite.keyHere === undefined
      ? signInFrom(suite, row, given).input
      : { account: row?.account, service: suite.keyHere.service };
  return waitsOnKey(suite, account, service) ? service : undefined;
};
