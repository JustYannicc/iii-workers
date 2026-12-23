// The buttons of a sign-in that may open in iii's browser (here.ts): the new-tab mark only where a
// tab of the person's own opens, a private tab beside what opens there, and after a sign-in there
// was refused or ran out, the same sign-in in a new tab instead. Each click goes to the page.
import { Button } from "console-blocks/ui/button";
import { FieldError } from "console-blocks/ui/field";
import { ExternalLink } from "lucide-react";
import { useContext } from "react";

import type { Start } from "./actions.ts";
import { ReadinessContext, goesHere, opensTab } from "./here.ts";
import { accountTitle, reconnectPlace, rowTitle } from "./look.ts";
import type { Opener } from "./sign-in-tab.ts";
import type { AccountRow, Action, SuiteRow } from "./suites.ts";
import type { SignInCode } from "./waiting.ts";

/**
 * The new-tab mark on a button whose sign-in opens a tab of the person's own; nothing on one that
 * opens in iii's browser (a suite connect says can) or its Browser panel (a web account's).
 */
export const NewTab = ({
  suite,
  action,
}: {
  suite: SuiteRow;
  action: Action;
}) =>
  opensTab(useContext(ReadinessContext), suite, action) ? (
    <ExternalLink aria-hidden data-icon="inline-start" />
  ) : null;

/**
 * The quieter choice beside a sign-in that opens in iii's browser: the same sign-in in a private
 * tab there, for signing in as another account than the one the browser knows. Nothing where that
 * sign-in cannot open there.
 */
export const PrivateTab = ({
  suite,
  action,
  label,
  onStart,
}: {
  suite: SuiteRow;
  action: Action;
  /** What it does, for a screen reader: the button beside it names the sign-in. */
  label: string;
  onStart: Start;
}) =>
  goesHere(useContext(ReadinessContext), suite, action, "private") ? (
    <Button
      aria-label={label}
      onClick={() => {
        onStart(suite, action, "private");
      }}
      size="sm"
      variant="link"
    >
      Use a private tab
    </Button>
  ) : null;

/** Whether a form was sent by its private-tab button. */
export const sentPrivately = (event: Event): boolean =>
  event instanceof SubmitEvent &&
  event.submitter?.getAttribute("value") === "private";

/** The buttons that go on to the provider: in a tab, and in a private one where there is one. */
export const ContinueButtons = ({
  suite,
  action,
  label,
}: {
  suite: SuiteRow;
  action: Action;
  label: string;
}) => {
  const readiness = useContext(ReadinessContext);
  return (
    <>
      <Button type="submit">
        <NewTab action={action} suite={suite} />
        {label}
      </Button>
      {goesHere(readiness, suite, action, "private") && (
        <Button name="way" type="submit" value="private" variant="secondary">
          Use a private tab
        </Button>
      )}
    </>
  );
};

/** The sign-in on an account row that needs its person. */
export const AccountSignIn = ({
  row,
  suite,
  onStart,
}: {
  row: AccountRow;
  suite: SuiteRow;
  onStart: Start;
}) => {
  const renewal = row.again;
  if (renewal === undefined || !reconnectPlace(suite, row).onRow) {
    return null;
  }
  const { title } = accountTitle(row);
  // Beside Check again, another sign-in is the lesser choice.
  const lesser = row.unconfirmed !== undefined;
  const again =
    (suite.takes === "web" || suite.signInWith !== undefined) && row.needsPerson
      ? "Sign in again"
      : "Reconnect";
  return (
    <>
      <Button
        aria-label={`${again} for ${title} at ${suite.name}`}
        onClick={() => {
          onStart(suite, renewal);
        }}
        size="sm"
        variant={lesser ? "outline" : "default"}
      >
        <NewTab action={renewal} suite={suite} />
        {again}
      </Button>

      <PrivateTab
        action={renewal}
        label={`${again} for ${title} at ${suite.name} in a private tab`}
        onStart={onStart}
        suite={suite}
      />
    </>
  );
};

/**
 * Why a sign-in could not finish, and, where it was one in iii's browser that was refused or ran
 * out, the same sign-in in a new tab of the person's own instead.
 */
export const HereProblem = ({
  suite,
  problem,
  instead,
  onStart,
}: {
  suite: SuiteRow;
  problem: string;
  instead: Action | undefined;
  onStart: Start;
}) =>
  instead === undefined ? (
    <FieldError>{problem}</FieldError>
  ) : (
    <div className="flex flex-wrap items-center gap-2">
      <FieldError className="min-w-0 flex-1 basis-48">{problem}</FieldError>
      <Button
        aria-label={`Open the ${suite.name} sign-in in a new tab instead`}
        onClick={() => {
          onStart(suite, instead, "tab");
        }}
        size="sm"
        variant="outline"
      >
        <ExternalLink aria-hidden data-icon="inline-start" />
        Open in a new tab instead
      </Button>
    </div>
  );

/** Where the person finishes a sign-in the row waits for. */
const waitingWords = (
  suite: SuiteRow,
  here: boolean,
  onContinue: (() => void) | undefined,
  checking: boolean,
  starting: boolean
) => {
  if (checking) {
    return onContinue === undefined
      ? "Still checking your sign-in. One moment."
      : "Still checking your sign-in. One moment. If the Browser panel still asks you for something, do that first. If nothing happens, press “I'm signed in” again.";
  }
  if (onContinue !== undefined) {
    return "Use the Browser panel to sign in. This page updates by itself once you're in. If it doesn't, press “I'm signed in”.";
  }
  if (suite.byCode === true) {
    return starting
      ? `Getting a code from ${approverOf(suite)}.`
      : `Waiting for ${approverOf(suite)} to confirm the sign-in.`;
  }
  return here
    ? "Finish in the Browser panel. This page updates when you are done."
    : "Finish in the sign-in tab. That tab shows any problem.";
};

/** A row's sign-in by code: its code, or that it is on its way. None for one another page started. */
export type RowCode = SignInCode | "starting" | undefined;

/** What the person does with the code on the provider's page. */
const USE: Record<SignInCode["use"], string> = {
  check: "check that it shows this code and approve the sign-in.",
  enter: "sign in there and enter this code.",
  if_asked:
    "sign in there and allow this connection. If it asks for a code, it is:",
};

/** Whose page approves a suite's sign-in by code: another company's, or its own. */
const approverOf = (suite: SuiteRow) => suite.signInWith ?? suite.name;

/**
 * The code for the provider, and the button to the provider's own page. This page opens that tab
 * itself, so one the provider sends back to connect can close itself again.
 */
const CodeToApprove = ({
  code: { code, link, use },
  openTab,
  suite,
}: {
  code: SignInCode;
  openTab: () => Opener;
  suite: SuiteRow;
}) => {
  const opens = `Open ${approverOf(suite)}'s page`;
  return (
    <>
      <span className="flex min-w-0 flex-1 basis-48 flex-col gap-1">
        <span>
          {opens}, {USE[use]}
        </span>
        <code className="text-lg font-semibold tracking-wider break-all">
          {code}
        </code>
      </span>
      <Button
        nativeButton={false}
        render={
          <a
            aria-label={opens}
            href={link}
            onClick={(event) => {
              const tab = openTab().open("", "_blank");
              // The browser refused: the link opens as any other.
              if (tab === null) {
                return;
              }
              event.preventDefault();
              tab.opener = null;
              tab.location.replace(link);
            }}
            rel="noopener noreferrer"
            target="_blank"
          />
        }
        size="sm"
      >
        <ExternalLink aria-hidden data-icon="inline-start" />
        {opens}
      </Button>
    </>
  );
};

export const SignInProgress = ({
  checking = false,
  code,
  openTab,
  retry,
  undo,
  onStart,
  suite,
  here,
  onStopWaiting,
  onContinue,
}: {
  /** Whether the site is being asked if the sign-in worked: nothing here starts another. */
  checking?: boolean;
  /** What a sign-in by code shows in place of where to finish it. */
  code?: RowCode;
  /** Opens a tab in the click, for the provider's page of a sign-in by code. */
  openTab: () => Opener;
  retry: Action | undefined;
  undo: Action | undefined;
  onStart: Start;
  suite: SuiteRow;
  /** Whether the sign-in opened in iii's browser. */
  here: boolean;
  onStopWaiting: (suite: SuiteRow) => void;
  /** A web account signing in in iii's Browser panel: Continue once it is done there. */
  onContinue: (() => void) | undefined;
}) => {
  if (undo !== undefined) {
    const who = rowTitle(suite, undo.input.account);
    // Which account, where the suite has more than one.
    const which =
      who === undefined || suite.accounts.length < 2
        ? `${suite.name} sign-in`
        : `${suite.name} sign-in for ${who}`;
    return (
      <div className="bg-muted flex flex-wrap items-center gap-2 rounded-lg px-3 py-2 text-sm">
        <span className="min-w-0 flex-1 basis-48">
          Finished too soon? Reopen the {which}.
        </span>
        <Button
          aria-label={`Reopen the ${which}`}
          onClick={() => {
            onStart(suite, undo);
          }}
          size="sm"
          variant="outline"
        >
          Reopen the sign-in
        </Button>
      </div>
    );
  }
  return (
    <div className="bg-muted flex flex-wrap items-center gap-2 rounded-lg px-3 py-2 text-sm">
      {code === undefined || code === "starting" ? (
        <span className="min-w-0 flex-1 basis-48">
          {waitingWords(suite, here, onContinue, checking, code === "starting")}
        </span>
      ) : (
        <CodeToApprove code={code} openTab={openTab} suite={suite} />
      )}
      {onContinue !== undefined && (
        <Button
          aria-label={`I'm signed in to ${suite.name}`}
          onClick={onContinue}
          size="sm"
        >
          I&apos;m signed in
        </Button>
      )}
      {retry !== undefined && (
        <Button
          aria-label={`Try the ${suite.name} sign-in again`}
          size="sm"
          onClick={() => {
            onStart(suite, retry, "tab");
          }}
        >
          Try again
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
};
