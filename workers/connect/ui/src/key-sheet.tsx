// When a key's sheet is open, and the button that opens it: apart from the confirm a paste over a
// key kept elsewhere asks (add-account.tsx), so a test draws them as the page does.
import { Button } from "console-blocks/ui/button";
import { useState } from "react";

import { pasteWords, waitsOnPage } from "./declared.ts";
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
export type KeyButtonLabel = "first" | "paste" | "reconnect" | "replace";

export const KeyButton = ({
  suite,
  label,
  account,
  onClick,
}: {
  suite: SuiteRow;
  label: KeyButtonLabel;
  account?: string;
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
  if (label === "replace") {
    return (
      <Button
        aria-label={`Replace the key of ${account ?? ""} at ${suite.name}`}
        onClick={onClick}
        size="sm"
        variant="outline"
      >
        Replace key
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
