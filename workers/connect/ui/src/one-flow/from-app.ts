// An installed app whose key is not given on this page, as the data of the one row: its worker says
// whether it works, and its key is in its settings or on the server, which the dialog says.
import { settingsOf } from "../app-settings.ts";
import type { Installation } from "../page-lists.ts";
import type { Mutable } from "../suites.ts";
import { MENU } from "./flow.ts";
import type { Account, Service } from "./service.ts";
import type { Status } from "./status.ts";

type Need = Installation["needs"][number];

const keyOf = (need: Need) =>
  need === "account" || need === "sign_in_by_hand" ? undefined : need.key;
const inSettings = (need: Need): boolean => {
  const key = keyOf(need);
  return key !== undefined && "setting" in key;
};
const onServer = (need: Need): boolean => {
  const key = keyOf(need);
  return key !== undefined && "env" in key;
};

/** Whether the form its settings open takes the key itself, and not only names where it is kept. */
const givenInSettings = ({ needs, settings }: Installation): boolean =>
  needs.some((need) => {
    const key = keyOf(need);
    return (
      key !== undefined &&
      "setting" in key &&
      (settings?.field === undefined || settings.field === key.setting)
    );
  });

/** Whether its settings only name where its key is kept, so that nobody can give it there. */
const keyElsewhere = (app: Installation): boolean =>
  app.needs.some(inSettings) && !givenInSettings(app);

const needLine = (need: Need, name: string): string => {
  if (need === "sign_in_by_hand") {
    return `Sign in by hand on the ${name} page.`;
  }
  if (need === "account") {
    return `${name} is installed. Its app must provide account authorization before you can sign in here.`;
  }
  // Only the worker sees its keys, so the row says where they are, not that one is missing.
  return onServer(need)
    ? "Its key is on the server. This page can't see whether it is set."
    : `Its key is in ${name}'s settings. This page can't see whether it is set.`;
};

/** What it needs, a key on the server unsaid beside one the person sets in the settings. */
const needsLine = ({ needs }: Installation, name: string): string => {
  const byHand = needs.includes("sign_in_by_hand");
  const set = needs.some(inSettings);
  const said = needs.filter(
    (need) => !(byHand && need === "account") && !(set && onServer(need))
  );
  return [...new Set(said.map((need) => needLine(need, name)))].join(" ");
};

/** Where the person connects it, for the dialog to say in place of asking for a key. */
const setUpLine = (app: Installation, name: string): string => {
  if (settingsOf(app) === undefined) {
    return needsLine(app, name) || `${name} is set up on the server.`;
  }
  if (keyElsewhere(app)) {
    return `${name}'s key is kept on the server. Whoever runs the server can put a new one there.`;
  }
  return app.needs.some(onServer) && !app.needs.some(inSettings)
    ? `Set ${name} up in its settings. Its key is on the server, where this page can't see it.`
    : `${name}'s key goes into its settings.`;
};

export const appServiceFrom = (app: Installation, name: string): Service => {
  const said = setUpLine(app, name);
  const service: Mutable<Service> = {
    cannotStart: { said },
    id: app.worker,
    kind: "key",
    name,
  };
  const needs = needsLine(app, name);
  if (app.status !== undefined) {
    service.blocked = `${name} takes one account on this machine for now.`;
  } else if (settingsOf(app) === undefined) {
    // Nothing here or in its settings connects it.
    service.blocked = said;
  } else if (needs !== "") {
    service.note = needs;
  }
  return service;
};

/** Its worker knows of one account and nothing to change about it but how it is connected. */
const CANNOT = MENU.filter((entry) => entry !== "again");

const whyNotOf = (
  app: Installation,
  name: string
): NonNullable<Account["whyNot"]> => {
  const why =
    settingsOf(app) === undefined || keyElsewhere(app)
      ? `${name} is set up on the server.`
      : `This is up to ${name}'s settings.`;
  return Object.fromEntries(CANNOT.map((entry) => [entry, why]));
};

const statusOf = (
  { checking, state, said }: NonNullable<Installation["status"]>,
  name: string
): Status => {
  if (checking === true) {
    return { state: "checking" };
  }
  if (state === "working") {
    return { state: "connected" };
  }
  // Set up by the person: its dialog says where, and its line why.
  return state === "needs_attention"
    ? { fix: { does: "sign-in" }, state: "needs_sign_in" }
    : {
        fix: { does: "check" },
        said: said ?? `${name} doesn't work.`,
        state: "error",
      };
};

/** Its one account, once its worker says how it is. */
export const appAccountsFrom = (
  app: Installation,
  name: string,
  checking: boolean,
  /** The console is on a stream or a shared screen. */
  live = false
): readonly Account[] => {
  const { status, worker } = app;
  if (status === undefined) {
    return [];
  }
  const account: Mutable<Account> = {
    cannot: CANNOT,
    whyNot: whyNotOf(app, name),
    id: worker,
    name: live ? "Account" : name,
    nameless: true,
    status: checking ? { state: "checking" } : statusOf(status, name),
  };
  if (status.state !== "cant_check" && status.said !== undefined) {
    account.about = [status.said];
  }
  return [account];
};
