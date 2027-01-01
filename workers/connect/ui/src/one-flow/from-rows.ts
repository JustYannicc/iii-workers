// What connect says of a service and its accounts, as the data the one flow draws. Every rule here
// asks what a service has or how it signs in, never which one it is.
import { toolLines } from "../account-tools.ts";
import { vaultLine } from "../account-vault.ts";
import { isShared, withCalled } from "../called.ts";
import type { Called } from "../called.ts";
import {
  dayOf,
  declaredAccountLine,
  declaredLines,
  lacksCopy,
  missingLine,
  takesNoKey,
} from "../declared.ts";
import { OLD_WORKS } from "../failure-words.ts";
import {
  NOTHING_TO_RENEW,
  accountTitle,
  calledIn,
  canCheckNow,
  isNameless,
  noteOf,
  renews,
  unprovenLine,
} from "../look.ts";
import { isMadeFrom } from "../personal.ts";
import { givenSite, NOT_TIED } from "../suites.ts";
import type {
  AccountRow,
  AppRedirects,
  GetItRow,
  Mutable,
  OAuthApp,
  SuiteRow,
} from "../suites.ts";
import { statusFrom } from "./account-status.ts";
import { askedAheadOf } from "./ahead.ts";
import { withEnd } from "./ends.ts";
import type {
  Account,
  App,
  Asked,
  KeptSignIn,
  Kind,
  Service,
  Use,
} from "./service.ts";
import type { Status } from "./status.ts";
import { offLine, usesFrom } from "./uses.ts";
import { freeApps, websiteHomes } from "./website.ts";

const kindOf = (suite: SuiteRow): Kind => {
  if (suite.takes === "web") {
    return "website";
  }
  if (suite.takes === "mcp" || suite.takes === "mcp_client") {
    return "mcp";
  }
  if (suite.takes === "key" || suite.keyHere !== undefined) {
    return "key";
  }
  return suite.byCode === true ? "code" : "oauth";
};

/** What the app's form shows, wherever the row keeps it: before the first app or beside others. */
const formOf = (suite: SuiteRow): AppRedirects | undefined =>
  suite.needsApp ?? suite.newApp ?? suite.givenApp;

const askedOf = (
  name: string,
  label: string,
  more: {
    readonly default?: string | undefined;
    readonly example?: string | undefined;
    readonly from?: GetItRow | undefined;
    readonly kind?: Asked["kind"] | undefined;
    readonly only?: true;
    readonly optional?: true;
    readonly options?: Asked["options"] | undefined;
  }
): Asked => {
  const asked: Mutable<Asked> = { label, name };
  if (more.default !== undefined) {
    asked.default = more.default;
  }
  if (more.example !== undefined) {
    asked.example = more.example;
  }
  if (more.from !== undefined) {
    asked.from = more.from;
  }
  if (more.kind !== undefined) {
    asked.kind = more.kind;
  }
  if (more.options !== undefined) {
    asked.options = more.options;
  }
  if (more.only === true) {
    asked.only = true;
  }
  if (more.optional === true) {
    asked.optional = true;
  }
  return asked;
};

/** A choice among known values, the first one picked. */
const pickOf = (
  name: string,
  label: string,
  values: readonly string[]
): Asked =>
  askedOf(name, label, {
    default: values[0],
    only: true,
    options: values.map((value) => ({ label: value, value })),
  });

/** What a website asks: which of its addresses, and which account of its app it belongs to. */
const websiteAsksOf = ({ webOptions }: SuiteRow): readonly Asked[] => {
  const homes = websiteHomes(webOptions);
  const free = freeApps(webOptions) ?? [];
  return [
    ...(homes.length > 1 ? [pickOf("origin", "Website", homes)] : []),
    ...(free.length > 0
      ? [pickOf("app_account", "Account in the app", free)]
      : []),
  ];
};

const asksOf = (
  suite: SuiteRow,
  row: AccountRow | undefined
): readonly Asked[] => {
  const { asksSite, keyHere } = suite;
  const asks: Asked[] = [...websiteAsksOf(suite)];
  if (asksSite !== undefined) {
    asks.push(
      askedOf("site", asksSite.name, {
        default: givenSite(suite),
        example: asksSite.example,
        from: formOf(suite)?.siteFrom,
        kind: asksSite.kind,
        options: asksSite.options,
      })
    );
    if (asksSite.region !== undefined) {
      // An address can say its region itself.
      asks.push(
        askedOf("region", asksSite.region, {
          optional: true,
          options: asksSite.regions,
        })
      );
    }
  } else if (keyHere?.site !== undefined) {
    // Another key for an account goes where the one before went, unless the person says otherwise.
    asks.push(
      askedOf("site", keyHere.site, {
        default: row?.keySite,
        from: keyHere.siteFrom,
        ...(keyHere.siteKind === "label" && {
          example: keyHere.siteExample,
          kind: keyHere.siteKind,
        }),
      })
    );
  }
  const user = keyHere?.labels?.user ?? keyHere?.user;
  if (user !== undefined) {
    // An account has one already, which is not read back.
    asks.push(
      askedOf(
        "user",
        user,
        row === undefined
          ? {}
          : { example: "Leave empty to keep it", optional: true }
      )
    );
  }
  for (const field of keyHere?.fields ?? []) {
    asks.push(
      askedOf(field.name, field.label, {
        default: field.default,
        from: field.from,
      })
    );
  }
  return asks;
};

/**
 * What a row has to say of itself: a key given once, one whose reader or store did not answer, or
 * one saved here before that cannot be used.
 */
const rowNote = (suite: SuiteRow): string | undefined => {
  const { accounts, declared, keyHere, name } = suite;
  if (keyHere?.savedUnusable === true && accounts.length === 0) {
    return `The ${name} key you saved before can't be used here: a key goes only where it was given. Paste it again.`;
  }
  const says =
    declared !== undefined &&
    !takesNoKey(suite) &&
    (declared.owner !== "running" ||
      declared.keptUnknown === true ||
      (declared.kind === "one_time" &&
        (declared.keptElsewhere || declared.givenAt !== undefined)));
  return says ? declaredLines(suite).join(" ") : undefined;
};

/**
 * The apps an account may be signed in through. Connect lists them by the account's name, which one
 * kept apart from it shares: only a single one is known to be its own.
 */
const appsOf = (suite: SuiteRow, { account }: AccountRow) =>
  (suite.clients ?? []).filter(({ accounts }) => accounts.includes(account));

/** The site an account is at, when its sign-in goes to one. */
const siteOf = (row: AccountRow): string | undefined =>
  row.again?.input.site ?? row.turnOn[0]?.action.input.site;

/** What the row says of its OAuth apps: how one is made, and who chooses it. */
const appPartOf = (suite: SuiteRow, kind: Kind): Partial<Service> => {
  const part: Mutable<Partial<Service>> = {};
  if (suite.apart === true) {
    part.appElsewhere = true;
    return part;
  }
  const form = formOf(suite);
  if (form !== undefined) {
    part.redirect = form.redirect;
    if (form.from !== undefined) {
      part.appFrom = form.from;
    }
    if (form.site !== undefined && kind === "oauth") {
      part.appSite = askedOf("site", form.site, {
        example: form.siteExample,
        from: form.siteFrom,
        kind: form.siteKind,
        options: form.siteOptions,
      });
    }
  }
  if (
    kind === "oauth" &&
    (suite.notYet !== undefined ||
      (suite.needsApp === undefined && suite.newApp === undefined))
  ) {
    part.noNewApp = true;
  }
  // With no app missing and none it depends on, the service registers one by itself.
  if (
    (kind === "oauth" || kind === "mcp") &&
    suite.needsApp === undefined &&
    suite.givenApp === undefined
  ) {
    part.automatic = true;
    // An MCP server's app is its client's own: with no form for one, nobody can hand it another.
    if (kind === "mcp" && form === undefined) {
      part.noNewApp = true;
      part.onlyAutomatic = true;
    }
  }
  return part;
};

/** What the row says of its key: where it is made, what it is called, and one saved before. */
const keyPartOf = (
  { keyHere }: SuiteRow,
  row: AccountRow | undefined
): Partial<Service> => {
  const part: Mutable<Partial<Service>> = {};
  if (keyHere?.labels !== undefined) {
    part.keyName = keyHere.labels.key;
  }
  if (keyHere?.saved === true && row === undefined) {
    part.keySaved = true;
  }
  if (keyHere?.keyFrom !== undefined) {
    part.keyFrom = keyHere.keyFrom;
  }
  return part;
};

const blockedOf = ({
  cannotStart,
  notYet,
}: SuiteRow): Service["cannotStart"] => {
  if (notYet !== undefined) {
    return { said: notYet };
  }
  if (cannotStart === undefined) {
    return;
  }
  return cannotStart.checking === true
    ? { checking: true, said: cannotStart.message }
    : { said: cannotStart.message };
};

/** Given once, with an account's first sign-in; a key is given again with what goes with it. */
const GIVEN_ONCE = new Set(["app_account", "region", "site"]);

/** What a sign-in that asks for everything gives iii. */
const rightsOf = ({ actsAsPerson, name }: SuiteRow): string | undefined => {
  if (actsAsPerson === undefined) {
    return;
  }
  return actsAsPerson.deletes_repositories
    ? `iii can then do everything you can on ${name}, deleting repositories included.`
    : `iii can then act as you everywhere on ${name}.`;
};

/**
 * What a sign-in can ask for. It only adds: what is on keeps its tick, since taking it out here
 * would do nothing.
 */
const usesPartOf = (
  suite: SuiteRow,
  row: AccountRow | undefined
): Partial<Service> => {
  const uses = usesFrom(suite, row).map((use): Use =>
    use.on === true ? { ...use, fixed: "on" } : use
  );
  // Where there is no list of what is left out, the menu cannot turn one off either.
  return suite.choices !== undefined && uses.some(({ on }) => on === true)
    ? { offInMenu: true, uses }
    : { uses };
};

/** What it is for beside another service, or what a new account is for where the rest needs none. */
const forWhatOf = (
  { adds, without }: SuiteRow,
  row: AccountRow | undefined
): Partial<Service> => {
  const what: Mutable<Partial<Service>> = {};
  if (adds !== undefined) {
    what.adds = `For ${adds}.`;
  }
  if (without !== undefined && row === undefined) {
    what.onlyFor = without.adds;
  }
  return what;
};

/** The hosts whose cookies make up a sign-in the person can bring, and which request holds it. */
const ownBrowserPartOf = ({
  webOptions,
}: SuiteRow): Pick<Service, "ownBrowser" | "ownLine"> => {
  if (webOptions?.own_hosts === undefined) {
    return {};
  }
  const { own_hosts: ownBrowser, own_line: ownLine } = webOptions;
  return ownLine === undefined ? { ownBrowser } : { ownBrowser, ownLine };
};

/**
 * A service as the dialog asks for it: for a new account, or for `row`, which signs in again for
 * what it has, or to add to it (`adds`).
 */
export const serviceFrom = (
  suite: SuiteRow,
  row?: AccountRow,
  adds = false
): Service => {
  const kind = kindOf(suite);
  const service: Mutable<Service> = {
    id: suite.id,
    kind,
    name: suite.name,
    ...appPartOf(suite, kind),
    ...keyPartOf(suite, row),
  };
  // An account keeps the site its sign-in goes to, once that is known.
  const keepsSite =
    row !== undefined &&
    kind !== "key" &&
    (kind !== "oauth" || siteOf(row) !== undefined);
  const asks = asksOf(suite, row).filter(
    ({ name }) => !(keepsSite && GIVEN_ONCE.has(name))
  );
  if (asks.length > 0) {
    service.asks = asks;
  }
  if (row !== undefined && appsOf(suite, row).length > 1) {
    service.keepsApp = true;
  }
  if (adds || (row === undefined && suite.choices !== undefined)) {
    Object.assign(service, usesPartOf(suite, row));
  }
  if (suite.signInWith !== undefined) {
    service.approver = suite.signInWith;
  }
  if (suite.appPerAccount === true && row === undefined) {
    service.appPerAccount = true;
  }
  Object.assign(service, forWhatOf(suite, row));
  if (suite.checkCosts !== undefined) {
    service.checkCosts = suite.checkCosts;
  }
  const rights = rightsOf(suite);
  if (rights !== undefined) {
    service.rights = rights;
  }
  const blocked = blockedOf(suite);
  if (blocked !== undefined) {
    service.cannotStart = blocked;
  }
  const note = rowNote(suite);
  if (note !== undefined) {
    service.note = note;
  }
  Object.assign(service, ownBrowserPartOf(suite));
  if (takesNoKey(suite)) {
    service.blocked = declaredLines(suite).join(" ");
  }
  return service;
};

const appFrom = (suite: SuiteRow, client: OAuthApp): App => {
  const app: Mutable<App> = {
    accounts: suite.accounts
      .filter(({ account }) => client.accounts.includes(account))
      .map((row) => ({ ...calledIn(suite, row), id: row.account })),
    clientId: client.clientId,
    name: client.standIn ?? client.name,
    redirect: client.redirects.redirect,
    ref: client.ref,
    service: suite.id,
  };
  if (client.hidesClientId === true) {
    app.hidesClientId = true;
  }
  if (client.standIn !== undefined) {
    app.saved = client.name;
  }
  if (client.isDefault) {
    app.isDefault = true;
  }
  if (!client.usable) {
    app.outdated = true;
  }
  if (client.site !== undefined) {
    app.site = client.site;
  }
  if (client.accounts.length > 0) {
    app.inUse = true;
  }
  if (client.needsNoSecret === true) {
    app.needsNoSecret = true;
  } else if (!client.secretSet) {
    app.noSecret = true;
  }
  if (client.knowsAddress === true) {
    app.knowsRedirect = true;
  }
  if (client.agents !== undefined) {
    app.agents = client.agents;
  }
  return app;
};

export const appsFrom = (suite: SuiteRow): readonly App[] =>
  (suite.clients ?? []).map((client) => appFrom(suite, client));

/** What connect refuses while nothing can be given for the account here. */
const SIGNS_IN: Account["cannot"] = ["again", "app"];
const KEY_ON_SERVER = "Only whoever runs this server can change this now.";
/**
 * Whether a row says its account's fixed name: of several, the person has to know which one an
 * approval means. The email it goes by tells that of ada-example-com, unless another one's email
 * makes that name too: then nothing else on the page says which of them is ada-example-com and which
 * ada-example-com-2.
 */
const saysFixedName = (
  { accounts, live }: SuiteRow,
  { account, email = "" }: AccountRow,
  { tag }: Called
): boolean =>
  accounts.length > 1 &&
  tag !== account &&
  (live === true ||
    !isMadeFrom(account, email) ||
    accounts.some(
      (other) =>
        other.account !== account && isMadeFrom(account, other.email ?? "")
    ));

/**
 * Who it is once renamed, the other name an approval may ask about it by, what was given with its key, who may
 * use it, and why it needs a sign-in.
 */
const aboutOf = (
  suite: SuiteRow,
  row: AccountRow,
  called: Called,
  { state }: Status
): readonly string[] =>
  [
    // Live an email or a phone number stands covered above these, else whoever it is stands there
    // readable: but no login where the email is known. A website is its app account's.
    suite.live !== true ||
    row.appAccount !== undefined ||
    row.email !== undefined ||
    called.details.length > 0
      ? undefined
      : accountTitle(row).who,
    saysFixedName(suite, row, called)
      ? `Approvals may call it ${row.account}.`
      : undefined,
    // With no name to tell it by, the day it was added does.
    row.nameless !== undefined &&
    isNameless(row) &&
    (suite.live === true || called.service !== undefined) &&
    row.appAccount === undefined
      ? `Added on ${dayOf(row.nameless.addedAt)}`
      : undefined,
    ...row.details.map(({ label, value }) => `${label}: ${value}`),
    suite.readBy === undefined
      ? undefined
      : "Only the part of this server it belongs to can use it.",
    vaultLine(row),
    ...toolLines(row),
    row.agentsWay?.agents_use === "tools" ? "Agent tools" : undefined,
    state === "needs_sign_in"
      ? (noteOf(suite, row) ?? declaredAccountLine(suite, row))
      : undefined,
    // Beside why it needs a sign-in, why none is offered here.
    state === "needs_sign_in" && row.keptUnreadable === true
      ? declaredAccountLine(suite, row)
      : undefined,
  ].filter((line) => line !== undefined);

/** What an account that works says of a new sign-in its site did not confirm. */
const keptOf = (
  { kept }: AccountRow,
  { state }: Status
): KeptSignIn | undefined => {
  if (kept === undefined || state !== "connected") {
    return undefined;
  }
  return kept.checking === true
    ? {
        checking: true,
        said: "The new sign-in is being checked. The one from before still works.",
      }
    : { said: OLD_WORKS };
};

/** A website connect starts no sign-in for: its line says so, and offers what still works. */
const untied = (
  { about = [], cannot = [], status, whyNot }: Account,
  said: string
): Partial<Account> => ({
  about: [...about, said],
  cannot: cannot.includes("again") ? cannot : [...cannot, "again"],
  status:
    status.fix?.does === "sign-in"
      ? { ...status, fix: { does: "remove" } }
      : status,
  whyNot: { ...whyNot, again: NOT_TIED },
});

/** What a website's line has of the account of its app it belongs to. */
const tieOf = (
  { appAccount, untied: said }: AccountRow,
  account: Account
): Partial<Account> => {
  if (appAccount !== undefined) {
    return { partOf: appAccount };
  }
  return said === undefined ? {} : untied(account, said);
};

/** The version of the program its key licenses: the browser takes a newer one only as it starts. */
const programOf = ({ program }: AccountRow): Partial<Account> => {
  if (program === undefined) {
    return {};
  }
  const started = `iii's browser last started with version ${program.version}.`;
  return {
    program:
      program.newer === undefined
        ? started
        : `${started} Version ${program.newer.version} is out. The browser can take it the next time it starts, once its tabs have been unused for a while.`,
  };
};

/** Whether an account of another service can go by the same name. */
const sharesItsName = (
  { live }: SuiteRow,
  row: AccountRow,
  called: Called
): boolean => isShared(called) || (live === true && isNameless(row));

/**
 * What is known of the use of an account that is Connected by everything else: that it is still found
 * out, or that a copy of its own isn't there. It comes last, so it takes no other word or button away.
 * The missing copy is said too in place of that nothing can check the account.
 */
const withUse = (
  suite: SuiteRow,
  row: AccountRow,
  account: Account
): Account => {
  const { checks: _checks, status: shown, ...rest } = account;
  const {
    stopped: _stopped,
    unanswered: _missed,
    workedAt: _at,
    ...kept
  } = shown;
  if (shown.state === "connected" && row.useChecking === true) {
    // Neither when it was last checked nor another check beside this one.
    return { ...rest, status: { ...kept, state: "checking" } };
  }
  const isUnknown =
    shown.state === undefined && shown.said === unprovenLine(suite, row);
  if (!lacksCopy(suite, row) || (shown.state !== "connected" && !isUnknown)) {
    return account;
  }
  const said = isUnknown ? undefined : shown.said;
  const status: Mutable<Status> = {
    ...shown,
    said: said ?? missingLine(suite),
    saved: true,
    state: "error",
  };
  if (
    shown.fix === undefined &&
    said === undefined &&
    canCheckNow(suite, row)
  ) {
    status.fix = { does: "check" };
  }
  return { ...account, status };
};

export const accountsFrom = (suite: SuiteRow): readonly Account[] =>
  suite.accounts.map((row) => {
    const called = calledIn(suite, row);
    const account: Mutable<Account> = {
      id: row.account,
      name: called.tag,
      status: statusFrom(suite, row),
      ...withCalled(called),
    };
    if (sharesItsName(suite, row, called)) {
      account.nameless = true;
    }
    if (canCheckNow(suite, row)) {
      account.checks = true;
    }
    const about = aboutOf(suite, row, called, account.status);
    if (about.length > 0) {
      account.about = about;
    }
    const kept = keptOf(row, account.status);
    if (kept !== undefined) {
      account.kept = kept;
    }
    if (row.kept?.checking === true) {
      account.checksSignIn = true;
    }
    const asked = askedAheadOf(row, suite.live === true);
    if (asked.length > 0) {
      account.asked = asked;
    }
    const isRefused = takesNoKey(suite, row);
    if (isRefused || !renews(suite, row)) {
      const why = isRefused
        ? KEY_ON_SERVER
        : (suite.notYet ?? NOTHING_TO_RENEW);
      account.cannot = SIGNS_IN;
      account.whyNot = { again: why, app: why };
    }
    if (row.isDefault) {
      account.isDefault = true;
    }
    Object.assign(account, tieOf(row, account), programOf(row));
    const [app, another] = appsOf(suite, row);
    if (app !== undefined && another === undefined) {
      account.app = app.ref;
    }
    if (row.choice !== undefined) {
      account.leftOut = row.choice.leftOut;
    }
    const site = siteOf(row);
    if (site !== undefined) {
      account.site = site;
    }
    const off =
      account.status.state === "connected" ? offLine(suite, row) : undefined;
    if (off !== undefined) {
      account.off = off;
    }
    return withUse(suite, row, withEnd(account, row.ends, suite.name));
  });
