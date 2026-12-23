// A key's button and sheet on a row, and what a paste from it sends: everything of a key's adder
// but the confirm a paste over a key kept elsewhere asks, which is iii's console's own
// (add-account.tsx), so a test draws it as the page does.
import { Button } from "console-blocks/ui/button";
import { Plus } from "lucide-react";
import { useState } from "react";
import type { ReactNode } from "react";

import { keySend } from "./actions.ts";
import type { Give } from "./actions.ts";
import { pasteKey, pasteWords, waitsOnPage } from "./declared.ts";
import type { AskReplace } from "./declared.ts";
import type { KeyInput } from "./key-form.tsx";
import { KeySheet } from "./sheets.tsx";
import { NewTab } from "./sign-in-buttons.tsx";
import type { SuiteRow } from "./suites.ts";

/** Whether a key's sheet is open, and what opens, closes and settles it. */
export interface KeySheetState {
  readonly open: boolean;
  readonly handleOpen: () => void;
  readonly handleOpenChange: (open: boolean) => void;
  /** Connect answered a send from the sheet: it closes when that took the key. */
  readonly answered: () => void;
}

/**
 * A key sheet's state. It closes once connect took a key from it (`problem` is null after the
 * answer; a refusal leaves it open with why), and when the suite moved while it was open: one more
 * account, a key given once given again, or one fewer waiting, here or in another tab.
 */
export const useKeySheet = (
  suite: SuiteRow,
  problem: string | null
): KeySheetState => {
  const mark = `${suite.accounts.length}:${suite.declared?.givenAt ?? ""}:${suite.accounts.filter(waitsOnPage).length}`;
  const [openAt, setOpenAt] = useState<string | null>(null);
  const [settled, setSettled] = useState(false);
  if (openAt !== null && mark !== openAt) {
    setOpenAt(null);
  }
  if (settled) {
    setSettled(false);
    if (problem === null) {
      setOpenAt(null);
    }
  }
  return {
    answered: () => {
      setSettled(true);
    },
    handleOpen: () => {
      setOpenAt(mark);
    },
    handleOpenChange: (next) => {
      setOpenAt(next ? mark : null);
    },
    open: openAt !== null,
  };
};

/** The words and look of a button that opens a key's sheet on a row, or an account's row. */
export type KeyButtonLabel = "first" | "paste" | "reconnect";

export const KeyButton = ({
  suite,
  label,
  account,
  onClick,
}: {
  suite: SuiteRow;
  label: KeyButtonLabel;
  /** The account's title, as its row shows it. */
  account?: string | undefined;
  onClick: () => void;
}) => {
  if (label === "reconnect") {
    return (
      <Button
        aria-label={`Reconnect ${account ?? ""} at ${suite.name}`}
        onClick={onClick}
        size="sm"
      >
        Reconnect
      </Button>
    );
  }
  if (label === "paste") {
    return (
      <Button onClick={onClick} size="sm" variant="link">
        Paste a new key
      </Button>
    );
  }
  return (
    <Button onClick={onClick} size="sm">
      {pasteWords(suite).button}
    </Button>
  );
};

export const AddButton = ({
  suite,
  onClick,
  newTab = false,
}: {
  suite: SuiteRow;
  onClick: () => void;
  /** Whether it opens the sign-in in a tab of its own. */
  newTab?: boolean;
}) => (
  <Button
    aria-label={`Add another ${suite.name} account`}
    onClick={onClick}
    size="sm"
    variant="outline"
  >
    {newTab ? (
      <NewTab action={suite.connect} suite={suite} />
    ) : (
      <Plus aria-hidden data-icon="inline-start" />
    )}
    Add another {suite.name} account
  </Button>
);

/** What a key's sheet is for: a button of its own, another account, or an account's Replace key. */
export type KeyAdderLabel = KeyButtonLabel | "another" | "replace";

export interface KeyAdderProps {
  readonly suite: SuiteRow;
  readonly give: Give;
  readonly problem: string | null;
  /**
   * The button's words and look: the first key's, a new key's beside a saved one (a link, so the
   * saved key stays the one action), another account's, or an account's whose declared copy waits
   * on a key kept elsewhere or that was signed in somewhere else (Reconnect, on its row).
   */
  readonly label: KeyAdderLabel;
  /** Draws what opens the sheet: an account's menu, for Replace key, which has no button here. */
  readonly button?: (open: () => void) => ReactNode;
  /** The account the paste is for, when it is one account's: its copy's name binds the consent. */
  readonly account?: string | undefined;
  /** That account's title, as its row shows it: what its button and sheet name. */
  readonly title?: string | undefined;
}

/**
 * What a paste from a key's sheet sends: for one account's row (Reconnect, Replace key) the key
 * with that account, so connect keeps it there rather than naming an account anew and refusing it
 * as already linked; for any other, the key as it is.
 */
export const sentFor = (
  label: KeyAdderLabel,
  account: string | undefined,
  sent: KeyInput
): KeyInput =>
  (label === "replace" || label === "reconnect") && account !== undefined
    ? { ...sent, account }
    : sent;

/** A key's adder with the person's answer to replacing a key kept elsewhere handed in (`ask`). */
export const KeyAdderView = ({
  suite,
  give,
  problem,
  label,
  account,
  title,
  ask,
  button,
}: KeyAdderProps & { readonly ask: AskReplace }) => {
  const named = title ?? account;
  const sheet = useKeySheet(suite, problem);
  const onLink = async (key: KeyInput) => {
    await pasteKey(
      suite,
      key,
      ask,
      async (whose, service) => await give.consent(suite, whose, service),
      async (sent) => {
        await give.linkKey(suite, sentFor(label, account, sent));
      },
      account
    );
    sheet.answered();
  };
  let opener = button?.(sheet.handleOpen);
  if (label === "another") {
    opener = <AddButton onClick={sheet.handleOpen} suite={suite} />;
  } else if (label !== "replace") {
    opener = (
      <KeyButton
        account={named}
        label={label}
        onClick={sheet.handleOpen}
        suite={suite}
      />
    );
  }
  return (
    <>
      {opener}
      <KeySheet
        onLink={onLink}
        onOpenChange={sheet.handleOpenChange}
        open={sheet.open}
        pending={give.pending(keySend(suite))}
        problem={problem}
        site={suite.accounts.find((row) => row.account === account)?.keySite}
        target={
          label === "replace" || label === "reconnect"
            ? { action: label, title: named ?? suite.name }
            : undefined
        }
        suite={suite}
      />
    </>
  );
};
