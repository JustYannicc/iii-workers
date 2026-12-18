// Another account of a suite that has one: named here and signed in (a sign-in the console starts
// by itself), its key given in a sheet (a key service), or the sign-in page opened (one that asks
// for more than the console can); and one signed in elsewhere, brought in.
import { FormSheet } from "console-blocks/blocks/forms";
import { Button } from "console-blocks/ui/button";
import { Field, FieldError, FieldLabel } from "console-blocks/ui/field";
import { Input } from "console-blocks/ui/input";
import { Plus } from "lucide-react";
import { useId, useState } from "react";

import { NewTab } from "./account-row.tsx";
import { keySend } from "./actions.ts";
import type { Give, Start } from "./actions.ts";
import { ImportAccount } from "./import-account.tsx";
import type { Manage } from "./manage.tsx";
import { KeySheet } from "./sheets.tsx";
import { tidyName } from "./suites.ts";
import type { SuiteRow } from "./suites.ts";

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
  const [first] = suite.services;
  if (first === undefined) {
    return null;
  }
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
              <NewTab
                action={{
                  input: { account: tidyName(name), service: first.id },
                  kind: "sign-in",
                }}
                suite={suite}
              />
              Connect
            </Button>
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
          onStart(suite, {
            input: { account, service: first.id },
            kind: "sign-in",
          });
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
}: {
  suite: SuiteRow;
  give: Give;
  problem: string | null;
  /**
   * The button's words and look: the first key's, a new key's beside a saved one (a link, so the
   * saved key stays the one action), or another account's.
   */
  label: "first" | "paste" | "another";
}) => {
  // The number of accounts when the sheet was opened: it closes once one more is connected.
  const [openAt, setOpenAt] = useState<number | null>(null);
  // Once the count moved (this key connected, or another tab changed the suite), the sheet is done
  // and stays shut until it is opened again.
  if (openAt !== null && suite.accounts.length !== openAt) {
    setOpenAt(null);
  }
  const open = () => {
    setOpenAt(suite.accounts.length);
  };
  let button = <AddButton onClick={open} suite={suite} />;
  if (label === "first") {
    button = (
      <Button onClick={open} size="sm">
        Connect {suite.name}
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
      {button}
      <KeySheet
        onLink={async (key) => {
          await give.linkKey(suite, key);
        }}
        onOpenChange={(next) => {
          setOpenAt(next ? suite.accounts.length : null);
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
      {bringIn}
    </>
  );
};
