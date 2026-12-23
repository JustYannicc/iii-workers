// Another account of a suite that has one: signed in at once, after its address where each account
// has its own, or its key given in a sheet; and one signed in elsewhere, brought in. Nobody is
// asked for a name: the account is named for who signed in, and Rename on its row changes that.

import { FormSheet } from "console-blocks/blocks/forms";
import { Button } from "console-blocks/ui/button";
import { FieldError } from "console-blocks/ui/field";
import { useId, useState } from "react";

import type { Give, Start } from "./actions.ts";
import { AWS_REGIONS } from "./aws-regions.ts";
import { ImportAccount } from "./import-account.tsx";
import { AddButton, KeyAdderView } from "./key-sheet.tsx";
import type { KeyAdderProps } from "./key-sheet.tsx";
import type { Manage } from "./manage.tsx";
import { OAuthClientPicker, useClientChoice } from "./oauth-client-picker.tsx";
import { useRowDialogs } from "./row-dialogs.ts";
import {
  ContinueButtons,
  NewTab,
  PrivateTab,
  sentPrivately,
} from "./sign-in-buttons.tsx";
import { SiteChoice } from "./site-choice.tsx";
import { whyNotSite } from "./site.ts";
import { anotherAction } from "./suites.ts";
import type { Action, Mutable, SignInInput, SuiteRow } from "./suites.ts";

/**
 * A sign-in whose address is each account's own (AWS's access portal, a GitLab or Zendesk site):
 * the sheet asks for the address alone and goes on to the sign-in.
 */
export const SiteSignIn = ({
  suite,
  onStart,
  first = false,
}: {
  suite: SuiteRow;
  onStart: Start;
  /** The suite's first account: the button says Connect <suite>. */
  first?: boolean;
}) => {
  const [open, setOpen] = useState(false);
  const [site, setSite] = useState("");
  const [region, setRegion] = useState("");
  const [problem, setProblem] = useState<{
    field: "site" | "region";
    message: string;
  } | null>(null);
  const choice = useClientChoice(suite, site);
  const field = useId();
  const asks = suite.asksSite;
  if (asks === undefined) {
    return null;
  }
  const show = () => {
    setProblem(null);
    setOpen(true);
  };
  const close = () => {
    choice.handleChange(undefined);
    setOpen(false);
  };
  const { input, ...rest } = first ? suite.connect : anotherAction(suite);
  const given: Mutable<SignInInput> = { ...input };
  if (site.trim() !== "") {
    given.site = site.trim().toLowerCase();
  }
  if (asks.region !== undefined && region.trim() !== "") {
    given.region = region.trim().toLowerCase();
  }
  const action: Action = { ...rest, input: given };
  return (
    <>
      {first ? (
        <Button onClick={show} size="sm">
          <NewTab action={action} suite={suite} />
          {suite.signInWith === undefined
            ? `Connect ${suite.name}`
            : `Sign in with ${suite.signInWith}`}
        </Button>
      ) : (
        <AddButton onClick={show} suite={suite} />
      )}
      <FormSheet
        footer={
          <>
            <ContinueButtons action={action} label="Connect" suite={suite} />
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
          const why = whyNotSite(asks, given.site ?? "", given.region ?? "");
          setProblem(why);
          if (why !== null) {
            return;
          }
          setOpen(false);
          // Inside the submit, so the browser lets the sign-in's tab open.
          onStart(
            suite,
            choice.take(suite, action),
            sentPrivately(event.nativeEvent) ? "private" : "here"
          );
        }}
        open={open}
        title={
          first ? `Connect ${suite.name}` : `Add another ${suite.name} account`
        }
      >
        <SiteChoice
          describedBy={`${field}-problem`}
          id={`${field}-site`}
          invalid={problem?.field === "site"}
          label={asks.name}
          onChange={setSite}
          options={asks.options}
          value={site}
        />
        <OAuthClientPicker
          onChange={choice.handleChange}
          site={site}
          suite={suite}
          value={choice.value}
        />
        {asks.region !== undefined && (
          <SiteChoice
            describedBy={`${field}-problem`}
            id={`${field}-region`}
            invalid={problem?.field === "region"}
            label={asks.region}
            onChange={setRegion}
            options={AWS_REGIONS}
            placeholder="us-east-1"
            value={region}
          />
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
  onChoose,
  problem,
}: {
  suite: SuiteRow;
  give: Give;
  manage: Manage;
  onStart: Start;
  /** Opens the checklist of a suite of several services. */
  onChoose: () => void;
  problem: string | null;
}) => {
  const bringIn = <ImportAccount manage={manage} suite={suite} />;
  if (suite.keyHere !== undefined) {
    return (
      <KeyAdder give={give} label="another" problem={problem} suite={suite} />
    );
  }
  if (suite.choices !== undefined) {
    return (
      <>
        <AddButton onClick={onChoose} suite={suite} />
        {bringIn}
      </>
    );
  }
  if (suite.asksSite !== undefined) {
    return (
      <>
        <SiteSignIn onStart={onStart} suite={suite} />
        {bringIn}
      </>
    );
  }
  const another = anotherAction(suite);
  return (
    <>
      <AddButton
        newTab
        onClick={() => {
          onStart(suite, another);
        }}
        suite={suite}
      />
      <PrivateTab
        action={another}
        label={`Add another ${suite.name} account in a private tab`}
        onStart={onStart}
        suite={suite}
      />
      {bringIn}
    </>
  );
};
