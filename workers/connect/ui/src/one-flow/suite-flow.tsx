// A service's row with everything it can do, for every service alike: the row, the dialog that adds
// an account or signs one in again, and the menu's dialogs. It holds no call of its own: what the
// person gives goes to connect through the page's Give, Manage and Start, and how a sign-in stands
// is read from what the page knows.
import { useAtomRefresh, useAtomValue } from "iii-effect-ui/react";
import { useState } from "react";
import type { ReactNode } from "react";

import { appSend, keySend } from "../actions.ts";
import type { Give, Start } from "../actions.ts";
import { KEPT_ELSEWHERE, lostBySwitch } from "../declared.ts";
import { calledIn } from "../look.ts";
import type { Manage } from "../manage.ts";
import type { OwnAt } from "../own-sign-in.ts";
import { askedLast, serviceLimits, websiteTries } from "../state.ts";
import { startsWithApp } from "../suites.ts";
import type { AccountRow, Mutable, SuiteRow } from "../suites.ts";
import { AboutSignIn } from "./about-sign-in.tsx";
import { AccountDialog } from "./account-dialog.tsx";
import { AccountsRow } from "./accounts-row.tsx";
import { useConsents } from "./consent.ts";
import type { Retry } from "./dialog-footer.tsx";
import type { Entrance } from "./entrance.ts";
import { addressToCheck, appNow, asksBesidesApp, nextFlow } from "./flow.ts";
import type { Flow, Happened, MenuEntry } from "./flow.ts";
import { accountsFrom, appsFrom, serviceFrom } from "./from-rows.ts";
import { OpenOnAccount, useNeeds } from "./open-menu.tsx";
import type { ShownMenu } from "./open-menu.tsx";
import {
  afterwards,
  askable,
  givenNow,
  openFor,
  savingFrom,
  withKept,
} from "./opening.ts";
import { addressSaid, asReviewed, useReview } from "./review.tsx";
import type { Reviewed } from "./review.tsx";
import type { Account, App, AppGiven, Given, Service } from "./service.ts";
import {
  accountsNow,
  appInputFrom,
  flowNow,
  goneFrom,
  keyFrom,
  replacedBy,
  signInFrom,
  whyNotGiven,
} from "./to-connect.ts";
import type { Open } from "./to-connect.ts";
import { useOwnBrowser } from "./use-own-browser.ts";
import { turnedOn } from "./uses.ts";
import { forAccount, forNew } from "./ways.ts";

const NOTHING_ASKED: Given = { asked: {}, leftOut: [] };
/** What was given, for the account of its app a website is signed in for. */
const withAppAccount = (given: Given, appAccount: string | undefined): Given =>
  appAccount === undefined
    ? given
    : { ...given, asked: { ...given.asked, app_account: appAccount } };
const NO_OTHER_WAYS: readonly Entrance[] = [];

export interface SuiteFlowProps extends Entrance {
  readonly give: Give;
  readonly logo: ReactNode;
  readonly manage: Manage;
  readonly now: number;
  readonly onStart: Start;
  readonly onStopWaiting: (suite: SuiteRow) => void;
  /** The service's other ways in, each with accounts of its own. */
  readonly otherWays?: readonly Entrance[] | undefined;
}

const rowIn = (
  suite: SuiteRow,
  id: string | undefined
): AccountRow | undefined =>
  suite.accounts.find(({ account }) => account === id);

/** A way in as the dialog asks for it: for a new account, or for one that is there. */
const serviceFor = (
  { suite, wait }: Entrance,
  suites: readonly SuiteRow[],
  row: AccountRow | undefined,
  { adds, appAccount }: Pick<Open, "adds" | "appAccount"> = {}
): Service => {
  if (row !== undefined) {
    return serviceFrom(suite, row, adds === true);
  }
  const service = forNew(suite, suites, wait);
  return appAccount === undefined ? service : forAccount(service);
};

/** What to press while its sign-in cannot start: only the page's own reason has something. */
const blockedAction = (
  { page, suite }: Entrance,
  onPress: () => void
): ReactNode =>
  suite.cannotStart === undefined ? null : page.blockedAction?.(onPress);

/** Whether what the person gave is still on its way to connect. */
const isSending = (give: Give, { opening, suite }: Entrance): boolean =>
  give.pending(keySend(suite)) || give.pending(appSend(suite)) || opening;

/** An OAuth sign-in in iii's own browser: its page is beside this one, where a dialog would cover it. */
const waitsBeside = (
  { page, suite }: Entrance,
  flow: Flow | undefined
): boolean =>
  flow?.step.at === "waiting" &&
  // A code is shown in the dialog, wherever else a sign-in could open.
  suite.byCode !== true &&
  page.clickedHere !== undefined;

/** Said before the button that does it: a key somebody else keeps here goes. */
const TakesItsPlace = () => (
  <p className="text-pretty">{KEPT_ELSEWHERE} This one takes its place.</p>
);

/** Whether the dialog's form, as it is now, would take the place of a kept key. */
const isReplacing = (
  suite: SuiteRow,
  row: AccountRow | undefined,
  at: Parameters<typeof givenNow>[0],
  flow: Flow | undefined
): boolean =>
  flow?.step.at === "ask" &&
  replacedBy(suite, row, givenNow(at, flow)) !== undefined;

/**
 * The dialog's step now, whether the account it is for is gone, such as removed elsewhere, and
 * whether its form waits for what was given before.
 */
const stepNow = (
  give: Give,
  entrance: Entrance,
  apps: readonly App[],
  open: Open | undefined
) => {
  const { page, problem, suite, wait } = entrance;
  if (open?.own !== undefined && rowIn(suite, open.own) === undefined) {
    return { flow: goneFrom(open).flow, isGone: true, isInert: false };
  }
  const now = flowNow({
    apps,
    open,
    problem,
    reading: page.reading === true,
    sending: isSending(give, entrance),
    suite,
    wait,
  });
  return {
    flow: now.flow,
    isGone: false,
    // One of a service goes at a time: a second would be dropped with nothing said.
    isInert: now.savingApp || isSending(give, entrance),
  };
};

/** Remembers that the dialog says the account is saved, so that reading the lists takes nothing back. */
const useKept = (
  open: Open | undefined,
  flow: Flow | undefined,
  onChange: (open: Open | undefined) => void
) => {
  const next = withKept(open, flow);
  if (next !== open) {
    onChange(next);
  }
};

/** The way on once the account the dialog is for is gone: another one. */
const afterGone = (isGone: boolean, onPress: () => void): Retry | undefined =>
  isGone ? { onPress, words: "Add account" } : undefined;

/** The way on from a sign-in for what belongs to the account alone: that again, not the account's. */
const partAgain = ({ part }: Given, onPress: () => void): Retry | undefined =>
  part === true ? { onPress, words: "Try again" } : undefined;

/** The try that waits, so that another one waits anew. */
const attemptOf = ({ wait }: Entrance): string | undefined => wait?.attempt;

/** The app the open dialog's sign-in goes through, where the page knows which one that is. */
const pickedApp = (
  service: Service,
  apps: readonly App[],
  flow: Flow | undefined
): App | undefined =>
  flow && apps.find(({ ref }) => ref === appNow(service, apps, flow));

/**
 * Where a sign-in from the person's own browser is handed over to: the account it is for by name, a
 * new one's as the usual sign-in names it, so that it never lands on one that is there.
 */
const ownAt = (
  { suite }: Entrance,
  { name, ownBrowser: hosts = [] }: Service,
  open: Open | undefined
): OwnAt => {
  const { appAccount, input, origin } =
    open?.inPlaceOf ??
    signInFrom(suite, rowIn(suite, open?.own), open?.given ?? NOTHING_ASKED);
  const at: Mutable<OwnAt> = { hosts, name, service: input.service };
  const account = open?.own ?? open?.brings ?? input.account;
  if (account !== undefined) {
    at.account = account;
  }
  if (origin !== undefined) {
    at.origin = origin;
  }
  if (appAccount !== undefined) {
    at.appAccount = appAccount;
  }
  return at;
};

/** Whether it is the answer to a press or a yes of a sign-in the person brought. */
const answersBrought = (happened: Happened): boolean =>
  happened.type === "brought" ||
  happened.type === "not-brought" ||
  (happened.type === "connected" && happened.signIn !== undefined);

/**
 * What a brought sign-in connected, called as the lists call it: connect's own name for an account
 * can come from an email address. Until they have it, only whose service it is at is said.
 */
const landedIn = (
  flow: Flow | undefined,
  open: Open | undefined,
  suite: SuiteRow
): Flow | undefined => {
  if (flow?.step.at !== "done" || open?.landed === undefined) {
    return flow;
  }
  const mine = accountsFrom(suite).find(({ id }) => id === open.landed);
  const account = mine?.name ?? `Your ${suite.name} account`;
  const step = { account, at: "done" } as const;
  return {
    ...flow,
    step: mine?.called === undefined ? step : { ...step, called: mine.called },
  };
};

export const SuiteFlow = ({
  give,
  logo,
  manage,
  now,
  onStart,
  onStopWaiting,
  otherWays = NO_OTHER_WAYS,
  ...main
}: SuiteFlowProps) => {
  const asked = useAtomValue(askedLast);
  const tries = useAtomValue(websiteTries);
  const refreshLimits = useAtomRefresh(serviceLimits);
  const [open, setOpen] = useState<Open>();
  const [shown, setShown] = useState<ShownMenu>();
  const [switching, setSwitching] = useState<Readonly<Record<string, number>>>(
    {}
  );
  const consents = useConsents(give);
  const entrances = [main, ...otherWays] as const;
  const entranceOf = (way: string | undefined): Entrance =>
    entrances.find(({ suite }) => suite.id === way) ?? main;

  const { needs, setNeeds } = useNeeds(entranceOf);

  // The dialog's own way in.
  const entrance = entranceOf(open?.way);
  const { page, suite, wait } = entrance;
  const own = rowIn(suite, open?.own);
  const apps = appsFrom(suite);
  const suites = entrances.map((each) => each.suite);
  const service = serviceFor(entrance, suites, own, open);
  const at = { apps, open, service };
  const { flow: stands, isGone, isInert } = stepNow(give, entrance, apps, open);
  const flow = landedIn(stands, open, suite);
  useKept(open, flow, setOpen);
  /** Whether the dialog started a sign-in: only that one is its own to show and to stop. */
  const started = open?.before !== undefined;
  const beside = waitsBeside(entrance, flow);
  const signsInNext = startsWithApp(suite) && !asksBesidesApp(service);
  const reviewed = useReview(suite, askable(suite, own, at, flow));

  const start = (
    way: Entrance,
    from: Flow,
    given: Given,
    account: string | undefined,
    seen: Reviewed = reviewed
  ) => {
    const row = rowIn(way.suite, account);
    if (account !== undefined && row === undefined) {
      // Gone since: what was given for it goes to no other.
      return;
    }
    if (isSending(give, way)) {
      // It would be dropped, and the dialog would take what comes of the one on its way for its own.
      return;
    }
    const { kind } = serviceFrom(way.suite);
    // A key goes to connect alone: nothing here keeps it.
    const { key: _key, ...kept } = given;
    const next: Mutable<Open> = {
      flow: from,
      given: kept,
      own: account,
      way: way.suite.id,
    };
    if (given.turnsOn !== undefined) {
      next.adds = true;
    }
    const why = whyNotGiven(way.suite, row, given);
    if (why !== undefined) {
      const refused = nextFlow(from, { said: why, type: "refused" });
      setOpen({ ...next, flow: refused });
      return;
    }
    const replaced = replacedBy(way.suite, row, given);
    if (replaced !== undefined && flow === undefined) {
      // Nothing said yet that a key kept here would go: the dialog does, before its button.
      setOpen({ ...next, flow: { ...from, step: { at: "ask" } } });
      return;
    }
    // Where the person pressed Replace, connect gives a consent for exactly this copy first.
    const consent = consents.consentFor(way.suite, account, replaced);
    // A website's page opens beside this one, where a dialog would cover it: its row says the rest.
    setOpen(
      kind === "website"
        ? undefined
        : { ...next, before: accountsNow(way.suite) }
    );
    if (kind === "key") {
      const input = keyFrom(way.suite, row, given);
      void give.linkKey(way.suite, { ...input, ...consent });
      return;
    }
    const action = asReviewed(signInFrom(way.suite, row, given), seen);
    // One that iii's browser refused, or that ran out there, goes to a tab of the person's own.
    const place = way.page.fallen ? "tab" : "here";
    onStart(way.suite, { ...action, ...consent }, place);
  };
  /** Starts a sign-in: of a new account, of the one called `id`, or to a website for `appAccount`. */
  const begin = (way: Entrance, id?: string, appAccount?: string) => {
    const row = rowIn(way.suite, id);
    const first = openFor(
      way.suite,
      row,
      asked.get(way.suite.id)?.input,
      undefined,
      serviceFor(
        way,
        suites,
        row,
        appAccount === undefined ? {} : { appAccount }
      )
    );
    if (first.step.at === "waiting") {
      start(way, first, withAppAccount(NOTHING_ASKED, appAccount), id);
      return;
    }
    const next: Mutable<Open> = { flow: first, own: id, way: way.suite.id };
    if (appAccount !== undefined) {
      next.appAccount = appAccount;
    }
    setOpen(first.step.at === "app" ? { ...next, noApp: true } : next);
  };
  const happen = (happened: Happened) => {
    if (happened.type === "back") {
      consents.drop();
    }
    // Back to the form gives up the sign-in it started.
    if (happened.type === "back" && wait !== undefined && started) {
      onStopWaiting(suite);
    }
    // What the person does next answers what was said last: the form is theirs again.
    setOpen((before) => {
      if (before === undefined) {
        return before;
      }
      // What the page has not drawn yet counts too: an answer can come before its press is drawn.
      const onScreen = answersBrought(happened)
        ? before.flow
        : (flow ?? before.flow);
      const next = afterwards(before, nextFlow(onScreen, happened));
      return happened.type === "connected" && happened.signIn !== undefined
        ? { ...next, landed: happened.account }
        : next;
    });
  };
  const brought = useOwnBrowser(flow, ownAt(entrance, service, open), happen);
  /**
   * The dialog a sign-in from the person's own browser is handed over in. Without `before`: what the
   * lists say of the account is no answer to it, only the person's yes is.
   */
  const bring = (way: Entrance, row: AccountRow | undefined) => {
    const tried = tries[way.suite.id];
    const account = row?.account ?? way.wait?.account ?? tried?.account;
    const known = rowIn(way.suite, account);
    const next: Mutable<Open> = {
      flow: { leftOut: [], step: { at: "bring" } },
      own: known?.account,
      way: way.suite.id,
    };
    // A new account has a name before the lists have its row.
    if (known === undefined && account !== undefined) {
      next.brings = account;
    }
    // Which address and app were chosen, where that was for this very account.
    if (tried !== undefined && tried.account === account) {
      next.inPlaceOf = tried.click;
    }
    setOpen(next);
  };
  const saveApp = (given: AppGiven, editing: string | undefined) => {
    if (flow === undefined) {
      return;
    }
    const app = appInputFrom(suite, apps, given, editing);
    const saving = savingFrom(at, flow, given, editing);
    if (signsInNext) {
      setOpen({
        ...saving,
        before: accountsNow(suite),
        given: givenNow(at, saving.flow),
      });
      void give.saveAppAndSignIn(suite, app);
      return;
    }
    setOpen(saving);
    void give.saveApp(suite, app);
  };
  const close = () => {
    brought.leave();
    consents.drop();
    if (wait !== undefined && started) {
      onStopWaiting(suite);
    }
    setOpen(undefined);
  };
  /** Stops waiting, and has connect end the sign-in while it is still open. */
  const cancel = (way: Entrance, row: AccountRow | undefined) => {
    if (beside) {
      setOpen(undefined);
    }
    // Another account's sign-in goes on, and so does the consent it waits for.
    const isOwn = row === undefined || way.wait?.account === row.account;
    if (way.suite.takes === "web") {
      manage.cancelSignIn(way.suite, row, isOwn ? way.wait : undefined);
    }
    if (isOwn) {
      consents.drop();
      onStopWaiting(way.suite);
    }
  };
  /** Signs in again only what belongs to the account and has ended. */
  const startPart = (way: Entrance, row: AccountRow) => {
    const part: Given = { ...NOTHING_ASKED, part: true };
    start(way, openFor(way.suite, row, undefined, part), part, row.account);
  };
  const fix = (way: Entrance, { id, status }: Account) => {
    const row = rowIn(way.suite, id);
    if (row === undefined || status.fix?.does === "sign-in") {
      begin(way, id);
    } else if (status.fix?.does === "part") {
      startPart(way, row);
    } else if (status.fix?.does === "give" || status.fix?.does === "app") {
      setNeeds({ account: id, needs: status.fix.does, way: way.suite.id });
    } else if (status.fix?.does === "remove") {
      setShown({ account: id, entry: "remove", way: way.suite.id });
    }
  };
  const choose = (way: Entrance, account: string, entry: MenuEntry) => {
    if (entry === "again" || entry === "app") {
      begin(way, account);
      return;
    }
    if (entry === "limits") {
      refreshLimits();
    }
    // Moved at once, unless something would stop working: then its dialog says what.
    const row = rowIn(way.suite, account);
    if (
      entry === "default" &&
      row !== undefined &&
      lostBySwitch(way.suite, row) === undefined
    ) {
      manage.makeDefault(way.suite, row);
      return;
    }
    setShown({ account, entry, way: way.suite.id });
  };

  const switchOn = (way: Entrance) => {
    setSwitching({ ...switching, [way.suite.id]: Date.now() });
  };

  const given = open?.given ?? NOTHING_ASKED;
  const replaces = isReplacing(suite, own, at, flow);
  const picked = pickedApp(service, apps, flow);
  const about = flow !== undefined && (
    <>
      {replaces && <TakesItsPlace />}
      <AboutSignIn
        app={picked}
        flow={flow}
        givenFor={(leftOut) => givenNow(at, flow, leftOut)}
        onChoose={() => {
          happen({ type: "back" });
        }}
        onLess={(less, seen) => {
          const without = { ...flow, leftOut: less.leftOut };
          start(entrance, without, less, open?.own, seen);
        }}
        onTakeOut={(ids) => {
          happen({ ids, type: "left-out" });
        }}
        reviewed={reviewed}
        row={own}
        saidLater={addressToCheck(service, appNow(service, apps, flow), beside)}
        suite={suite}
      />
    </>
  );
  return (
    <>
      <AccountsRow
        about={beside && about}
        entrances={entrances}
        inDialog={started && !beside ? suite.id : undefined}
        logo={logo}
        manage={manage}
        now={now}
        onAdd={() => {
          begin(main);
        }}
        onCancel={cancel}
        onFix={fix}
        onGive={(way, account, wanted) => {
          setNeeds({
            account,
            asked: wanted,
            needs: "ahead",
            way: way.suite.id,
          });
        }}
        onMenu={choose}
        onOffer={(way, account) => {
          begin(way, undefined, account);
        }}
        onOwnBrowser={bring}
        onStart={onStart}
        onSwitchOn={switchOn}
        saidIn={flow === undefined ? undefined : suite.id}
        switching={switching}
      />
      {flow !== undefined && !beside && (
        <AccountDialog
          about={about}
          account={own && calledIn(suite, own)}
          addressAbove={addressSaid(picked, reviewed) !== undefined}
          apps={apps}
          attempt={attemptOf(entrance)}
          before={open?.given?.asked}
          blockedAction={blockedAction(entrance, close)}
          brought={brought}
          flow={flow}
          logo={logo}
          onClose={close}
          onConnect={(typed) => {
            const all = withAppAccount(typed, open?.appAccount);
            start(
              entrance,
              flow,
              open?.adds === true
                ? { ...all, turnsOn: turnedOn(service.uses, all.leftOut) }
                : all,
              open?.own
            );
          }}
          onHappen={happen}
          onOpenAgain={() => {
            start(entrance, flow, given, open?.own);
          }}
          onPage={({ does }) => {
            if (does === "switch-on") {
              switchOn(entrance);
            }
          }}
          onSaveApp={saveApp}
          replaces={replaces}
          onWay={(way) => {
            begin(entranceOf(way));
          }}
          openTab={page.openTab}
          retry={
            afterGone(isGone, () => {
              begin(entrance);
            }) ??
            partAgain(given, () => {
              if (own !== undefined) {
                startPart(entrance, own);
              }
            })
          }
          saving={isInert}
          service={service}
          signsInNext={signsInNext}
        />
      )}
      <OpenOnAccount
        entranceOf={entranceOf}
        give={give}
        logo={logo}
        manage={manage}
        needs={needs}
        onClose={() => {
          setNeeds(undefined);
          setShown(undefined);
        }}
        onTurnOn={(way, row, more, seen) => {
          const first = openFor(way.suite, row, undefined, more);
          start(way, first, more, row.account, seen);
        }}
        shown={shown}
      />
    </>
  );
};
