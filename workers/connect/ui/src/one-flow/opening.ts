// What the dialog opens with, and what it holds while it is open: which app, site and ticks a
// sign-in is started with. Plain functions, so the row only passes them on.
import type { AccountRow, Mutable, SignInInput, SuiteRow } from "../suites.ts";
import { appNow, nextFlow, nothingLeft, opened } from "./flow.ts";
import type { Flow } from "./flow.ts";
import { accountsFrom, appsFrom, serviceFrom } from "./from-rows.ts";
import { signsInWithApp } from "./service.ts";
import type { App, AppGiven, Given, Service } from "./service.ts";
import { signInFrom } from "./to-connect.ts";
import type { Open } from "./to-connect.ts";
import { turnedOn, untickedFor } from "./uses.ts";

/** The dialog for a new account, or for `row`: to sign in again, or to add `adding` to it. */
export const openFor = (
  suite: SuiteRow,
  row: AccountRow | undefined,
  /** The suite's last sign-in that came to nothing, whose ticks a new account starts with. */
  last: SignInInput | undefined,
  adding?: Given,
  service: Service = serviceFrom(suite, row, adding !== undefined)
): Flow => {
  const own = accountsFrom(suite).find(({ id }) => id === row?.account);
  return opened(service, appsFrom(suite), {
    app: own?.app,
    leftOut:
      adding?.leftOut ??
      (row === undefined ? untickedFor(suite, row, last) : []),
    site: own?.site,
  });
};

interface At {
  readonly apps: readonly App[];
  readonly open: Open | undefined;
  readonly service: Service;
}

/** What the sign-in would be started with as the dialog is now. */
export const givenNow = (
  { apps, open, service }: At,
  flow: Flow,
  leftOut: readonly string[] = flow.leftOut
): Given => {
  const given: Mutable<Given> = {
    asked: { ...open?.given?.asked },
    leftOut,
  };
  if (flow.site !== undefined) {
    given.asked = { ...given.asked, site: flow.site.trim() };
  }
  const app = appNow(service, apps, flow);
  if (app !== undefined) {
    given.app = app;
  }
  if (open?.adds === true) {
    given.turnsOn = turnedOn(service.uses, leftOut);
  }
  return given;
};

/**
 * The sign-in to ask connect about before it starts: only where all it asks for is known here, and
 * not still to be typed into the form.
 */
export const askable = (
  suite: SuiteRow,
  row: AccountRow | undefined,
  at: At,
  flow: Flow | undefined
): SignInInput | undefined => {
  const { apps, service } = at;
  const known =
    flow?.step.at === "ask" &&
    service.kind === "oauth" &&
    service.cannotStart === undefined &&
    (service.asks ?? []).every(({ name }) => name === service.appSite?.name) &&
    (!signsInWithApp(service) || appNow(service, apps, flow) !== undefined) &&
    !nothingLeft(service, flow);
  return known ? signInFrom(suite, row, givenNow(at, flow)).input : undefined;
};

/** What the dialog is about, whatever happens in it. */
const staying = (open: Open | undefined): Omit<Open, "flow"> => {
  const kept: Mutable<Omit<Open, "flow">> = { own: open?.own };
  if (open?.adds === true) {
    kept.adds = true;
  }
  if (open?.appAccount !== undefined) {
    kept.appAccount = open.appAccount;
  }
  if (open?.way !== undefined) {
    kept.way = open.way;
  }
  return kept;
};

/** The dialog while an app is being saved from it. */
export const savingFrom = (
  { apps, open }: At,
  flow: Flow,
  { site }: AppGiven,
  editing: string | undefined
): Open => ({
  ...staying(open),
  flow: site === undefined ? flow : nextFlow(flow, { site, type: "gave-site" }),
  saving:
    editing === undefined ? { refs: apps.map(({ ref }) => ref) } : { editing },
});

/** The dialog with whether it says now that the account is saved, though not connected. */
export const withKept = (
  open: Open | undefined,
  flow: Flow | undefined
): Open | undefined => {
  const kept = flow?.step.at === "done" && flow.step.account === undefined;
  return open?.before === undefined || (open.kept ?? false) === kept
    ? open
    : { ...open, kept };
};

/** The dialog after the person did something in it: what was said last is answered by it. */
export const afterwards = (open: Open, flow: Flow): Open => ({
  ...staying(open),
  flow,
});
