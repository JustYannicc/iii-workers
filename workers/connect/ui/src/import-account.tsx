// Bringing in an account another product signed in, by its exported refresh token's reference
// (connect::accounts::import, only this page may call it). Unlike the account menu, the dialog waits
// on connect's answers, to show the dry run and a refusal where the person is looking.
import {
  Badge,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  Input,
} from "@iii-dev/console-ui";
import { errorMessage } from "@iii-dev/console-ui/format";
import { Download } from "lucide-react";
import { useId, useState } from "react";
import type { SubmitEvent } from "react";

import type { ImportChecked, Manage } from "./manage.tsx";
import type { ImportGiven } from "./state.ts";
import { labelsOf, secretName, tidyName } from "./suites.ts";
import type { Mutable, SuiteRow } from "./suites.ts";

/** One labelled field of the import form. */
const Field = ({
  label,
  value,
  onChange,
  placeholder,
  hint,
}: {
  label: string;
  value: string;
  onChange: (next: string) => void;
  placeholder: string;
  hint?: string;
}) => {
  const field = useId();
  return (
    <div className="connect-ui-field">
      <label className="connect-ui-label" htmlFor={field}>
        {label}
      </label>
      <Input
        aria-describedby={hint === undefined ? undefined : `${field}-hint`}
        id={field}
        onChange={onChange}
        placeholder={placeholder}
        value={value}
      />
      {hint !== undefined && (
        <p className="connect-ui-quiet" id={`${field}-hint`}>
          {hint}
        </p>
      )}
    </div>
  );
};

/** What the dry run found, check by check, and what the import would do beside. */
const DryRun = ({ checked }: { checked: ImportChecked }) => (
  <div className="connect-ui-dry-run">
    <ul className="connect-ui-checks">
      {checked.checks.map((each) => (
        <li className="connect-ui-check" key={each.check}>
          <Badge variant={each.ok ? "ok" : "warn"}>
            {each.ok ? "Ready" : "Not ready"}
          </Badge>
          <span>{each.detail}</span>
        </li>
      ))}
    </ul>
    {checked.replaces && (
      <p className="connect-ui-note">
        {checked.account} is connected here already: the import replaces its
        sign-in, only if the same person signed in.
      </p>
    )}
    {checked.rotating && (
      <p className="connect-ui-note">
        This service replaces its refresh token at every renewal: the copy the
        other system holds stops working once connect renews it. Stop the other
        system using it first.
      </p>
    )}
  </div>
);

/** The form's fields, as typed. */
interface Typed {
  readonly account: string;
  readonly reference: string;
  readonly site: string;
  readonly labels: string;
}

const NOTHING_TYPED: Typed = {
  account: "",
  labels: "",
  reference: "",
  site: "",
};

/** What the typed fields ask connect for. */
const givenOf = (
  suite: SuiteRow,
  clientId: string,
  typed: Typed
): ImportGiven => {
  const given: Mutable<ImportGiven> = {
    clientId,
    refreshToken: typed.reference.trim(),
    suite,
  };
  const account = tidyName(typed.account);
  if (account !== "") {
    given.account = account;
  }
  const site = typed.site.trim();
  if (site !== "") {
    given.site = site;
  }
  const labels = labelsOf(typed.labels);
  if (labels.length > 0) {
    given.labels = labels;
  }
  return given;
};

/**
 * Brings in an account another product signed in, by its exported refresh token's reference:
 * Check runs the dry run, and Bring in is offered once the dry run of exactly what is typed is ready.
 */
export const ImportAccount = ({
  suite,
  manage,
}: {
  suite: SuiteRow;
  manage: Manage;
}) => {
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState<Typed>(NOTHING_TYPED);
  const [checked, setChecked] = useState<{
    readonly for: Typed;
    readonly answer: ImportChecked;
  } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { importHere } = suite;
  if (importHere === undefined) {
    return null;
  }
  const type = (key: keyof Typed) => (next: string) => {
    setTyped({ ...typed, [key]: next });
  };
  const change = (next: boolean) => {
    if (next) {
      setTyped(NOTHING_TYPED);
      setChecked(null);
      setProblem(null);
    }
    setOpen(next);
  };
  const ready = checked?.for === typed && checked.answer.ready;
  const given = () => givenOf(suite, importHere.clientId, typed);
  /** Runs one step of the form, busy meanwhile, its refusal kept as the form's problem. */
  const run = async (step: () => Promise<void>) => {
    setBusy(true);
    setProblem(null);
    try {
      await step();
    } catch (error) {
      setProblem(errorMessage(error));
    }
    setBusy(false);
  };
  const check = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (typed.reference.trim() === "") {
      setProblem("Give the reference the refresh token was exported to.");
      return;
    }
    const asked = typed;
    void run(async () => {
      setChecked({ answer: await manage.checkImport(given()), for: asked });
    });
  };
  const bringIn = () => {
    void run(async () => {
      await manage.bringIn(given());
      setOpen(false);
    });
  };
  return (
    <Dialog onOpenChange={change} open={open}>
      <Button
        aria-label={`Bring in a ${suite.name} account signed in elsewhere`}
        onClick={() => {
          change(true);
        }}
        size="sm"
        variant="secondary"
      >
        <Download aria-hidden="true" size={16} />
        Bring in an account
      </Button>
      <DialogContent>
        <DialogTitle>Bring in a {suite.name} account</DialogTitle>
        <DialogDescription>
          An account another product signed in, without signing in again. Its
          refresh token must have been issued to the app set here, and exported
          into the secret store under a name starting IMPORT_, with connect as
          its only reader. Connect renews it once, keeps the account as if it
          had been signed in here, and deletes the export.
        </DialogDescription>
        <form className="connect-ui-dialog-form" onSubmit={check}>
          <Field
            hint="The reference, never the token itself."
            label="Exported refresh token"
            onChange={type("reference")}
            placeholder={`secret://${secretName("IMPORT", suite.id, "work")}`}
            value={typed.reference}
          />
          <Field
            label="Name for the account"
            onChange={type("account")}
            placeholder="work"
            value={typed.account}
          />
          {importHere.site !== undefined && (
            <Field
              label={importHere.site}
              onChange={type("site")}
              placeholder=""
              value={typed.site}
            />
          )}
          <Field
            label="Labels, with commas between"
            onChange={type("labels")}
            placeholder="personal, work"
            value={typed.labels}
          />
          {checked !== null && checked.for === typed && (
            <DryRun checked={checked.answer} />
          )}
          {problem !== null && (
            <p className="connect-ui-error" role="alert">
              {problem}
            </p>
          )}
          <div className="connect-ui-dialog-actions">
            <Button
              disabled={busy}
              size="sm"
              type="submit"
              variant={ready ? "secondary" : "primary"}
            >
              Check
            </Button>
            <Button
              disabled={busy || !ready}
              onClick={bringIn}
              size="sm"
              variant="primary"
            >
              Bring in
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
};
