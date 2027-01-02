// The dialogs an account's menu opens, the same for every service: its name, what it may do, its
// limits, and its removal.
import { Dialog } from "console-blocks/dialog";
import { Button } from "console-blocks/ui/button";
import { Field, FieldLabel } from "console-blocks/ui/field";
import { Input } from "console-blocks/ui/input";
import type * as Atom from "effect/reactivity/Atom";
import {
  useAtomValue,
  useBroadcasting,
  usePrivateQuestion,
} from "iii-effect-ui/react";
import { useId, useState } from "react";
import type { ReactElement, ReactNode } from "react";

import type { Give } from "../actions.ts";
import { inQuestion } from "../called.ts";
import type { Called, OwnName } from "../called.ts";
import { lostBySwitch } from "../declared.ts";
import { AccountLimits } from "../limits.tsx";
import { calledIn, removalWords, renameWords } from "../look.ts";
import { whyNotRename } from "../manage.ts";
import type { Manage } from "../manage.ts";
import { goesWith, nothingElse } from "../removal.ts";
import type { GoesToo } from "../removal.ts";
import { useStreams } from "../streams.ts";
import type { AccountRow, SuiteRow } from "../suites.ts";
import { tidyName } from "../suites.ts";
import { Said } from "./app-form.tsx";
import { AccountName, Covered } from "./covered.tsx";
import { MENU_WORDS } from "./flow.ts";
import type { MenuEntry } from "./flow.ts";
import { GoesTooLine } from "./goes-too.tsx";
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
  readonly give: Give;
  readonly manage: Manage;
  /** What the last try at the service said. */
  readonly problem: string | null;
  readonly row: AccountRow;
  readonly suite: SuiteRow;
}

/** The words on the button that takes the person's name off: what the account goes by then. */
const wayBack = (own: OwnName, from: string): string => {
  if (own === "original") {
    return "Use the original name again";
  }
  if (own === "name") {
    return `Use the name from ${from} again`;
  }
  return `Use the ${own === "service" ? "service's name" : own} again`;
};

interface NewName {
  /** What the account goes by. */
  readonly called: Called;
  readonly onClose: () => void;
  /** Gives it the name typed, or says why it cannot have it. */
  readonly onRename: (typed: string) => string | null;
  /** What a new name changes besides the page. */
  readonly renames: string | undefined;
  /** Whether nobody named it: its field starts empty, with what it goes by as the hint. */
  readonly unnamed: boolean;
}

/** The field, and why what was typed in it can't be the name. */
const NameForm = ({
  called,
  formId,
  onClose,
  onRename,
  renames,
  unnamed,
}: NewName & { readonly formId: string }) => {
  const id = useId();
  const live = useBroadcasting();
  const [problem, setProblem] = useState<string>();
  // Only a name to change stands in it: an email it goes by was given by nobody here.
  const isNamed = live
    ? !unnamed && called.hidden !== true
    : called.given !== undefined;
  return (
    <form
      id={formId}
      onSubmit={(event) => {
        event.preventDefault();
        const why = onRename(typed(new FormData(event.currentTarget), "name"));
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
          defaultValue={isNamed ? called.tag : ""}
          id={id}
          name="name"
          placeholder={called.tag}
        />
        {renames !== undefined && (
          <p className="text-muted-foreground text-pretty">
            <Covered called={called} text={renames} />
          </p>
        )}
        <Said said={problem} />
      </Field>
    </form>
  );
};

const Rename = ({
  called,
  from,
  logo,
  onClose,
  onRename,
  onUnname,
  renames,
  unnamed,
}: NewName & {
  readonly logo: ReactNode;
  /** The service whose account it is. */
  readonly from: string;
  /** Takes the name the person gave it off; none where its name is not kept here. */
  readonly onUnname?: (() => void) | undefined;
}) => {
  const formId = useId();
  const streams = useStreams();
  return (
    <Dialog
      description={
        called.details.length === 0 ? undefined : (
          <AccountName called={called} />
        )
      }
      footer={
        <>
          <Button onClick={onClose} variant="ghost">
            Cancel
          </Button>
          <Button form={formId} type="submit">
            Save
          </Button>
        </>
      }
      logo={logo}
      onClose={onClose}
      open
      title={MENU_WORDS.rename}
    >
      <NameForm
        called={called}
        formId={formId}
        key={streams}
        onClose={onClose}
        onRename={onRename}
        renames={renames}
        unnamed={unnamed}
      />
      {called.given !== undefined && onUnname !== undefined && (
        <Button
          className="self-start"
          onClick={() => {
            onUnname();
            onClose();
          }}
          size="sm"
          variant="outline"
        >
          {wayBack(called.given, from)}
        </Button>
      )}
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

/**
 * A question with one thing to do, said before it is done. Nobody should have to guess which account
 * it is about, so it names it with its email; on a stream or a shared screen it doesn't, and a press
 * meant for the text from before that changed does nothing.
 */
const Ask = ({
  called,
  disabled = false,
  does,
  goes = nothingElse,
  instead,
  logo,
  onClose,
  onYes,
  risky = false,
  says,
  title,
}: {
  readonly called: Called;
  readonly disabled?: boolean;
  readonly does: string;
  /** What else comes of it, asked while the dialog is open. */
  readonly goes?: Atom.Atom<GoesToo> | undefined;
  /** Something less to do in its place. */
  readonly instead?: Instead | undefined;
  readonly logo: ReactNode;
  readonly onClose: () => void;
  readonly onYes: () => void;
  readonly risky?: boolean;
  /** Both given how the question names the account. */
  readonly says: (name: string) => string | undefined;
  readonly title: (name: string) => string;
}) => {
  const goesToo = useAtomValue(goes);
  const { live, wasRead } = usePrivateQuestion();
  const name = inQuestion(called, live);
  const agree = (press: () => void) => () => {
    if (wasRead()) {
      press();
      onClose();
    }
  };
  return (
    <Dialog
      footer={
        <>
          <Button onClick={onClose} variant="ghost">
            Cancel
          </Button>
          {instead !== undefined && (
            <Button onClick={agree(instead.onPress)} variant="outline">
              {instead.does}
            </Button>
          )}
          <Button
            disabled={disabled || goesToo.asking}
            onClick={agree(onYes)}
            variant={risky ? "destructive" : "default"}
          >
            {does}
          </Button>
        </>
      }
      logo={logo}
      onClose={onClose}
      open
      title={title(name)}
    >
      <p className="text-pretty">{says(name)}</p>
      <GoesTooLine {...goesToo} />
      {instead !== undefined && (
        <p className="text-muted-foreground text-pretty">{instead.said}</p>
      )}
    </Dialog>
  );
};

/** What a removal does, said before the person agrees. */
export interface Removal {
  readonly disabled?: boolean;
  /** What goes with the account besides, where a service may have more to say. */
  readonly goes?: Atom.Atom<GoesToo>;
  readonly instead?: Instead | undefined;
  readonly onRemove: () => void;
  /** Given how the question names the account. */
  readonly says: (name: string) => string;
}

/** What the limits say of a service that has not reported any. */
export const noLimits = (service: string): string =>
  `${service} has not reported a limit.`;

/** The dialogs every account's menu opens, from what its service gives for each. */
export const AccountMenu = ({
  called,
  entry,
  from,
  limits,
  logo,
  onClose,
  onRename,
  onUnname,
  removal: { disabled = false, goes, instead, onRemove: handleRemove, says },
  renames,
  unnamed = false,
  uses,
}: Shown & {
  /** What the account goes by. */
  readonly called: Called;
  readonly entry: AccountMenuEntry;
  /** The service whose account it is. */
  readonly from: string;
  /** What is known of its limits. */
  readonly limits: ReactNode;
  readonly onRename: (typed: string) => string | null;
  /** Takes the name the person gave it off. */
  readonly onUnname?: () => void;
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
          description={<AccountName called={called} />}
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
          called={called}
          disabled={disabled}
          does={MENU_WORDS.remove}
          goes={goes}
          instead={instead}
          logo={logo}
          onClose={onClose}
          onYes={handleRemove}
          risky
          says={says}
          title={(name) => `Remove ${name}?`}
        />
      );
    }
    case "rename": {
      return (
        <Rename
          called={called}
          from={from}
          logo={logo}
          onClose={onClose}
          onRename={onRename}
          onUnname={onUnname}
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
  const called = calledIn(suite, row);
  if (entry === "default") {
    return (
      <Ask
        called={called}
        does={MENU_WORDS.default}
        logo={logo}
        onClose={onClose}
        onYes={() => {
          manage.makeDefault(suite, row);
        }}
        says={() => lostBySwitch(suite, row)}
        title={(name) => `Make ${name} the default?`}
      />
    );
  }
  return (
    <AccountMenu
      called={called}
      entry={entry}
      from={suite.name}
      limits={
        <AccountLimits none={noLimits(suite.name)} row={row} suite={suite} />
      }
      logo={logo}
      onClose={onClose}
      onRename={(given) => {
        const to = tidyName(given);
        const why = whyNotRename(suite, row, to);
        if (why === null) {
          manage.rename(suite, row, given);
        }
        return why;
      }}
      onUnname={() => {
        manage.unname(suite, row);
      }}
      removal={{
        goes: goesWith(suite, row),
        instead:
          row.kept === undefined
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
        says: () => removalWords(suite),
      }}
      renames={renameWords(suite, row)}
      unnamed={!row.named && row.title === undefined}
      uses={<UsesDialog {...shown} app={app} onTurnOn={onTurnOn} />}
    />
  );
};
