// The one way an account is connected, as a state machine: which step the dialog is on, and which
// step what just happened leads to. It is pure, so every service goes through the same test. A step
// with nothing to ask is skipped.
import type { Called } from "../called.ts";
import type { Mutable } from "../suites.ts";
import { AUTOMATIC, ITS_OWN, signsInWithApp } from "./service.ts";
import type { App, Code, Service } from "./service.ts";
import type { PageFix } from "./status.ts";

/** What the site says of a sign-in the person brought, for them to say that it is theirs. */
export interface Whose {
  readonly account: string;
  /** Whether the account was another person's until now, as far as the site's names tell. */
  readonly before: "new" | "other" | "same" | "unknown";
  /** None where the site does not say it: the person is told that iii cannot tell. */
  readonly name?: string;
  /** The sign-in their yes connects, and their no ends. */
  readonly signIn: string;
}

export type Step =
  /** What this kind asks before it starts: the app, the key, an address. */
  | { readonly at: "ask"; readonly said?: string }
  /** The form of an OAuth app: a new one, or one being edited. */
  | { readonly at: "app"; readonly editing?: string; readonly said?: string }
  /** The person is signing in elsewhere: in a tab, or with the code shown here. */
  | { readonly at: "waiting"; readonly code?: Code }
  /** They are back, and the account is asked for its first real answer. */
  | { readonly at: "checking" }
  | { readonly at: "failed"; readonly said: string }
  /** The person hands over the sign-in they have in their own browser. */
  | {
      readonly at: "bring";
      readonly said?: string;
      /** The site is being asked, once for each press: which press it was. */
      readonly trying?: string;
    }
  /** The site took it. Whose account it is, is the person's to say: nothing is connected yet. */
  | ({ readonly at: "whose" } & Whose)
  | {
      readonly at: "done";
      /** None where nothing has shown that it works: it is saved, not connected. */
      readonly account?: string;
      /** Its details to draw covered, where it has any. */
      readonly called?: Called;
      /** For one that is only saved: what is known of it, in one sentence. */
      readonly said?: string;
      /** For one that cannot be used yet: the page where the person changes that. */
      readonly page?: PageFix;
      /** What it is not used for though it was asked for, in one sentence. */
      readonly off?: string;
    };

export interface Flow {
  readonly step: Step;
  /** The app the sign-in goes through. */
  readonly app?: string;
  /** The site it is at, for a service whose apps belong to one. */
  readonly site?: string;
  /** What the person takes out of what the account may be used for. */
  readonly leftOut: readonly string[];
}

export type Happened =
  | { readonly type: "add-app" }
  | { readonly type: "back" }
  /** To hand a sign-in over, or with `trying` its press. A no to whose it is comes back here too. */
  | { readonly type: "bring"; readonly trying?: string }
  /** The site took it: the answer to the press `of`. */
  | { readonly type: "brought"; readonly of: string; readonly whose: Whose }
  /** Nothing came of a press, or of the yes to a sign-in: `of` is which. */
  | { readonly type: "not-brought"; readonly of: string; readonly said: string }
  | { readonly type: "checking" }
  | {
      readonly type: "connected";
      /** For one the person brought: which sign-in their yes was to. */
      readonly signIn?: string;
      readonly account: string;
      readonly called?: Called;
      readonly off?: string | undefined;
    }
  | { readonly type: "edit-app"; readonly app: string }
  | { readonly type: "gave-site"; readonly site: string }
  | { readonly type: "left-out"; readonly ids: readonly string[] }
  | {
      readonly type: "kept";
      readonly called?: Called;
      readonly page?: PageFix | undefined;
      readonly said?: string | undefined;
    }
  | { readonly type: "pick-app"; readonly app: string }
  | { readonly type: "refused"; readonly said: string }
  | {
      readonly type: "saved-app";
      readonly app: string;
      readonly site?: string | undefined;
    }
  | { readonly type: "started"; readonly code?: Code }
  | { readonly type: "stopped"; readonly said: string };

/**
 * Whether a sign-in needs anything besides its app, so a saved app cannot start it at once. The site
 * an app belongs to is given with the app.
 */
export const asksBesidesApp = ({ appSite, asks, uses }: Service): boolean =>
  (asks ?? []).some(({ name }) => name !== appSite?.name) ||
  (uses ?? []).length > 1;

/** Whether the dialog has to ask anything before the sign-in starts. */
export const asksFirst = (service: Service): boolean =>
  service.kind === "key" ||
  signsInWithApp(service) ||
  asksBesidesApp(service) ||
  // What it gives iii is read before anything can be approved.
  service.rights !== undefined ||
  (service.ways ?? []).length > 1;

/** The apps a sign-in can go through: where they belong to a site, those of the one given. */
export const appsAt = (
  { appSite }: Service,
  apps: readonly App[],
  site?: string
): readonly App[] => {
  const usable = apps.filter(({ outdated }) => outdated !== true);
  if (appSite === undefined) {
    return usable;
  }
  const at = site?.trim().toLowerCase() ?? "";
  return at === ""
    ? []
    : usable.filter((app) => app.site === undefined || app.site === at);
};

/** The apps a new account can take: where each needs one of its own, those nobody uses. */
export const appsForNew = (
  { appPerAccount }: Pick<Service, "appPerAccount">,
  apps: readonly App[]
): readonly App[] =>
  appPerAccount === true
    ? apps.filter(
        ({ accounts, inUse }) => inUse !== true && accounts.length === 0
      )
    : apps;

/** The app a sign-in starts with: the account's own, else the default, else the first there is. */
export const appFor = (
  service: Service,
  apps: readonly App[],
  own?: string,
  site?: string
): string | undefined => {
  if (!signsInWithApp(service)) {
    return;
  }
  const usable = appsAt(service, apps, site);
  const kept = usable.find((app) => app.ref === own);
  if (kept !== undefined) {
    return kept.ref;
  }
  if (service.keepsApp === true) {
    return ITS_OWN;
  }
  if (service.automatic === true) {
    return AUTOMATIC;
  }
  const free = appsForNew(service, usable);
  return (free.find((app) => app.isDefault === true) ?? free[0])?.ref;
};

/** The app picked, as long as the site given has it; else the one that site starts with. */
export const appNow = (
  service: Service,
  apps: readonly App[],
  { app, site }: Flow
): string | undefined =>
  app === AUTOMATIC && service.automatic === true
    ? app
    : appFor(service, apps, app, site);

/**
 * Whether an app is surely one somebody registered. The one an account has is not where the service
 * makes one by itself: the page does not know which of them it is.
 */
export const isOwnApp = (
  { automatic }: Service,
  app: string | undefined
): boolean =>
  app !== undefined &&
  app !== AUTOMATIC &&
  (app !== ITS_OWN || automatic !== true);

/**
 * The same for a sign-in that waits on the row, where the page does not know which app it went
 * through: a service that makes one by itself may have used that.
 */
export const surelyOwnApp = (service: Service): boolean =>
  signsInWithApp(service) && service.automatic !== true;

/** The address said with what to check in the person's own app, where that is said at all. */
export const addressToCheck = (
  service: Service,
  app: string | undefined,
  /** Whether the sign-in waits on the row, not in the dialog. */
  onRow: boolean
): string | undefined =>
  (onRow ? surelyOwnApp(service) : isOwnApp(service, app))
    ? service.redirect
    : undefined;

/** Whether nothing is left to ask for of what the person can tick. */
export const nothingLeft = ({ uses }: Service, { leftOut }: Flow): boolean =>
  uses !== undefined &&
  uses.length > 1 &&
  uses.every(({ fixed, id }) => fixed !== undefined || leftOut.includes(id));

/** What the dialog starts from besides the service: the account's own, or what was tried last. */
export interface Start {
  readonly app?: string | undefined;
  readonly leftOut?: readonly string[];
  readonly site?: string | undefined;
}

const keptStep = ({
  called,
  page,
  said,
}: Extract<Happened, { type: "kept" }>): Step => {
  const step: Mutable<Extract<Step, { at: "done" }>> = { at: "done" };
  if (called !== undefined) {
    step.called = called;
  }
  if (said !== undefined) {
    step.said = said;
  }
  if (page !== undefined) {
    step.page = page;
  }
  return step;
};

const connectedStep = ({
  account,
  called,
  off,
}: Extract<Happened, { type: "connected" }>): Step => {
  const step: Mutable<Extract<Step, { at: "done" }>> = { account, at: "done" };
  if (called !== undefined) {
    step.called = called;
  }
  if (off !== undefined) {
    step.off = off;
  }
  return step;
};

/** The dialog as it opens, for a new account or for one that signs in again. */
export const opened = (
  service: Service,
  apps: readonly App[],
  { app: own, leftOut = [], site: at }: Start = {}
): Flow => {
  const site =
    service.appSite === undefined
      ? undefined
      : (at ??
        service.asks?.find(({ name }) => name === service.appSite?.name)
          ?.default);
  const start = site === undefined ? { leftOut } : { leftOut, site };
  if (service.cannotStart !== undefined) {
    return { ...start, step: { at: "ask" } };
  }
  const app = appFor(service, apps, own, site);
  if (app !== undefined) {
    return { ...start, app, step: { at: "ask" } };
  }
  if (signsInWithApp(service)) {
    // With apps at other sites, the person says first which site it is.
    const elsewhere =
      service.appSite !== undefined &&
      site === undefined &&
      apps.some(({ outdated }) => outdated !== true);
    return { ...start, step: elsewhere ? { at: "ask" } : { at: "app" } };
  }
  return {
    ...start,
    step: asksFirst(service) ? { at: "ask" } : { at: "waiting" },
  };
};

const bringStep = ({ trying }: Extract<Happened, { type: "bring" }>): Step =>
  trying === undefined ? { at: "bring" } : { at: "bring", trying };

/** A form keeps what was typed and says what was wrong with it. */
const refusedStep = (step: Step, said: string): Step =>
  step.at === "app" ? { ...step, said } : { at: "ask", said };

/** What only comes of a sign-in that was not brought. */
const OF_THE_OTHERS: ReadonlySet<Happened["type"]> = new Set([
  "checking",
  "kept",
  "refused",
  "stopped",
]);

/**
 * Whether what happened says nothing of the step on screen. An answer to a press counts only while
 * that press is waited for. Where a brought sign-in is on screen, what comes of any other changes
 * nothing, and an account is connected only by the yes to exactly this one.
 */
const isOfAnother = (step: Step, happened: Happened): boolean => {
  const { type } = happened;
  const pressed = step.at === "bring" ? step.trying : undefined;
  const asked = step.at === "whose" ? step.signIn : undefined;
  const isBrought = step.at === "bring" || step.at === "whose";
  if (type === "brought") {
    return happened.of !== pressed;
  }
  if (type === "not-brought") {
    return happened.of !== (pressed ?? asked);
  }
  if (type === "connected") {
    // Without a brought one on screen, a yes to one that was is as late as any other answer.
    return isBrought
      ? asked === undefined || happened.signIn !== asked
      : happened.signIn !== undefined;
  }
  return isBrought && OF_THE_OTHERS.has(type);
};

const followed = (flow: Flow, happened: Happened): Flow => {
  switch (happened.type) {
    case "add-app": {
      return { ...flow, step: { at: "app" } };
    }
    case "edit-app": {
      return { ...flow, step: { at: "app", editing: happened.app } };
    }
    case "pick-app": {
      return { ...flow, app: happened.app };
    }
    case "gave-site": {
      return { ...flow, site: happened.site };
    }
    case "left-out": {
      return { ...flow, leftOut: happened.ids };
    }
    case "saved-app": {
      const saved: Flow = { ...flow, app: happened.app, step: { at: "ask" } };
      return happened.site === undefined
        ? saved
        : { ...saved, site: happened.site };
    }
    case "back": {
      return { ...flow, step: { at: "ask" } };
    }
    case "bring": {
      return { ...flow, step: bringStep(happened) };
    }
    case "brought": {
      return { ...flow, step: { ...happened.whose, at: "whose" } };
    }
    case "not-brought": {
      return { ...flow, step: { at: "bring", said: happened.said } };
    }
    case "started": {
      return {
        ...flow,
        step:
          happened.code === undefined
            ? { at: "waiting" }
            : { at: "waiting", code: happened.code },
      };
    }
    case "checking": {
      return { ...flow, step: { at: "checking" } };
    }
    case "kept": {
      return { ...flow, step: keptStep(happened) };
    }
    case "connected": {
      return { ...flow, step: connectedStep(happened) };
    }
    case "refused": {
      return { ...flow, step: refusedStep(flow.step, happened.said) };
    }
    case "stopped": {
      return { ...flow, step: { at: "failed", said: happened.said } };
    }
    default: {
      return flow;
    }
  }
};

/** The dialog after what happened; as it was when that was about another sign-in than the one on it. */
export const nextFlow = (flow: Flow, happened: Happened): Flow =>
  isOfAnother(flow.step, happened) ? flow : followed(flow, happened);

/** The entries of an account's menu, the same in the same order for every service. */
export type MenuEntry =
  | "again"
  | "default"
  | "app"
  | "limits"
  | "remove"
  | "rename"
  | "uses";

export const MENU_WORDS: Readonly<Record<MenuEntry, string>> = {
  again: "Sign in again",
  app: "Change OAuth app",
  default: "Make default",
  limits: "Limits",
  remove: "Remove",
  rename: "Rename",
  uses: "What it may do",
};

export const MENU: readonly MenuEntry[] = [
  "rename",
  "again",
  "app",
  "uses",
  "limits",
  "default",
  "remove",
];

/** An entry stands there only where it does something: an app to change, a default to move. */
export const menuOf = (
  service: Service,
  movesDefault = false
): readonly MenuEntry[] =>
  MENU.filter(
    (entry) =>
      (entry !== "app" ||
        (signsInWithApp(service) && service.onlyAutomatic !== true)) &&
      (entry !== "default" || (movesDefault && service.noDefault !== true))
  );
