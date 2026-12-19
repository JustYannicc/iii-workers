// Bringing in an account another product signed in, by its exported refresh token's reference
// (connect::accounts::import, only this page may call it). Unlike the account menu, the dialog waits
// on connect's answers, to show the dry run and a refusal where the person is looking.
import { errorMessage } from "@iii-dev/console-ui/format";
import { FormSheet } from "console-blocks/blocks/forms";
import { Tag } from "console-blocks/blocks/tag";
import { Button } from "console-blocks/ui/button";
import {
  Field as KitField,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "console-blocks/ui/field";
import { Input } from "console-blocks/ui/input";
import { Download } from "lucide-react";
import { useId, useState } from "react";

import type { ImportChecked, Manage } from "./manage.tsx";
import type { ImportGiven } from "./state.ts";
import { labelsOf, tidyName } from "./suites.ts";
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
    <KitField>
      <FieldLabel htmlFor={field}>{label}</FieldLabel>
      <Input
        aria-describedby={hint === undefined ? undefined : `${field}-hint`}
        autoComplete="off"
        id={field}
        onChange={(event) => {
          onChange(event.currentTarget.value);
        }}
        placeholder={placeholder}
        value={value}
      />
      {hint !== undefined && (
        <FieldDescription id={`${field}-hint`}>{hint}</FieldDescription>
      )}
    </KitField>
  );
};

/** What the dry run found, check by check, and what the import would do beside. */
const DryRun = ({ checked }: { checked: ImportChecked }) => (
  <div className="flex flex-col gap-2">
    <ul className="flex flex-col gap-1.5">
      {checked.checks.map((each) => (
        <li className="flex items-start gap-2 text-sm" key={each.check}>
          <Tag tone={each.ok ? "good" : "warning"}>
            {each.ok ? "Ready" : "Not ready"}
          </Tag>
          <span className="min-w-0 text-pretty">{each.detail}</span>
        </li>
      ))}
    </ul>
    {checked.replaces && (
      <p className="text-muted-foreground text-sm text-pretty">
        {checked.account} is connected here already: the import replaces its
        sign-in, only if the same person signed in.
      </p>
    )}
    {checked.rotating && (
      <p className="text-muted-foreground text-sm text-pretty">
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
  const check = (event: { readonly preventDefault: () => void }) => {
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
    <>
      <Button
        aria-label={`Bring in an account at ${suite.name}, signed in elsewhere`}
        onClick={() => {
          change(true);
        }}
        size="sm"
        variant="outline"
      >
        <Download aria-hidden data-icon="inline-start" />
        Bring in an account
      </Button>
      <FormSheet
        description="An account another product signed in, without signing in again. Its refresh token must have been issued to the app set here, and exported into the secret store under a name starting IMPORT_, with connect as its only reader. Connect renews it once, keeps the account as if it had been signed in here, and deletes the export."
        footer={
          <>
            <Button disabled={busy || !ready} onClick={bringIn} type="button">
              Bring in
            </Button>
            <Button
              disabled={busy}
              type="submit"
              variant={ready ? "outline" : "default"}
            >
              Check
            </Button>
          </>
        }
        onOpenChange={change}
        onSubmit={check}
        open={open}
        title={`Bring in your ${suite.name} account`}
      >
        <div className="flex flex-col gap-4">
          <Field
            hint="The reference, never the token itself."
            label="Exported refresh token"
            onChange={type("reference")}
            placeholder="The export's reference"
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
          {problem !== null && <FieldError>{problem}</FieldError>}
        </div>
      </FormSheet>
    </>
  );
};
