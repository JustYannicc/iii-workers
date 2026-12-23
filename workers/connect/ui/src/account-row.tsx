// One account of a suite: who it is at the service (its identity, never connect's name for it),
// its state, the services it has on with their logos, what a service wants of the person right now,
// and what can be done with it. connect's name for it is a tag the person may rename.

import { ConnectionStatusLabel } from "console-blocks/blocks/settings";
import { statusToneClasses } from "console-blocks/blocks/status-label";
import { Button, buttonVariants } from "console-blocks/ui/button";
import { ExternalLink } from "lucide-react";
import { useState } from "react";

import { AskedInputs } from "./account-inputs.tsx";
import { AccountLabels, AccountServices } from "./account-services.tsx";
import type { Give, Start } from "./actions.ts";
import { KeyAdder } from "./add-account.tsx";
import { CheckAgain } from "./check-again.tsx";
import { cannotLine, limitLines, ticksAgain, withheldLine } from "./choices.ts";
import { AddMissing, OpenChecklist } from "./choose-services.tsx";
import { dayOf, declaredAccountLine } from "./declared.ts";
import { AccountLimits } from "./limits.tsx";
import { QUIET, accountLook, accountTitle, reconnectPlace } from "./look.ts";
import { AccountMenu, RenameAccount } from "./manage.tsx";
import type { Manage } from "./manage.tsx";
import {
  AccountClient,
  OAuthClientPicker,
  useClientChoice,
} from "./oauth-client-picker.tsx";
import { OpenSignIn } from "./open-sign-in.tsx";
import { AccountSignIn, NewTab } from "./sign-in-buttons.tsx";
import type { AccountRow, Action, SignInInput, SuiteRow } from "./suites.ts";

/** What can be done with an account: its sign-ins, and its menu. */
const AccountActions = ({
  row,
  suite,
  onStart,
  onChoose,
  prepare,
  manage,
  give,
  problem,
}: {
  row: AccountRow;
  suite: SuiteRow;
  onStart: Start;
  /** Opens the checklist of the suite's services for this account. */
  onChoose: () => void;
  /** A sign-in with the app picked on the suite's row, as onStart sends it. */
  prepare: (action: Action) => Action;
  manage: Manage;
  give: Give;
  problem: string | null;
}) => {
  const renewal = row.again;
  const { byKey, inMenu, replaceKey } = reconnectPlace(suite, row);
  const { title } = accountTitle(row);
  const reviewAt = row.review?.url;
  const menu = (onReplaceKey?: () => void) => (
    <AccountMenu
      give={give}
      manage={manage}
      onChoose={
        suite.choices !== undefined && row.turnOn.length > 0
          ? onChoose
          : undefined
      }
      onReplaceKey={onReplaceKey}
      problem={problem}
      reconnect={
        inMenu && renewal !== undefined
          ? { action: renewal, onStart }
          : undefined
      }
      row={row}
      startOver={
        row.openSignIn?.over === undefined || suite.cannotStart !== undefined
          ? undefined
          : { action: row.openSignIn.over, onStart }
      }
      suite={suite}
    />
  );
  // One button for everything the account lacks; a suite without a checklist has one per service.
  const single = suite.choices === undefined ? row.turnOn : [];
  const signIn = <AccountSignIn row={row} suite={suite} onStart={onStart} />;
  return (
    <div className="flex max-w-full shrink-0 flex-wrap items-center gap-2">
      {reviewAt !== undefined && (
        <a
          aria-label={`Review ${title} at ${suite.name}`}
          className={buttonVariants({ size: "sm" })}
          href={reviewAt}
          rel="noopener noreferrer"
          target="_blank"
        >
          <ExternalLink aria-hidden data-icon="inline-start" />
          Review
          <span className="sr-only"> (opens in a new tab)</span>
        </a>
      )}
      {suite.choices !== undefined && (
        <AddMissing
          onChoose={onChoose}
          onStart={onStart}
          prepare={prepare}
          row={row}
          suite={suite}
          title={title}
        />
      )}
      {single.map((service) => (
        <Button
          aria-label={`Turn on ${service.name} for ${title}`}
          key={service.service}
          onClick={() => {
            onStart(suite, service.action);
          }}
          size="sm"
          variant="outline"
        >
          <NewTab action={service.action} suite={suite} />
          Turn on {service.name}
        </Button>
      ))}
      {byKey && (
        <KeyAdder
          account={row.account}
          give={give}
          label="reconnect"
          problem={problem}
          suite={suite}
          title={title}
        />
      )}
      {row.openSignIn !== undefined && (
        <OpenSignIn manage={manage} row={row} suite={suite} />
      )}
      {row.unconfirmed === undefined ? (
        signIn
      ) : (
        <CheckAgain manage={manage} row={row} suite={suite}>
          {signIn}
        </CheckAgain>
      )}
      {/* A key suite's menu stays inside its key sheet whether or not Replace key is offered now, so
          a sheet the menu opened is not lost when the account's state changes. */}
      {suite.keyHere === undefined ? (
        menu()
      ) : (
        <KeyAdder
          account={row.account}
          button={(handleOpen) => menu(replaceKey ? handleOpen : undefined)}
          give={give}
          label="replace"
          problem={problem}
          suite={suite}
          title={title}
        />
      )}
    </div>
  );
};

export const AccountItem = ({
  row,
  suite,
  onStart,
  prepare,
  asked,
  give,
  manage,
  problem,
}: {
  row: AccountRow;
  suite: SuiteRow;
  onStart: Start;
  /** The suite's last sign-in for several services, whichever account it was for. */
  asked?: SignInInput | undefined;
  /** A sign-in with the app picked on the suite's row, as onStart sends it. */
  prepare: (action: Action) => Action;
  give: Give;
  manage: Manage;
  /** What connect said of the suite's last try, shown in a sheet the account's row opened. */
  problem: string | null;
}) => {
  const site = row.again?.input.site ?? row.turnOn[0]?.action.input.site;
  const choice = useClientChoice(suite, site);
  const handleStart: Start = (target, action, way) => {
    onStart(target, choice.take(target, action), way);
  };
  const [choosing, setChoosing] = useState(false);
  const look = accountLook(suite, row);
  const { title, who } = accountTitle(row);
  const withheld = withheldLine(suite, row);
  const cannot = cannotLine(suite, row);
  return (
    <li className="flex flex-wrap items-start gap-x-3 gap-y-2 p-3">
      <div className="flex min-w-0 flex-1 basis-56 flex-col gap-1.5">
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="min-w-0 text-sm font-medium [overflow-wrap:anywhere]">
            {title}
          </span>
          {look !== null && <ConnectionStatusLabel {...look} />}
          <RenameAccount manage={manage} row={row} suite={suite} />
        </span>
        {who !== undefined && (
          <span className={`${QUIET} [overflow-wrap:anywhere]`}>{who}</span>
        )}
        {suite.accounts.length > 1 && title !== row.account && (
          <span className={QUIET}>Approvals call it {row.account}.</span>
        )}
        <AccountClient row={row} suite={suite} />
        {site !== undefined && (
          <OAuthClientPicker
            account={row.account}
            onChange={choice.handleChange}
            site={site}
            suite={suite}
            value={choice.value}
          />
        )}
        <AccountLabels row={row} suite={suite} />
        <AccountServices row={row} suite={suite} />
        <AccountLimits row={row} suite={suite} />
        {limitLines(suite, row).map((line) => (
          <p
            className={`text-sm text-pretty ${statusToneClasses.warning}`}
            key={line}
          >
            {line}
          </p>
        ))}
        {withheld !== undefined && (
          <p className={`${QUIET} text-pretty`}>{withheld}</p>
        )}
        {cannot !== undefined && (
          <p className={`${QUIET} text-pretty`}>{cannot}</p>
        )}
        {row.details.length > 0 && (
          <p className={QUIET}>
            {row.details
              .map(({ label, value }) => `${label}: ${value}`)
              .join(" · ")}
          </p>
        )}
        {suite.readBy !== undefined && (
          <p className={QUIET}>
            Only the part of this server it belongs to can use it.
          </p>
        )}
        {declaredAccountLine(suite, row) !== undefined && (
          <p className={`text-sm text-pretty ${statusToneClasses.bad}`}>
            {declaredAccountLine(suite, row)}
          </p>
        )}
        {row.openSignIn !== undefined && (
          <p className={QUIET}>
            {row.openSignIn.checking === true
              ? "Still checking your sign-in. One moment. If the tab asks for something else, do that and press I'm signed in again."
              : `Sign in to ${suite.name} in the tab iii opened. This page updates by itself once you're in. If it doesn't, press I'm signed in.`}
          </p>
        )}
        {row.pendingCheck !== undefined && (
          <p className={QUIET}>
            {row.pendingCheck.checkedAt !== undefined &&
              `Last checked on ${dayOf(row.pendingCheck.checkedAt)}. `}
            Couldn&apos;t check just now. We&apos;ll try again shortly.
          </p>
        )}
        {row.note !== undefined && (
          <p className={`text-sm text-pretty ${statusToneClasses.bad}`}>
            {row.note}
          </p>
        )}
        <AskedInputs give={give} row={row} suite={suite} />
      </div>
      <AccountActions
        give={give}
        manage={manage}
        onChoose={() => {
          setChoosing(true);
        }}
        onStart={handleStart}
        prepare={prepare}
        problem={problem}
        row={row}
        suite={suite}
      />
      <OpenChecklist
        choosing={
          choosing
            ? {
                base: { account: row.account },
                row,
                ticked: ticksAgain(asked, row.account, row),
              }
            : undefined
        }
        manage={manage}
        onClose={() => {
          setChoosing(false);
        }}
        onStart={handleStart}
        prepare={prepare}
        suite={suite}
      />
    </li>
  );
};
