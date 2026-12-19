// One suite's row, as settings-04's Integrations draws one: its logo, its name and status, the
// one thing to do next, and under it each account. Every click hands an Action to the page, which
// opens the sign-in in iii's browser where it can and in a tab of its own where not; a key or an
// OAuth app is given in a sheet. Nothing here calls the engine.
import { useConfirm } from "@iii-dev/console-ui";
import { ConnectionRow } from "console-blocks/blocks/settings";
import { Button } from "console-blocks/ui/button";
import { useContext, useState } from "react";
import type { ReactNode } from "react";
import { ServiceLogo } from "service-logos/react";

import { AccountItem } from "./account-row.tsx";
import { appSend, keySend } from "./actions.ts";
import type { Give, Start } from "./actions.ts";
import { AddAccount, KeyAdder } from "./add-account.tsx";
import { declaredLines, startReplacing } from "./declared.ts";
import { ReadinessContext, goesHere, hereNotes } from "./here.ts";
import { ImportAccount } from "./import-account.tsx";
import { QUIET, suiteLook } from "./look.ts";
import type { Manage } from "./manage.tsx";
import { useOneSend } from "./one-send.ts";
import { AppSheet } from "./sheets.tsx";
import { HereProblem, NewTab, PrivateTab } from "./sign-in-buttons.tsx";
import type { Action, SuiteRow } from "./suites.ts";

/** The suite's logo, in settings-04's square; its name is written beside it. */
const Logo = ({ suite }: { suite: SuiteRow }) => (
  <span className="flex size-10 shrink-0 items-center justify-center rounded-lg border">
    <ServiceLogo decorative service={suite.id} size={24} />
  </span>
);

/** What a suite says it needs next, in one sentence, or nothing while it works as it is. */
const nextStep = (suite: SuiteRow): string | null => {
  if (suite.notYet !== undefined) {
    return suite.notYet;
  }
  if (suite.needsApp !== undefined) {
    return suite.accounts.length === 0
      ? `Nobody can connect ${suite.name} until this instance has its OAuth app.`
      : "New sign-ins need the OAuth app.";
  }
  // A key given once has no account to link: its declared lines say where it stands.
  if (suite.accounts.length > 0 || suite.declared?.kind === "one_time") {
    return null;
  }
  // A web account's sign-in that cannot start now: why, and no button that cannot work.
  if (suite.cannotStart !== undefined) {
    return `Cannot connect right now. ${suite.cannotStart}`;
  }
  if (suite.keyHere?.saved === true) {
    return `You saved your ${suite.name} key here before. Connect it, or paste a new one.`;
  }
  if (suite.keyHere?.savedUnusable === true) {
    return `The ${suite.name} key you saved before can't be used here: connect sends a key only where it was given. Paste it again.`;
  }
  if (suite.keyHere !== undefined) {
    return suite.keyHere.site === undefined
      ? `No key linked yet. Give the ${suite.name} API key.`
      : `No key linked yet. Give the ${suite.keyHere.site} and the ${suite.name} key.`;
  }
  return suite.takes === "key"
    ? "No key linked yet. Connect opens the form that takes it."
    : "No account connected yet. Connect one so your workers can act as it.";
};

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
  manage,
  onStart,
  problem,
  onSetUp,
}: {
  suite: SuiteRow;
  give: Give;
  manage: Manage;
  onStart: Start;
  problem: string | null;
  onSetUp: () => void;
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
  const bringIn = <ImportAccount manage={manage} suite={suite} />;
  if (suite.keyHere?.saved === true) {
    // One action: the saved key; pasting a new one is the quieter way beside it.
    return (
      <>
        <SavedKeyButton give={give} suite={suite} />
        <KeyAdder give={give} label="paste" problem={problem} suite={suite} />
      </>
    );
  }
  if (suite.keyHere !== undefined) {
    return (
      <KeyAdder give={give} label="first" problem={problem} suite={suite} />
    );
  }
  return (
    <>
      <Button
        onClick={() => {
          onStart(suite, suite.connect);
        }}
        size="sm"
      >
        <NewTab action={suite.connect} suite={suite} />
        {suite.signInWith === undefined
          ? `Connect ${suite.name}`
          : `Sign in with ${suite.signInWith}`}
      </Button>
      <PrivateTab
        action={suite.connect}
        label={`Connect ${suite.name} in a private tab`}
        onStart={onStart}
        suite={suite}
      />
      {bringIn}
    </>
  );
};

/** Where the person finishes a sign-in the row waits for. */
const waitingWords = (here: boolean, onContinue: (() => void) | undefined) => {
  if (onContinue !== undefined) {
    return "Sign in in the Browser panel, then press Continue.";
  }
  return here
    ? "Finish in the Browser panel. This page updates when you are done."
    : "Finish in the tab that opened. This page updates when you are done.";
};

const Waiting = ({
  suite,
  here,
  onStopWaiting,
  onContinue,
}: {
  suite: SuiteRow;
  /** Whether the sign-in opened in iii's browser. */
  here: boolean;
  onStopWaiting: (suite: SuiteRow) => void;
  /** A web account signing in in iii's Browser panel: Continue once it is done there. */
  onContinue: (() => void) | undefined;
}) => (
  <div className="bg-muted flex flex-wrap items-center gap-2 rounded-lg px-3 py-2 text-sm">
    <span className="min-w-0 flex-1 basis-48">
      {waitingWords(here, onContinue)}
    </span>
    {onContinue !== undefined && (
      <Button
        aria-label={`Continue the ${suite.name} sign-in`}
        onClick={onContinue}
        size="sm"
      >
        Continue
      </Button>
    )}
    <Button
      aria-label={`Stop waiting for the ${suite.name} sign-in`}
      onClick={() => {
        onStopWaiting(suite);
      }}
      size="sm"
      variant="outline"
    >
      Stop waiting
    </Button>
  </div>
);

export const SuiteView = ({
  suite,
  waiting,
  problem,
  clickedHere,
  fallen,
  give,
  manage,
  onStart,
  onStopWaiting,
  onContinue,
}: {
  suite: SuiteRow;
  waiting: boolean;
  problem: string | null;
  /** The suite's last sign-in click that went to iii's browser, if its last one did. */
  clickedHere?: Action | undefined;
  /** Whether that sign-in was refused or ran out, so the row offers it in a new tab instead. */
  fallen: boolean;
  give: Give;
  manage: Manage;
  onStart: Start;
  onStopWaiting: (suite: SuiteRow) => void;
  /** For a web account signing in in iii's Browser panel: Continue, as the panel's banner. */
  onContinue?: () => void;
}) => {
  const [settingUp, setSettingUp] = useState(false);
  // A sign-in over a key connect did not write asks the person first (startReplacing).
  const { confirm, dialog } = useConfirm();
  const readiness = useContext(ReadinessContext);
  const start: Start = (row, action, way = "here") => {
    void startReplacing(
      row,
      action,
      goesHere(readiness, row, action, way),
      async (title) =>
        await confirm({
          confirmLabel: "Replace",
          description: "Connect writes this sign-in's key in its place.",
          title,
          tone: "danger",
        }),
      async (account) => await give.consent(row, account),
      (sent) => {
        onStart(row, sent, way);
      }
    );
  };
  // The app was given (here or in another tab): the sheet is done, and stays shut if it is needed again.
  if (settingUp && suite.needsApp === undefined) {
    setSettingUp(false);
  }
  const look = suiteLook(suite);
  // Why its sign-in opens in a new tab, said quietly under the row; and after one in iii's browser
  // failed, the same in a new tab instead.
  const { instead, why } = hereNotes(
    readiness,
    suite,
    problem,
    clickedHere,
    fallen
  );
  const servicesText = suite.services.map((service) => service.name).join(", ");
  // A suite with accounts still says when its app is missing.
  const step = nextStep(suite);
  let actions: ReactNode = null;
  if (suite.accounts.length === 0) {
    actions = (
      <FirstActions
        give={give}
        manage={manage}
        onSetUp={() => {
          setSettingUp(true);
        }}
        onStart={start}
        problem={problem}
        suite={suite}
      />
    );
  } else if (suite.notYet === undefined && suite.cannotStart === undefined) {
    actions =
      // Another account can sign in only once the app is set.
      suite.needsApp === undefined ? (
        <AddAccount
          give={give}
          manage={manage}
          onStart={start}
          problem={problem}
          suite={suite}
        />
      ) : (
        <Button
          onClick={() => {
            setSettingUp(true);
          }}
          size="sm"
        >
          Set up the app
        </Button>
      );
  }
  return (
    <li>
      {dialog}
      <ConnectionRow
        actions={actions}
        className="pt-4 pb-3"
        description={servicesText === suite.name ? undefined : servicesText}
        logo={<Logo suite={suite} />}
        name={<h3 className="inline text-sm font-medium">{suite.name}</h3>}
        status={look.status}
        statusLabel={look.label}
      >
        {declaredLines(suite).map((line) => (
          <p className={QUIET} key={line}>
            {line}
          </p>
        ))}
        {step !== null && <p className={QUIET}>{step}</p>}
        {why !== undefined && <p className={QUIET}>{why}</p>}
      </ConnectionRow>
      {(suite.accounts.length > 0 || waiting || problem !== null) && (
        <div className="flex flex-col gap-2 pb-4 @md:pl-13">
          {suite.accounts.length > 0 && (
            <ul className="flex flex-col divide-y rounded-lg border">
              {suite.accounts.map((row) => (
                <AccountItem
                  give={give}
                  key={row.account}
                  manage={manage}
                  onStart={start}
                  row={row}
                  suite={suite}
                />
              ))}
            </ul>
          )}
          {suite.cannotStart !== undefined && suite.accounts.length > 0 && (
            <p className={QUIET}>
              Cannot sign in right now. {suite.cannotStart}
            </p>
          )}
          {waiting && (
            <Waiting
              here={clickedHere !== undefined}
              onContinue={onContinue}
              onStopWaiting={onStopWaiting}
              suite={suite}
            />
          )}
          {problem !== null && (
            <HereProblem
              instead={instead}
              onStart={start}
              problem={problem}
              suite={suite}
            />
          )}
        </div>
      )}
      {suite.notYet === undefined && suite.needsApp !== undefined && (
        <AppSheet
          onOpenChange={setSettingUp}
          onSave={async (app) => {
            await give.saveApp(suite, app);
          }}
          open={settingUp}
          pending={give.pending(appSend(suite))}
          problem={problem}
          suite={suite}
        />
      )}
    </li>
  );
};
