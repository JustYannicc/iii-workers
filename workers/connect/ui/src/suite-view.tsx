// One suite's row, as settings-04's Integrations draws one: its logo, its name and status, the
// one thing to do next, and under it each account. Every click hands an Action to the page, which
// opens the sign-in in iii's browser where it can and in a tab of its own where not; a key or an
// OAuth app is given in a sheet. A stored description without a sign-in has only a confirmed removal.

import { ConnectionRow } from "console-blocks/blocks/settings";
import { Button } from "console-blocks/ui/button";
import { useAtomValue } from "iii-effect-ui/react";
import { useContext, useState } from "react";
import type { ReactNode } from "react";

import { AccountItem } from "./account-row.tsx";
import { appSend, keySend } from "./actions.ts";
import type { Give, Start } from "./actions.ts";
import { AddAccount, KeyAdder, SiteSignIn } from "./add-account.tsx";
import { ticksAgain } from "./choices.ts";
import { AfterRefusal, OpenChecklist } from "./choose-services.tsx";
import type { Choosing } from "./choose-services.tsx";
import { declaredLines, startReplacing, waitsOnKey } from "./declared.ts";
import { saysOldWorks } from "./failure-words.ts";
import { ReadinessContext, goesHere, hereNotes } from "./here.ts";
import { ImportAccount } from "./import-account.tsx";
import { QUIET, noteOf, suiteLook } from "./look.ts";
import type { Manage } from "./manage.tsx";
import { nextStep, rightsWords, rowOffers } from "./next-step.ts";
import { OAuthApps } from "./oauth-apps.tsx";
import { OAuthClientPicker, useClientChoice } from "./oauth-client-picker.tsx";
import { useOneSend } from "./one-send.ts";
import { OtherWays } from "./other-ways.tsx";
import { useRowDialogs } from "./row-dialogs.ts";
import { AppSheet } from "./sheets.tsx";
import {
  HereProblem,
  NewTab,
  PrivateTab,
  SignInProgress,
} from "./sign-in-buttons.tsx";
import type { RowCode } from "./sign-in-buttons.tsx";
import type { Opener } from "./sign-in-tab.ts";
import { askedLast } from "./state.ts";
import { SuiteLogo } from "./suite-logo.tsx";
import {
  anotherLabel,
  appKnowsAddress,
  clientsAt,
  firstSignIn,
  givenSite,
  startsWithApp,
} from "./suites.ts";
import type { Action, SuiteRow } from "./suites.ts";
import { useWebChoices, WebChoices } from "./web-choices.tsx";

/** Connects the key saved before, once: inert until connect has answered. */
const SavedKeyButton = ({ suite, give }: { suite: SuiteRow; give: Give }) => {
  const { busy, inFlight, send } = useOneSend();
  // The page's guard too: a row drawn again while its send is pending stays inert.
  const pending = give.pending(keySend(suite));
  return (
    <Button
      disabled={busy || pending}
      onClick={() => {
        if (!inFlight() && !pending) {
          void send(async () => {
            await give.linkKey(suite, {});
          });
        }
      }}
      size="sm"
    >
      Connect the saved key
    </Button>
  );
};

/** The row's buttons for a suite with no account yet. */
const FirstActions = ({
  suite,
  give,
  onStart,
  problem,
  onSetUp,
  onChoose,
}: {
  suite: SuiteRow;
  give: Give;
  onStart: Start;
  problem: string | null;
  onSetUp: () => void;
  /** Opens the checklist of the suite's services. */
  onChoose: () => void;
}) => {
  if (suite.notYet !== undefined || suite.cannotStart !== undefined) {
    return null;
  }
  if (suite.needsApp !== undefined) {
    return (
      <Button onClick={onSetUp} size="sm">
        Set up the app
      </Button>
    );
  }
  if (suite.keyHere?.saved === true) {
    return <SavedKeyButton give={give} suite={suite} />;
  }
  if (suite.keyHere !== undefined) {
    return (
      <KeyAdder give={give} label="first" problem={problem} suite={suite} />
    );
  }
  // A sign-in whose address is each account's own asks for it, unless its app says it.
  if (suite.asksSite !== undefined && givenSite(suite) === undefined) {
    return <SiteSignIn first onStart={onStart} suite={suite} />;
  }
  if (suite.choices !== undefined) {
    return (
      <Button onClick={onChoose} size="sm">
        Connect {suite.name}
      </Button>
    );
  }
  return (
    <Button
      onClick={() => {
        onStart(suite, firstSignIn(suite));
      }}
      size="sm"
    >
      <NewTab action={firstSignIn(suite)} suite={suite} />
      {suite.signInWith === undefined
        ? `Connect ${suite.name}`
        : `Sign in with ${suite.signInWith}`}
    </Button>
  );
};

/** The row's buttons, or none: a held declared row offers no key to paste and nothing to connect. */
const rowActions = ({
  suite,
  give,
  start,
  problem,
  setUp,
  choose,
}: {
  suite: SuiteRow;
  give: Give;
  start: Start;
  problem: string | null;
  setUp: () => void;
  choose: () => void;
}): ReactNode => {
  const offers = rowOffers(suite);
  if (offers === "none") {
    return null;
  }
  if (offers === "first") {
    return (
      <FirstActions
        give={give}
        onChoose={choose}
        onSetUp={setUp}
        onStart={start}
        problem={problem}
        suite={suite}
      />
    );
  }
  // Another account is added under the accounts, where the person looks for it (SuiteView).
  return offers === "another" ? null : (
    <Button onClick={setUp} size="sm">
      Set up the app
    </Button>
  );
};

const Alternatives = ({
  suite,
  give,
  manage,
  start,
  problem,
  renderWay,
}: {
  suite: SuiteRow;
  give: Give;
  manage: Manage;
  start: Start;
  problem: string | null;
  renderWay: (way: SuiteRow) => ReactNode;
}) => {
  const readiness = useContext(ReadinessContext);
  const first =
    rowOffers(suite) === "first" &&
    suite.notYet === undefined &&
    suite.cannotStart === undefined &&
    suite.needsApp === undefined;
  const paste = first && suite.keyHere?.saved === true;
  const bringIn = first && suite.importHere !== undefined;
  const privately =
    first &&
    // The checklist has its own private-tab button.
    suite.choices === undefined &&
    (suite.asksSite === undefined || givenSite(suite) !== undefined) &&
    goesHere(readiness, suite, firstSignIn(suite), "private");
  if (suite.otherWays === undefined && !paste && !bringIn && !privately) {
    return null;
  }
  return (
    <OtherWays suite={suite} renderWay={renderWay}>
      {paste && (
        <KeyAdder give={give} label="paste" problem={problem} suite={suite} />
      )}
      {privately && (
        <PrivateTab
          action={firstSignIn(suite)}
          label={`Connect ${suite.name} in a private tab`}
          onStart={start}
          suite={suite}
        />
      )}
      {bringIn && <ImportAccount manage={manage} suite={suite} />}
    </OtherWays>
  );
};

/** Every service by name; once accounts say which they have on, the row does not list the rest. */
const servicesText = (suite: SuiteRow) => {
  const text = suite.services.map((service) => service.name).join(", ");
  return text === suite.name ||
    (suite.choices !== undefined && suite.accounts.length > 0)
    ? undefined
    : text;
};

/**
 * The suite's last sign-in for several services, and whether to offer it with less: while it
 * waits, since a provider that refuses may send nobody back, and once it ended as a refusal does.
 */
const useAsked = (suite: SuiteRow, waiting: boolean) => {
  const last = useAtomValue(askedLast).get(suite.id);
  return {
    asked: last?.input,
    offered: waiting || last?.refused === true ? last?.input : undefined,
  };
};

type AskedSignIn = ReturnType<typeof useAsked>["asked"];

const suiteHeading = (suite: SuiteRow, secondary = false) =>
  secondary ? (
    "Another way to connect"
  ) : (
    <h3 className="inline text-sm font-medium">{suite.name}</h3>
  );

const reopenFor = (suite: SuiteRow, undo: Action | undefined) =>
  suite.cannotStart !== undefined ||
  suite.accounts.some(
    (row) =>
      row.account === undo?.input.account &&
      (!row.needsPerson || row.unconfirmed !== undefined)
  )
    ? undefined
    : undo;

/**
 * Whether an account's own row says this already, beside what can be done about it, or by now says
 * otherwise: that session has ended since.
 */
const saidOnRow = (suite: SuiteRow, problem: string) =>
  suite.accounts.some((row) => {
    const note = noteOf(suite, row);
    return (
      (row.unconfirmed !== undefined &&
        note !== undefined &&
        problem.endsWith(note)) ||
      (row.needsPerson && saysOldWorks(problem))
    );
  });

/**
 * The rows while the sign-in of `account` is being checked: none of them starts another, which
 * would end it. The account it is open for goes on saying so, and can still start it over.
 */
const settling = (suite: SuiteRow, account: string | undefined): SuiteRow => ({
  ...suite,
  accounts: suite.accounts.map(({ unconfirmed: _kept, openSignIn, ...row }) => {
    const still = {
      ...row,
      again: undefined,
      settling: true as const,
      turnOn: [],
    };
    if (openSignIn === undefined) {
      return still;
    }
    return {
      ...still,
      openSignIn:
        row.account === account
          ? { ...openSignIn, checking: true as const }
          : openSignIn,
    };
  }),
});

const connectionStatus = (suite: SuiteRow) => {
  const { status, label } = suiteLook(suite);
  return label === undefined ? { status } : { status, statusLabel: label };
};

const offersAnother = (suite: SuiteRow, paired: boolean) =>
  !paired &&
  suite.apart !== true &&
  suite.accounts.length > 0 &&
  rowOffers(suite) === "another";

/** Only a first, unambiguous Connect can confirm the account and app shown on the row. */
const firstConsent = (
  suite: SuiteRow,
  choice: string | undefined,
  external: boolean
) => {
  const selected = clientsAt(suite).filter((app) =>
    choice === undefined ? app.isDefault : app.ref === choice
  );
  return selected.length === 1 &&
    suite.choices === undefined &&
    suite.accounts.length === 0 &&
    !waitsOnKey(suite, undefined) &&
    external &&
    rowOffers(suite) === "first"
    ? selected[0]?.firstSignIns?.find(
        (item) =>
          item.service === suite.connect.input.service &&
          item.account === "main" &&
          item.moves.length === 0 &&
          item.services.length === 1
      )
    : undefined;
};

const consentLine = (first: ReturnType<typeof firstConsent>) =>
  first === undefined ? null : (
    <p className={QUIET}>
      {first.services[0]} · {first.client} · {first.address}
    </p>
  );

/** Under a suite's row: the sign-in it waits for, its accounts, and what went wrong. */
const SuiteAccounts = ({
  another,
  asked,
  checkedAccount,
  checking,
  code,
  openTab,
  give,
  here,
  instead,
  manage,
  offered,
  onChoose,
  onContinue,
  onStopWaiting,
  prepare,
  problem,
  retry,
  start,
  suite,
  undo,
  waiting,
}: {
  /** Whether another account can be added under the ones there. */
  another: boolean;
  /** The suite's last sign-in for several services, and the same while it is offered with less. */
  asked: AskedSignIn;
  offered: AskedSignIn;
  checking: boolean;
  /** The account whose sign-in is being checked. */
  checkedAccount: string | undefined;
  code: RowCode;
  openTab: () => Opener;
  give: Give;
  /** Whether the suite's last sign-in opened in iii's browser. */
  here: boolean;
  instead: Action | undefined;
  manage: Manage;
  onChoose: (choosing: Choosing) => void;
  onContinue: (() => void) | undefined;
  onStopWaiting: (suite: SuiteRow) => void;
  prepare: (action: Action) => Action;
  problem: string | null;
  retry: Action | undefined;
  start: Start;
  suite: SuiteRow;
  undo: Action | undefined;
  waiting: boolean;
}) => {
  // While the tab still waits, the row offers its Continue, never another sign-in in its place.
  const reopen =
    waiting && onContinue !== undefined ? undefined : reopenFor(suite, undo);
  const shown = checking ? settling(suite, checkedAccount) : suite;
  // The account's own row says that its website sign-in is open, and what to do.
  const onRow = suite.accounts.some((row) => row.openSignIn !== undefined);
  const progress = !onRow && (waiting || reopen !== undefined);
  if (suite.accounts.length === 0 && !progress && problem === null) {
    return null;
  }
  return (
    <div className="flex flex-col gap-2 pb-4 @md:pl-13">
      {progress && (
        <SignInProgress
          checking={checking}
          code={code}
          openTab={openTab}
          retry={checking ? undefined : retry}
          undo={reopen}
          onStart={start}
          here={here}
          onContinue={onContinue}
          onStopWaiting={onStopWaiting}
          suite={suite}
        />
      )}
      {!checking && (
        <AfterRefusal
          asked={offered}
          onChoose={onChoose}
          onStart={start}
          prepare={prepare}
          suite={suite}
        />
      )}
      {suite.accounts.length > 0 && (
        <ul className="flex flex-col divide-y rounded-lg border">
          {shown.accounts.map((row) => (
            <AccountItem
              asked={asked}
              give={give}
              key={row.account}
              manage={manage}
              onStart={start}
              prepare={prepare}
              problem={problem}
              row={row}
              suite={suite}
            />
          ))}
        </ul>
      )}
      {!checking && another && (
        <div className="flex flex-wrap items-center gap-2">
          <AddAccount
            give={give}
            manage={manage}
            onChoose={() => {
              onChoose({
                base: { account: anotherLabel(suite) },
                another: true,
              });
            }}
            onStart={start}
            problem={problem}
            suite={suite}
          />
        </div>
      )}
      {suite.cannotStart !== undefined && suite.accounts.length > 0 && (
        <p className={QUIET}>
          Cannot sign in right now. {suite.cannotStart.message}
        </p>
      )}
      {problem !== null && !saidOnRow(suite, problem) && (
        <HereProblem
          instead={instead}
          onStart={start}
          problem={problem}
          suite={suite}
        />
      )}
    </div>
  );
};

/** What the sign-in gives iii, in the row's own text colour: it is read before the code is used. */
const Rights = ({ suite, waiting }: { suite: SuiteRow; waiting: boolean }) => {
  const words = rightsWords(suite, waiting);
  return words === undefined ? null : (
    <p className="text-sm text-pretty">{words}</p>
  );
};

export const SuiteView = ({
  routeAction,
  secondary,
  renderWay,
  undo,
  suite,
  waiting,
  retry,
  problem,
  clickedHere,
  code,
  openTab,
  fallen,
  give,
  manage,
  onStart,
  onStopWaiting,
  onContinue,
  checking = false,
  checkedAccount,
}: {
  suite: SuiteRow;
  secondary?: boolean;
  routeAction?: ReactNode;
  waiting: boolean;
  retry?: Action | undefined;
  undo: Action | undefined;
  renderWay: (way: SuiteRow) => ReactNode;
  problem: string | null;
  /** The suite's last sign-in click that went to iii's browser, if its last one did. */
  clickedHere?: Action | undefined;
  /** For a sign-in waiting to be approved with a code: the code and the provider's page. */
  code?: RowCode;
  /** Opens a tab in the click, for the provider's page of that sign-in. */
  openTab: () => Opener;
  /** Whether that sign-in was refused or ran out, so the row offers it in a new tab instead. */
  fallen: boolean;
  give: Give;
  manage: Manage;
  onStart: Start;
  onStopWaiting: (suite: SuiteRow) => void;
  /** For a web account signing in in iii's Browser panel: Continue, as the panel's banner. */
  onContinue?: (() => void) | undefined;
  /** Whether that sign-in is being checked, after Continue was pressed. */
  checking?: boolean;
  /** The account whose sign-in is being checked. */
  checkedAccount?: string | undefined;
}) => {
  const choices = useWebChoices(suite);
  const [settingUp, setSettingUp] = useState(false);
  // Whether this form's own save goes on to the checklist.
  const [choosesNext, setChoosesNext] = useState(false);
  const choice = useClientChoice(suite);
  // The checklist of a first account, or of a sign-in the provider refused.
  const [choosing, setChoosing] = useState<Choosing>();
  const { asked, offered } = useAsked(suite, waiting);
  const prepare = (action: Action) => choice.take(suite, action);
  // A sign-in over a key connect did not write asks the person first (startReplacing).
  const { confirm } = useRowDialogs();
  const readiness = useContext(ReadinessContext);
  const first = firstConsent(
    suite,
    choice.value,
    !goesHere(readiness, suite, suite.connect, "here")
  );
  const start: Start = (row, action, way = "here") => {
    const picked = choice.take(
      row,
      first !== undefined && action === suite.connect
        ? { ...action, first }
        : action
    );
    const chosen: Action =
      row.id === suite.id &&
      appKnowsAddress(suite, picked, picked.input.client_ref)
        ? { ...picked, confirmed: true }
        : picked;
    void startReplacing(
      row,
      chosen,
      row.providerTab === true || goesHere(readiness, row, chosen, way),
      async (title) =>
        await confirm({
          confirmLabel: "Replace",
          description: "This sign-in's key takes its place.",
          title,
          tone: "danger",
        }),
      async (account, service) => await give.consent(row, account, service),
      (sent) => {
        onStart(row, choices.choose(sent), way);
      }
    );
  };
  // The app was given (here or in another tab): the sheet is done, and stays shut if it is needed again.
  if (settingUp && suite.needsApp === undefined) {
    setSettingUp(false);
    setChoosesNext(false);
    // A save refused here leaves why: the app then came from another tab.
    if (choosesNext && problem === null) {
      setChoosing({ base: {} });
    }
  }
  // Why its sign-in opens in a new tab, said quietly under the row; and after one in iii's browser
  // failed, the same in a new tab instead.
  const { instead, why } = hereNotes(
    readiness,
    suite,
    problem,
    clickedHere,
    fallen
  );
  // A suite with accounts still says when its app is missing.
  const step = nextStep(suite);
  const actions = choices.paired
    ? null
    : rowActions({
        give,
        problem,
        choose: () => {
          setChoosing({ base: {}, ticked: ticksAgain(asked) });
        },
        setUp: () => {
          setSettingUp(true);
        },
        start,
        suite,
      });
  return (
    <>
      <ConnectionRow
        actions={checking ? null : (routeAction ?? actions)}
        className="pt-4 pb-3"
        description={servicesText(suite)}
        logo={<SuiteLogo suite={suite} />}
        name={suiteHeading(suite, secondary)}
        {...connectionStatus(suite)}
      >
        {consentLine(first)}
        {declaredLines(suite).map((line) => (
          <p className={QUIET} key={line}>
            {line}
          </p>
        ))}
        {step !== null && <p className={QUIET}>{step}</p>}
        {why !== undefined && <p className={QUIET}>{why}</p>}
        <Rights suite={suite} waiting={code !== undefined} />
      </ConnectionRow>
      <WebChoices
        choices={choices}
        suite={suite}
        start={start}
        waiting={waiting}
      />
      <OAuthApps give={give} problem={problem} suite={suite} />
      <OAuthClientPicker
        onChange={choice.handleChange}
        suite={suite}
        value={choice.value}
      />
      <Alternatives
        suite={suite}
        give={give}
        manage={manage}
        start={start}
        problem={problem}
        renderWay={renderWay}
      />
      <SuiteAccounts
        another={offersAnother(suite, choices.paired)}
        asked={asked}
        checkedAccount={checkedAccount}
        checking={checking}
        code={code}
        openTab={openTab}
        give={give}
        here={clickedHere !== undefined}
        instead={instead}
        manage={manage}
        offered={offered}
        onChoose={setChoosing}
        onContinue={onContinue}
        onStopWaiting={onStopWaiting}
        prepare={prepare}
        problem={problem}
        retry={retry}
        start={start}
        suite={suite}
        undo={undo}
        waiting={waiting}
      />
      <OpenChecklist
        choosing={choosing}
        manage={manage}
        onClose={() => {
          setChoosing(undefined);
        }}
        onStart={start}
        prepare={prepare}
        suite={suite}
      />
      {suite.notYet === undefined && suite.needsApp !== undefined && (
        <AppSheet
          onOpenChange={(open) => {
            setSettingUp(open);
            setChoosesNext(false);
          }}
          onSave={async (app) => {
            const starts = startsWithApp(suite);
            // A suite of several services asks which ones before it signs in.
            setChoosesNext(starts && suite.choices !== undefined);
            await (starts && suite.choices === undefined
              ? give.saveAppAndSignIn(suite, app)
              : give.saveApp(suite, app));
          }}
          open={settingUp}
          pending={give.pending(appSend(suite))}
          problem={problem}
          suite={suite}
        />
      )}
    </>
  );
};
