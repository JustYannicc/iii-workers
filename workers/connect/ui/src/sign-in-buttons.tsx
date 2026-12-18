// The buttons of a sign-in that may open in iii's browser (here.ts): the new-tab mark only where a
// tab of the person's own opens, a private tab beside what opens there, and after a sign-in there
// was refused or ran out, the same sign-in in a new tab instead. Each click goes to the page.
import { Button } from "console-blocks/ui/button";
import { FieldError } from "console-blocks/ui/field";
import { ExternalLink } from "lucide-react";
import { useContext } from "react";

import type { Start } from "./actions.ts";
import { ReadinessContext, goesHere, opensTab } from "./here.ts";
import type { Action, SuiteRow } from "./suites.ts";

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
