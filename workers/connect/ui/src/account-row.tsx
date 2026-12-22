// One account of a suite: who it is at the service (its identity, never connect's name for it),
// its state, the services it has on with their logos, what a service wants of the person right now,
// and what can be done with it. connect's name for it is a tag the person may rename.

import { ConnectionStatusLabel } from "console-blocks/blocks/settings";
import { statusToneClasses } from "console-blocks/blocks/status-label";
import { Button, buttonVariants } from "console-blocks/ui/button";
import { ExternalLink } from "lucide-react";

import { AskedInputs } from "./account-inputs.tsx";
import { AccountLabels, AccountServices } from "./account-services.tsx";
import type { Give, Start } from "./actions.ts";
import { KeyAdder } from "./add-account.tsx";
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
import { AccountSignIn, NewTab } from "./sign-in-buttons.tsx";
import type { AccountRow, SuiteRow } from "./suites.ts";

/** What can be done with an account: its sign-ins, and its menu. */
const AccountActions = ({
  row,
  suite,
  onStart,
  manage,
  give,
  problem,
}: {
  row: AccountRow;
  suite: SuiteRow;
  onStart: Start;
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
      onReplaceKey={onReplaceKey}
      problem={problem}
      reconnect={
        inMenu && renewal !== undefined
          ? { action: renewal, onStart }
          : undefined
      }
      row={row}
      suite={suite}
    />
  );
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-2">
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
      {row.turnOn.map((service) => (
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
      <AccountSignIn row={row} suite={suite} onStart={onStart} />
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
  give,
  manage,
  problem,
}: {
  row: AccountRow;
  suite: SuiteRow;
  onStart: Start;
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
  const look = accountLook(suite, row);
  const { title, who } = accountTitle(row);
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
        <AccountClient row={row} suite={suite} />
        {site !== undefined && (
          <OAuthClientPicker
            onChange={choice.handleChange}
            site={site}
            suite={suite}
            value={choice.value}
          />
        )}
        <AccountLabels row={row} suite={suite} />
        <AccountServices row={row} suite={suite} />
        <AccountLimits row={row} suite={suite} />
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
        onStart={handleStart}
        problem={problem}
        row={row}
        suite={suite}
      />
    </li>
  );
};
