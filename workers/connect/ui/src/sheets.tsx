// The sheets a suite's forms open in: the OAuth app's and a key's, each the kit's form in a sheet
// (forms-02's FormSheet, with the form its own: both forms keep their secret's field out of React,
// so they draw their own <form> and the sheet only frames it).
import { CopyButton } from "console-blocks/copy-button";
import { Button } from "console-blocks/ui/button";
import { FieldError } from "console-blocks/ui/field";
import { Input } from "console-blocks/ui/input";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "console-blocks/ui/sheet";
import { useContext, useEffect, useState } from "react";
import type { ReactNode } from "react";

import { AppNeeded } from "./app-needed.tsx";
import type { AppFormControls, AppInput } from "./app-needed.tsx";
import { pasteWords, withPasteAgain } from "./declared.ts";
import { KeyForm } from "./key-form.tsx";
import type { KeyInput } from "./key-form.tsx";
import {
  PANE_CHECK_MS,
  PaneContext,
  UNSEEN_PANE_IDLE_MS,
} from "./pane-visible.ts";
import type { Pane } from "./pane-visible.ts";
import { IDLE_BLANK_MS } from "./secret-field.ts";
import { SiteChoice } from "./site-choice.tsx";
import { startsWithApp } from "./suites.ts";
import type { SuiteRow } from "./suites.ts";

/** The kit's controls the forms are drawn with. */
export const KIT_CONTROLS: AppFormControls = {
  Button,
  Copy: CopyButton,
  Input,
  SiteField: SiteChoice,
};

/**
 * A sheet around a form that draws its own <form>, holding a secret's field. The form is drawn
 * only while the sheet is open and the page's pane is shown: closing the sheet unmounts it at
 * once, which blanks the field (secret-field.ts), rather than keeping it through the sheet's exit
 * transition, where reopening it quickly would bring back the same filled field. While open, it
 * checks that the page's pane is still shown, and closes when it is not (pane-visible.ts).
 */
export const FormFrame = ({
  open,
  onOpenChange,
  title,
  description,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  children: ReactNode;
}) => {
  const pane = useContext(PaneContext);
  const [paneHidden, setPaneHidden] = useState(false);
  // Closed, the sheet starts afresh next time it opens.
  if (!open && paneHidden) {
    setPaneHidden(false);
  }
  useEffect(() => {
    if (!open) {
      return;
    }
    const check = () => {
      if (!pane.shown()) {
        setPaneHidden(true);
        onOpenChange(false);
      }
    };
    check();
    const timer = setInterval(check, PANE_CHECK_MS);
    return () => {
      clearInterval(timer);
    };
  }, [onOpenChange, open, pane]);
  const shown = open && !paneHidden;
  return (
    <Sheet onOpenChange={onOpenChange} open={shown}>
      <SheetContent className="sm:max-w-md">
        <SheetHeader>
          <SheetTitle>{title}</SheetTitle>
          {description === undefined ? null : (
            <SheetDescription>{description}</SheetDescription>
          )}
        </SheetHeader>
        {shown ? children : null}
      </SheetContent>
    </Sheet>
  );
};

/** How long a pasted secret may sit unsent: shorter where the page cannot tell its pane is shown. */
export const idleFor = (pane: Pane): number =>
  pane.canTell ? IDLE_BLANK_MS : UNSEEN_PANE_IDLE_MS;

/** What connect said of the suite's last try, under the form's fields. */
const Said = ({ problem }: { problem: string | null }) =>
  problem === null ? null : <FieldError>{problem}</FieldError>;

/** What saving a suite's app does besides, said on its button; nothing where it only saves. */
const saveWords = (suite: SuiteRow) => {
  if (!startsWithApp(suite)) {
    return {};
  }
  return {
    saveLabel:
      suite.choices === undefined ? "Save and sign in" : "Save and continue",
  };
};

/** The OAuth app's form in a sheet; it closes itself once the instance has the app. */
export const AppSheet = ({
  suite,
  open,
  onOpenChange,
  problem,
  onSave,
  pending,
}: {
  suite: SuiteRow;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  problem: string | null;
  onSave: (app: AppInput) => Promise<void>;
  /** Whether the page has a save of this app in flight already. */
  pending: boolean;
}) => {
  const pane = useContext(PaneContext);
  return (
    <FormFrame
      onOpenChange={onOpenChange}
      open={open}
      title={`Set up the ${suite.name} app`}
    >
      <AppNeeded
        controls={KIT_CONTROLS}
        idleMs={idleFor(pane)}
        footer={<Said problem={problem} />}
        onSave={onSave}
        pending={pending}
        suite={suite}
        {...saveWords(suite)}
      />
    </FormFrame>
  );
};

/** A key's form in a sheet; the caller closes it once the account is connected. */
export const KeySheet = ({
  suite,
  open,
  onOpenChange,
  problem,
  onLink,
  pending,
  site,
  target,
}: {
  suite: SuiteRow;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  problem: string | null;
  /** The address of the account whose key this replaces. */
  site?: string | undefined;
  onLink: (key: KeyInput) => Promise<void>;
  /** Whether the page has a send of this key in flight already. */
  pending: boolean;
  target?: Parameters<typeof pasteWords>[1];
}) => {
  const pane = useContext(PaneContext);
  const words = pasteWords(suite, target);
  return (
    <FormFrame onOpenChange={onOpenChange} open={open} title={words.title}>
      <KeyForm
        controls={KIT_CONTROLS}
        idleMs={idleFor(pane)}
        footer={
          problem === null ? null : (
            <FieldError>
              {suite.keyHere?.labels === undefined
                ? withPasteAgain(problem)
                : problem}
            </FieldError>
          )
        }
        onLink={onLink}
        pending={pending}
        replacing={target !== undefined}
        startSite={site}
        submitLabel={words.button}
        suite={suite}
      />
    </FormFrame>
  );
};
