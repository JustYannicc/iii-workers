// The sheets a suite's forms open in: the OAuth app's and a key's, each the kit's form in a sheet
// (forms-02's FormSheet, with the form its own: both forms keep their secret's field out of React,
// so they draw their own <form> and the sheet only frames it). A sheet's content goes when it
// closes, and the form's secret field with it, blanked.
import { CopyButton } from "console-blocks/blocks/settings";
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
import type { ReactNode } from "react";

import { AppNeeded } from "./app-needed.tsx";
import type { AppControls, AppInput } from "./app-needed.tsx";
import { KeyForm } from "./key-form.tsx";
import type { KeyInput } from "./key-form.tsx";
import type { SuiteRow } from "./suites.ts";

/** The kit's controls the forms are drawn with. */
export const KIT_CONTROLS: AppControls = {
  Button,
  Copy: CopyButton,
  Input,
};

/** A sheet around a form that draws its own <form>. */
const FormFrame = ({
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
}) => (
  <Sheet onOpenChange={onOpenChange} open={open}>
    <SheetContent className="sm:max-w-md">
      <SheetHeader>
        <SheetTitle>{title}</SheetTitle>
        {description === undefined ? null : (
          <SheetDescription>{description}</SheetDescription>
        )}
      </SheetHeader>
      {children}
    </SheetContent>
  </Sheet>
);

/** What connect said of the suite's last try, under the form's fields. */
const Said = ({ problem }: { problem: string | null }) =>
  problem === null ? null : <FieldError>{problem}</FieldError>;

/** The OAuth app's form in a sheet; it closes itself once the instance has the app. */
export const AppSheet = ({
  suite,
  open,
  onOpenChange,
  problem,
  onSave,
}: {
  suite: SuiteRow;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  problem: string | null;
  onSave: (app: AppInput) => void;
}) => (
  <FormFrame
    onOpenChange={onOpenChange}
    open={open}
    title={`Set up the ${suite.name} app`}
  >
    <AppNeeded
      controls={KIT_CONTROLS}
      footer={<Said problem={problem} />}
      onSave={onSave}
      suite={suite}
    />
  </FormFrame>
);

/** A key's form in a sheet; the caller closes it once the account is connected. */
export const KeySheet = ({
  suite,
  open,
  onOpenChange,
  problem,
  onLink,
}: {
  suite: SuiteRow;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  problem: string | null;
  onLink: (key: KeyInput) => void;
}) => (
  <FormFrame
    onOpenChange={onOpenChange}
    open={open}
    title={`Connect ${suite.name}`}
  >
    <KeyForm
      controls={KIT_CONTROLS}
      footer={<Said problem={problem} />}
      onLink={onLink}
      suite={suite}
    />
  </FormFrame>
);
