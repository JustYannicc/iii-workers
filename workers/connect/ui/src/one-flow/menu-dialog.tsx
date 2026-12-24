// The dialogs an account's menu opens, the same for every service: its name, what it may do, its
// limits, and its removal.
import { Dialog } from "console-blocks/dialog";
import { Button } from "console-blocks/ui/button";
import { Field, FieldLabel } from "console-blocks/ui/field";
import { Input } from "console-blocks/ui/input";
import type * as Atom from "effect/reactivity/Atom";
import { useAtomValue } from "iii-effect-ui/react";
import { useId, useState } from "react";
import type { ReactElement, ReactNode } from "react";

import { lostBySwitch } from "../declared.ts";
import { AccountLimits } from "../limits.tsx";
import { nameOnRow, removalWords } from "../look.ts";
import { whyNotRename } from "../manage.ts";
import type { Manage } from "../manage.ts";
import { goesWith, nothingElse } from "../removal.ts";
import type { GoesToo } from "../removal.ts";
import type { AccountRow, SuiteRow } from "../suites.ts";
import { tidyName } from "../suites.ts";
import { Said } from "./app-form.tsx";
import { MENU_WORDS } from "./flow.ts";
import type { MenuEntry } from "./flow.ts";
import type { Reviewed } from "./review.tsx";
import type { App, Given } from "./service.ts";
import { typed } from "./typed.ts";
import { UsesDialog } from "./uses-dialog.tsx";

export type MenuDialogEntry = Exclude<MenuEntry, "again" | "app">;
/** Those of a service with no default account. */
export type AccountMenuEntry = Exclude<MenuDialogEntry, "default">;

interface Shown {
  readonly logo: ReactNode;
  readonly onClose: () => void;
}

export interface ShownRow extends Shown {
  readonly manage: Manage;
  readonly row: AccountRow;
  readonly suite: SuiteRow;
}

const Rename = ({
  logo,
  name,
  onClose,
  onRename,
  renames,
  unnamed,
}: Shown & {
  /** What the account is called. */
  readonly name: string;
  /** What a new name changes besides the page. */
  readonly renames: string | undefined;
  /** Whether nobody named it: its field starts empty, with what it is called as the hint. */
  readonly unnamed: boolean;
  /** Gives it the name typed, or says why it cannot have it. */
  readonly onRename: (typed: string) => string | null;
}) => {
  const id = useId();
  const [problem, setProblem] = useState<string>();
  return (
    <Dialog
      footer={
        <>
          <Button onClick={onClose} variant="ghost">
            Cancel
          </Button>
          <Button form={`${id}-form`} type="submit">
            Save
          </Button>
        </>
      }
      logo={logo}
      onClose={onClose}
      open
      title={MENU_WORDS.rename}
    >
      <form
        id={`${id}-form`}
        onSubmit={(event) => {
          event.preventDefault();
          const why = onRename(
            typed(new FormData(event.currentTarget), "name")
          );
          if (why !== null) {
            setProblem(why);
            return;
          }
          onClose();
        }}
      >
        <Field>
          <FieldLabel htmlFor={id}>Name</FieldLabel>
          <Input
            autoComplete="off"
            defaultValue={unnamed ? "" : name}
            id={id}
            name="name"
            placeholder={name}
          />
          {renames !== undefined && (
            <p className="text-muted-foreground text-pretty">{renames}</p>
          )}
          <Said said={problem} />
        </Field>
      </form>
    </Dialog>
  );
};

/** Something less that can be done in place of what is asked. */
export interface Instead {
  readonly does: string;
  readonly onPress: () => void;
  /** What comes of it, in one sentence. */
  readonly said: string;
}

/** A question with one thing to do, said before it is done. */
const Ask = ({
  children,
  does,
  goes = nothingElse,
  instead,
  logo,
  onClose,
  onYes,
  risky = false,
  title,
}: {
  readonly children: ReactNode;
  readonly does: string;
  /** What else comes of it, asked while the dialog is open. */
  readonly goes?: Atom.Atom<GoesToo> | undefined;
  /** Something less to do in its place. */
  readonly instead?: Instead | undefined;
  readonly logo: ReactNode;
  readonly onClose: () => void;
  readonly onYes: () => void;
  readonly risky?: boolean;
  readonly title: string;
}) => {
  const { asking, says } = useAtomValue(goes);
  return (
    <Dialog
      footer={
        <>
          <Button onClick={onClose} variant="ghost">
            Cancel
          </Button>
          {instead !== undefined && (
            <Button
              onClick={() => {
                instead.onPress();
                onClose();
              }}
              variant="outline"
            >
              {instead.does}
            </Button>
          )}
          <Button
            disabled={asking}
            onClick={() => {
              onYes();
              onClose();
            }}
            variant={risky ? "destructive" : "default"}
          >
            {does}
          </Button>
        </>
      }
      logo={logo}
      onClose={onClose}
      open
      title={title}
    >
      <p className="text-pretty">{children}</p>
      {/* Always there and a box of its own, so what comes into it is announced. While it waits only
          a screen reader is told so; the button just rests. */}
      <div
        className={says === undefined ? "sr-only" : undefined}
        aria-live="polite"
      >
        {asking && "Checking what else goes with it."}
        {says !== undefined && <p className="text-pretty">{says}</p>}
      </div>
      {instead !== undefined && (
        <p className="text-muted-foreground text-pretty">{instead.said}</p>
      )}
    </Dialog>
  );
};

/** What a removal does, said before the person agrees. */
export interface Removal {
  /** What goes with the account besides, where a service may have more to say. */
  readonly goes?: Atom.Atom<GoesToo>;
  readonly instead?: Instead | undefined;
  readonly onRemove: () => void;
  readonly says: string;
}

/** What the limits say of a service that has not reported any. */
export const noLimits = (service: string): string =>
  `${service} has not reported a limit.`;

/** The dialogs every account's menu opens, from what its service gives for each. */
export const AccountMenu = ({
  entry,
  limits,
  logo,
  name,
  onClose,
  onRename,
  removal: { goes, instead, onRemove: handleRemove, says },
  renames,
  unnamed = false,
  uses,
}: Shown & {
  readonly entry: AccountMenuEntry;
  /** What is known of its limits. */
  readonly limits: ReactNode;
  /** What the account is called. */
  readonly name: string;
  readonly onRename: (typed: string) => string | null;
  readonly removal: Removal;
  /** What a new name changes besides the page. */
  readonly renames?: string;
  /** Whether nobody named it yet. */
  readonly unnamed?: boolean;
  /** The dialog of what it may do. */
  readonly uses: ReactElement;
}) => {
  switch (entry) {
    case "limits": {
      return (
        <Dialog
          description={name}
          footer={<Button onClick={onClose}>Done</Button>}
          logo={logo}
          onClose={onClose}
          open
          title={MENU_WORDS.limits}
        >
          {limits}
        </Dialog>
      );
    }
    case "remove": {
      return (
        <Ask
          does={MENU_WORDS.remove}
          goes={goes}
          instead={instead}
          logo={logo}
          onClose={onClose}
          onYes={handleRemove}
          risky
          title={`Remove ${name}?`}
        >
          {says}
        </Ask>
      );
    }
    case "rename": {
      return (
        <Rename
          logo={logo}
          name={name}
          onClose={onClose}
          onRename={onRename}
          renames={renames}
          unnamed={unnamed}
        />
      );
    }
    case "uses": {
      return uses;
    }
    default: {
      return entry satisfies never;
    }
  }
};

export const MenuDialog = ({
  app,
  entry,
  onTurnOn,
  ...shown
}: ShownRow & {
  /** The app the account signs in through. */
  readonly app: App | undefined;
  readonly entry: MenuDialogEntry;
  /** Signs the account in for what was ticked, leaving out the rest. */
  readonly onTurnOn: (given: Given, reviewed: Reviewed) => void;
}) => {
  const { logo, manage, onClose, row, suite } = shown;
  const title = nameOnRow(row);
  if (entry === "default") {
    return (
      <Ask
        does={MENU_WORDS.default}
        logo={logo}
        onClose={onClose}
        onYes={() => {
          manage.makeDefault(suite, row);
        }}
        title={`Make ${title} the default?`}
      >
        {lostBySwitch(suite, row)}
      </Ask>
    );
  }
  return (
    <AccountMenu
      entry={entry}
      limits={
        <AccountLimits none={noLimits(suite.name)} row={row} suite={suite} />
      }
      logo={logo}
      name={title}
      onClose={onClose}
      onRename={(given) => {
        const to = tidyName(given);
        const why = whyNotRename(suite, row, to);
        if (why === null) {
          manage.rename(suite, row, to);
        }
        return why;
      }}
      removal={{
        goes: goesWith(suite, row),
        instead:
          row.unconfirmed === undefined
            ? undefined
            : {
                does: "Only drop the new sign-in",
                onPress: () => {
                  void manage.discard(suite, row);
                },
                said: "If you drop only the new sign-in, the account goes on with its earlier one where that still works.",
              },
        onRemove: () => {
          manage.remove(suite, row);
        },
        says: removalWords(suite),
      }}
      renames={
        suite.takes === "web"
          ? `Only the name shown here changes. Approvals go on calling it ${row.account}.`
          : "Anything set to use this account by its name has to use the new one."
      }
      unnamed={!row.named && row.title === undefined}
      uses={<UsesDialog {...shown} app={app} onTurnOn={onTurnOn} />}
    />
  );
};
