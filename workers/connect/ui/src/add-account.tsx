// Another account of a suite that has one: named here and signed in (a sign-in the console starts
// by itself), its key given in a sheet (a key service), or the sign-in page opened (one that asks
// for more than the console can); and one signed in elsewhere, brought in.
import { useConfirm } from "@iii-dev/console-ui";
import { FormSheet } from "console-blocks/blocks/forms";
import { Button } from "console-blocks/ui/button";
import { Field, FieldError, FieldLabel } from "console-blocks/ui/field";
import { Input } from "console-blocks/ui/input";
import { Plus } from "lucide-react";
import { useContext, useId, useState } from "react";

import { keySend } from "./actions.ts";
import type { Give, Start } from "./actions.ts";
import { pasteKey, pasteWords } from "./declared.ts";
import { ReadinessContext, goesHere } from "./here.ts";
import { ImportAccount } from "./import-account.tsx";
import type { KeyInput } from "./key-form.tsx";
import type { Manage } from "./manage.tsx";
import { KeySheet } from "./sheets.tsx";
import { NewTab, PrivateTab } from "./sign-in-buttons.tsx";
import { tidyName } from "./suites.ts";
import type { Action, SuiteRow } from "./suites.ts";

/** Why a name typed for another account cannot be used, if it cannot. */
const whyNotName = (suite: SuiteRow, account: string) => {
  if (account === "") {
    return "Give it a name, such as work or personal.";
  }
  return suite.accounts.some((row) => row.account === account)
    ? `${account} is here already. Use Reconnect beside it.`
    : null;
};

const AddButton = ({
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
    aria-label={`Add another account at ${suite.name}`}
    onClick={onClick}
    size="sm"
    variant="outline"
  >
    {newTab ? (
      <NewTab action={suite.connect} suite={suite} />
    ) : (
      <Plus aria-hidden data-icon="inline-start" />
    )}
    Add another account
  </Button>
);

/** Another account of a suite the console can sign in by itself: the person names it first. */
const NameAnother = ({
  suite,
  onStart,
}: {
  suite: SuiteRow;
  onStart: Start;
}) => {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const field = useId();
  const readiness = useContext(ReadinessContext);
  const [first] = suite.services;
  if (first === undefined) {
    return null;
  }
  const action = (account: string): Action => ({
    input: { account, service: first.id },
    kind: "sign-in",
  });
  const typed = action(tidyName(name));
  return (
    <>
      <AddButton
        suite={suite}
        onClick={() => {
          setName("");
          setProblem(null);
          setOpen(true);
        }}
      />
      <FormSheet
        footer={
          <>
            <Button type="submit">
              <NewTab action={typed} suite={suite} />
              Connect
            </Button>
            {goesHere(readiness, suite, typed, "private") && (
              <Button
                name="way"
                type="submit"
                value="private"
                variant="secondary"
              >
                Use a private tab
              </Button>
            )}
            <Button
              onClick={() => {
                setOpen(false);
              }}
              type="button"
              variant="outline"
            >
              Cancel
            </Button>
          </>
        }
        onOpenChange={setOpen}
        onSubmit={(event) => {
          event.preventDefault();
          const account = tidyName(name);
          const why = whyNotName(suite, account);
          setProblem(why);
          if (why !== null) {
            return;
          }
          setOpen(false);
          // Inside the submit, so the browser lets the sign-in's tab open.
          // Which button sent it: the private tab, or Connect (as Enter does).
          const sent = event.nativeEvent;
          const privately =
            sent instanceof SubmitEvent &&
            sent.submitter?.getAttribute("value") === "private";
          onStart(suite, action(account), privately ? "private" : "here");
        }}
        open={open}
        title={`Add another ${suite.name} account`}
      >
        <Field data-invalid={problem === null ? undefined : true}>
          <FieldLabel htmlFor={field}>
            Name for the new {suite.name} account
          </FieldLabel>
          <Input
            aria-describedby={problem === null ? undefined : `${field}-problem`}
            aria-invalid={problem === null ? undefined : true}
            autoComplete="off"
            id={field}
            onChange={(event) => {
              setName(event.currentTarget.value);
            }}
            placeholder="work"
            value={name}
          />
          {problem !== null && (
            <FieldError id={`${field}-problem`}>{problem}</FieldError>
          )}
        </Field>
      </FormSheet>
    </>
  );
};

/** Another key, given in a sheet: the same one step as the first. */
export const KeyAdder = ({
  suite,
  give,
  problem,
  label,
  account,
}: {
  suite: SuiteRow;
  give: Give;
  problem: string | null;
  /**
   * The button's words and look: the first key's, a new key's beside a saved one (a link, so the
   * saved key stays the one action), another account's, or an account's whose declared copy waits
   * on a key kept elsewhere (Reconnect, on its row).
   */
  label: "first" | "paste" | "another" | "reconnect";
  /** The account the paste is for, when it is one account's: its copy's name binds the consent. */
  account?: string;
}) => {
  // The number of accounts when the sheet was opened (and when a key given once was given): it
  // closes once one more is connected, or the key was given again.
  const mark = `${suite.accounts.length}:${suite.declared?.givenAt ?? ""}:${suite.accounts.filter((row) => row.keptElsewhere === true).length}`;
  const [openAt, setOpenAt] = useState<string | null>(null);
  // Once the count moved (this key connected, or another tab changed the suite), the sheet is done
  // and stays shut until it is opened again.
  if (openAt !== null && mark !== openAt) {
    setOpenAt(null);
  }
  const open = () => {
    setOpenAt(mark);
  };
  // A key kept where a declared copy goes, which connect did not write, is replaced only once the
  // person says so.
  const { confirm, dialog } = useConfirm();
  const onLink = async (key: KeyInput) => {
    await pasteKey(
      suite,
      key,
      async (title) =>
        await confirm({
          confirmLabel: "Replace",
          description: "Connect writes this key in its place.",
          title,
          tone: "danger",
        }),
      async (whose) => await give.consent(suite, whose),
      async (sent) => {
        await give.linkKey(suite, sent);
      },
      account
    );
  };
  let button = <AddButton onClick={open} suite={suite} />;
  if (label === "reconnect") {
    button = (
      <Button
        aria-label={`Reconnect ${account ?? ""} at ${suite.name}`}
        onClick={open}
        size="sm"
      >
        Reconnect
      </Button>
    );
  } else if (label === "first") {
    button = (
      <Button onClick={open} size="sm">
        {pasteWords(suite).button}
      </Button>
    );
  } else if (label === "paste") {
    button = (
      <Button onClick={open} size="sm" variant="link">
        Paste a new key
      </Button>
    );
  }
  return (
    <>
      {dialog}
      {button}
      <KeySheet
        onLink={onLink}
        onOpenChange={(next) => {
          setOpenAt(next ? mark : null);
        }}
        open={openAt !== null}
        pending={give.pending(keySend(suite))}
        problem={problem}
        suite={suite}
      />
    </>
  );
};

/** Another account, beside the suite's accounts; and one signed in elsewhere, brought in. */
export const AddAccount = ({
  suite,
  give,
  manage,
  onStart,
  problem,
}: {
  suite: SuiteRow;
  give: Give;
  manage: Manage;
  onStart: Start;
  problem: string | null;
}) => {
  const bringIn = <ImportAccount manage={manage} suite={suite} />;
  if (suite.keyHere !== undefined) {
    return (
      <KeyAdder give={give} label="another" problem={problem} suite={suite} />
    );
  }
  if (suite.canName) {
    return (
      <>
        <NameAnother onStart={onStart} suite={suite} />
        {bringIn}
      </>
    );
  }
  return (
    <>
      <AddButton
        newTab
        onClick={() => {
          onStart(suite, suite.connect);
        }}
        suite={suite}
      />
      <PrivateTab
        action={suite.connect}
        label={`Add another account at ${suite.name} in a private tab`}
        onStart={onStart}
        suite={suite}
      />
      {bringIn}
    </>
  );
};
