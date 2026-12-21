// One account of a suite: who it is at the service (its identity, never connect's name for it),
// its state, the services it has on with their logos, what its services still ask of the person,
// and what can be done with it. connect's name for it is a tag the person may rename.

import { ConnectionStatusLabel } from "console-blocks/blocks/settings";
import { statusToneClasses } from "console-blocks/blocks/status-label";
import { Tag } from "console-blocks/blocks/tag";
import { Button, buttonVariants } from "console-blocks/ui/button";
import { ExternalLink } from "lucide-react";

import { AccountServices, InputLabel } from "./account-services.tsx";
import { inputSend } from "./actions.ts";
import type { Give, Start } from "./actions.ts";
import { KeyAdder } from "./add-account.tsx";
import { declaredAccountLine } from "./declared.ts";
import { InputForm } from "./give.tsx";
import {
  QUIET,
  accountLook,
  accountTags,
  accountTitle,
  reconnectPlace,
} from "./look.ts";
import { AccountMenu, RenameAccount } from "./manage.tsx";
import type { Manage } from "./manage.tsx";
import {
  AccountClient,
  OAuthClientPicker,
  useClientChoice,
} from "./oauth-client-picker.tsx";
import { useRowDialogs } from "./row-dialogs.ts";
import { AccountSignIn, NewTab } from "./sign-in-buttons.tsx";
import type { AccountRow, InputRow, SuiteRow } from "./suites.ts";

/** An account's inputs: what each service asks of the person, given or not, with its form. */
const Inputs = ({
  row,
  suite,
  give,
}: {
  row: AccountRow;
  suite: SuiteRow;
  give: Give;
}) => {
  const { confirm } = useRowDialogs();
  const { title } = accountTitle(row);
  const forget = async (input: InputRow) => {
    const sure = await confirm({
      confirmLabel: "Forget",
      description: `What you gave for ${title} is deleted. Requests that need it are refused until you give it again.`,
      title: `Forget ${input.label}?`,
      tone: "danger",
    });
    if (sure) {
      give.forgetInput(suite, row, input);
    }
  };
  return (
    <ul className="flex flex-col gap-3">
      {row.inputs.map((input) => (
        <li
          className="flex flex-col gap-2 rounded-lg border p-3"
          key={`${input.service}:${input.name}`}
        >
          <div className="flex flex-wrap items-center gap-2">
            <InputLabel input={input} suite={suite} />
            <Tag tone={input.given ? "good" : "warning"}>
              {input.given ? "Given" : "Not given"}
            </Tag>
            {input.given && (
              <Button
                aria-label={`Forget ${input.label} for ${title}`}
                className="ml-auto"
                onClick={() => {
                  void forget(input);
                }}
                size="sm"
                variant="ghost"
              >
                Forget
              </Button>
            )}
          </div>
          {input.once && (
            <p className={QUIET}>
              Used once: it&rsquo;s forgotten after the first request that
              carries it goes through.
            </p>
          )}
          <InputForm
            account={row.account}
            field={give.field}
            input={input}
            onGive={async (value) => {
              await give.giveInput(suite, row, input, value);
            }}
            pending={give.pending(inputSend(row.account, input))}
          />
        </li>
      ))}
    </ul>
  );
};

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
      {replaceKey && (
        <KeyAdder
          account={row.account}
          give={give}
          label="replace"
          problem={problem}
          suite={suite}
          title={title}
        />
      )}
      <AccountSignIn row={row} suite={suite} onStart={onStart} />
      <AccountMenu
        manage={manage}
        reconnect={
          inMenu && renewal !== undefined
            ? { action: renewal, onStart }
            : undefined
        }
        row={row}
        suite={suite}
      />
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
  const tags = accountTags(suite, row);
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
        {(tags.isDefault || tags.labels.length > 0) && (
          <span className="flex flex-wrap items-center gap-1">
            {tags.isDefault && <Tag tone="info">Default</Tag>}
            {tags.labels.map((label) => (
              <Tag key={label}>{label}</Tag>
            ))}
          </span>
        )}
        <AccountServices row={row} suite={suite} />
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
        {row.note !== undefined && (
          <p className={`text-sm text-pretty ${statusToneClasses.bad}`}>
            {row.note}
          </p>
        )}
        {row.inputs.length > 0 && (
          <Inputs give={give} row={row} suite={suite} />
        )}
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
