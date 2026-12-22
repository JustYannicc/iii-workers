// Another account of a suite that has one: named here and signed in (a sign-in the console starts
// by itself), its key given in a sheet (a key service), or the sign-in page opened (one that asks
// for more than the console can); and one signed in elsewhere, brought in.

import { FormSheet } from "console-blocks/blocks/forms";
import { Button } from "console-blocks/ui/button";
import { Field, FieldError, FieldLabel } from "console-blocks/ui/field";
import { Input } from "console-blocks/ui/input";
import { useContext, useId, useState } from "react";

import type { Give, Start } from "./actions.ts";
import { ReadinessContext, goesHere } from "./here.ts";
import { ImportAccount } from "./import-account.tsx";
import { AddButton, KeyAdderView } from "./key-sheet.tsx";
import type { KeyAdderProps } from "./key-sheet.tsx";
import type { Manage } from "./manage.tsx";
import { OAuthClientPicker, useClientChoice } from "./oauth-client-picker.tsx";
import { useRowDialogs } from "./row-dialogs.ts";
import { NewTab, PrivateTab } from "./sign-in-buttons.tsx";
import { whyNotSite } from "./site.ts";
import { tidyName } from "./suites.ts";
import type { Action, Mutable, SignInInput, SuiteRow } from "./suites.ts";

/** Why a name typed for another account cannot be used, if it cannot. */
const whyNotName = (suite: SuiteRow, account: string) => {
  if (account === "") {
    return "Give it a name, such as work or personal.";
  }
  return suite.accounts.some((row) => row.account === account)
    ? `${account} is here already. Use Reconnect beside it.`
    : null;
};

/**
 * An account of a suite the console can sign in: the person names it, and gives its address first
 * where each account has its own (AWS's start address and region, a GitLab or Zendesk site). The
 * first account's button says Connect; another's, Add another <suite> account.
 */
export const NameAnother = ({
  suite,
  onStart,
  first = false,
}: {
  suite: SuiteRow;
  onStart: Start;
  /** The suite's first account: the button says Connect <suite> and the name may be left as it is. */
  first?: boolean;
}) => {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(first ? "main" : "");
  const [site, setSite] = useState("");
  const choice = useClientChoice(suite, site);
  const close = () => {
    choice.handleChange(undefined);
    setOpen(false);
  };
  const [region, setRegion] = useState("");
  const [problem, setProblem] = useState<{
    field: "name" | "site" | "region";
    message: string;
  } | null>(null);
  const field = useId();
  const invalid = (part: string) =>
    problem?.field === part
      ? ({
          "aria-invalid": true,
          "aria-describedby": `${field}-problem`,
        } as const)
      : {};
  const readiness = useContext(ReadinessContext);
  const asks = suite.asksSite;
  const action = (account: string): Action => {
    const input: Mutable<SignInInput> = {
      account,
      service: suite.connect.input.service,
    };
    const given = site.trim().toLowerCase();
    if (asks !== undefined && given !== "") {
      input.site = given;
    }
    if (asks?.region !== undefined && region.trim() !== "") {
      input.region = region.trim().toLowerCase();
    }
    return { input, kind: "sign-in" };
  };
  const account = tidyName(name);
  const typed = action(account);
  const title = first
    ? `Connect ${suite.name}`
    : `Add another ${suite.name} account`;
  return (
    <>
      {first ? (
        <Button
          onClick={() => {
            setProblem(null);
            setOpen(true);
          }}
          size="sm"
        >
          <NewTab action={typed} suite={suite} />
          {suite.signInWith === undefined
            ? `Connect ${suite.name}`
            : `Sign in with ${suite.signInWith}`}
        </Button>
      ) : (
        <AddButton
          suite={suite}
          onClick={() => {
            setName("");
            setProblem(null);
            setOpen(true);
          }}
        />
      )}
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
            <Button onClick={close} type="button" variant="outline">
              Cancel
            </Button>
          </>
        }
        onOpenChange={(next) => {
          if (!next) {
            close();
          }
        }}
        onSubmit={(event) => {
          event.preventDefault();
          const nameProblem = whyNotName(suite, account);
          if (nameProblem !== null) {
            setProblem({ field: "name", message: nameProblem });
            return;
          }
          if (asks !== undefined) {
            const why = whyNotSite(
              asks,
              typed.input.site ?? "",
              typed.input.region ?? ""
            );
            if (why !== null) {
              setProblem(why);
              return;
            }
          }
          setProblem(null);
          setOpen(false);
          // Inside the submit, so the browser lets the sign-in's tab open.
          // Which button sent it: the private tab, or Connect (as Enter does).
          const sent = event.nativeEvent;
          const privately =
            sent instanceof SubmitEvent &&
            sent.submitter?.getAttribute("value") === "private";
          onStart(
            suite,
            choice.take(suite, typed),
            privately ? "private" : "here"
          );
        }}
        open={open}
        title={title}
      >
        <Field data-invalid={problem?.field === "name" || undefined}>
          <FieldLabel htmlFor={field}>
            Name for the {first ? "" : "new "}
            {suite.name} account
          </FieldLabel>
          <Input
            {...invalid("name")}
            autoComplete="off"
            id={field}
            onChange={(event) => {
              setName(event.currentTarget.value);
            }}
            placeholder="work"
            value={name}
          />
        </Field>
        {asks !== undefined && (
          <Field data-invalid={problem?.field === "site" || undefined}>
            <FieldLabel htmlFor={`${field}-site`}>{asks.name}</FieldLabel>
            <Input
              {...invalid("site")}
              autoCapitalize="none"
              autoComplete="off"
              id={`${field}-site`}
              onChange={(event) => {
                setSite(event.currentTarget.value);
              }}
              spellCheck={false}
              value={site}
            />
          </Field>
        )}
        {asks !== undefined && (
          <OAuthClientPicker
            onChange={choice.handleChange}
            site={site}
            suite={suite}
            value={choice.value}
          />
        )}
        {asks?.region !== undefined && (
          <Field data-invalid={problem?.field === "region" || undefined}>
            <FieldLabel htmlFor={`${field}-region`}>{asks.region}</FieldLabel>
            <Input
              {...invalid("region")}
              autoCapitalize="none"
              autoComplete="off"
              id={`${field}-region`}
              onChange={(event) => {
                setRegion(event.currentTarget.value);
              }}
              placeholder="us-east-1"
              spellCheck={false}
              value={region}
            />
          </Field>
        )}
        {problem !== null && (
          <FieldError id={`${field}-problem`}>{problem.message}</FieldError>
        )}
      </FormSheet>
    </>
  );
};

/**
 * Another key, given in a sheet: the same one step as the first. The confirm a paste over a key
 * kept elsewhere asks is iii's console's own; everything else is KeyAdderView's.
 */
export const KeyAdder = (props: KeyAdderProps) => {
  const { confirm } = useRowDialogs();
  return (
    <KeyAdderView
      {...props}
      ask={async (title) =>
        await confirm({
          confirmLabel: "Replace",
          description: "This key takes its place.",
          title,
          tone: "danger",
        })
      }
    />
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
        label={`Add another ${suite.name} account in a private tab`}
        onStart={onStart}
        suite={suite}
      />
      {bringIn}
    </>
  );
};
