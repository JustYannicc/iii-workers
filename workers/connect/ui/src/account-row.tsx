// One account of a suite: who it is at the service (its identity, never connect's name for it),
// its state, the services it has on with their logos, what its services still ask of the person,
// and what can be done with it. connect's name for it is a tag the person may rename.
import { useConfirm } from "@iii-dev/console-ui";
import { ConnectionStatusLabel } from "console-blocks/blocks/settings";
import { statusToneClasses } from "console-blocks/blocks/status-label";
import { Tag } from "console-blocks/blocks/tag";
import { Button } from "console-blocks/ui/button";
import { ServiceLogo } from "service-logos/react";

import { inputSend } from "./actions.ts";
import type { Give, Start } from "./actions.ts";
import { KeyAdder } from "./add-account.tsx";
import { declaredAccountLine } from "./declared.ts";
import { InputForm } from "./give.tsx";
import {
  QUIET,
  accountLook,
  accountTags,
  reconnectPlace,
  servicesOn,
} from "./look.ts";
import { AccountMenu } from "./manage.tsx";
import type { Manage } from "./manage.tsx";
import { NewTab, PrivateTab } from "./sign-in-buttons.tsx";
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
  const { confirm, dialog } = useConfirm();
  const forget = async (input: InputRow) => {
    const sure = await confirm({
      confirmLabel: "Forget",
      description: `What you gave for ${row.who} is deleted. Requests that need it are refused until you give it again.`,
      title: `Forget ${input.label}?`,
      tone: "danger",
    });
    if (sure) {
      give.forgetInput(suite, row, input);
    }
  };
  return (
    <>
      {dialog}
      <ul className="flex flex-col gap-3">
        {row.inputs.map((input) => (
          <li
            className="flex flex-col gap-2 rounded-lg border p-3"
            key={`${input.service}:${input.name}`}
          >
            <div className="flex flex-wrap items-center gap-2">
              {suite.services.length > 1 && (
                <ServiceLogo decorative service={input.service} size={16} />
              )}
              <span className="min-w-0 text-sm font-medium">
                {input.label}
                {suite.services.length > 1 ? ` · ${input.serviceName}` : ""}
              </span>
              <Tag tone={input.given ? "good" : "warning"}>
                {input.given ? "Given" : "Not given"}
              </Tag>
              {input.given && (
                <Button
                  aria-label={`Forget ${input.label} for ${row.who}`}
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
    </>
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
  const { byKey, inMenu, onRow, replaceKey } = reconnectPlace(suite, row);
  const again =
    suite.signInWith !== undefined && row.needsPerson
      ? "Sign in again"
      : "Reconnect";
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-2">
      {row.turnOn.map((service) => (
        <Button
          aria-label={`Turn on ${service.name} for ${row.who}`}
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
        />
      )}
      {replaceKey && (
        <KeyAdder
          account={row.account}
          give={give}
          label="replace"
          problem={problem}
          suite={suite}
        />
      )}
      {onRow && !byKey && (
        <Button
          aria-label={`${again} for ${row.who} at ${suite.name}`}
          onClick={() => {
            onStart(suite, row.again);
          }}
          size="sm"
        >
          <NewTab action={row.again} suite={suite} />
          {again}
        </Button>
      )}
      {onRow && !byKey && (
        <PrivateTab
          action={row.again}
          label={`${again} for ${row.who} at ${suite.name} in a private tab`}
          onStart={onStart}
          suite={suite}
        />
      )}
      <AccountMenu
        manage={manage}
        reconnect={inMenu ? { action: row.again, onStart } : undefined}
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
  const look = accountLook(suite, row);
  const on = servicesOn(suite, row);
  const tags = accountTags(suite, row);
  return (
    <li className="flex flex-wrap items-start gap-x-3 gap-y-2 p-3">
      <div className="flex min-w-0 flex-1 basis-56 flex-col gap-1.5">
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="min-w-0 text-sm font-medium [overflow-wrap:anywhere]">
            {row.who}
          </span>
          <ConnectionStatusLabel {...look} />
        </span>
        {(tags.isDefault ||
          tags.name !== undefined ||
          tags.labels.length > 0) && (
          <span className="flex flex-wrap items-center gap-1">
            {tags.isDefault && <Tag tone="info">Default</Tag>}
            {tags.name !== undefined && (
              <Tag className="font-mono">{tags.name}</Tag>
            )}
            {tags.labels.map((label) => (
              <Tag key={label}>{label}</Tag>
            ))}
          </span>
        )}
        {suite.services.length > 1 && on.length > 0 && (
          <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
            {on.map((service) => (
              <span
                className="text-muted-foreground inline-flex items-center gap-1.5 text-sm"
                key={service.id}
              >
                <ServiceLogo decorative service={service.id} size={16} />
                {service.name}
              </span>
            ))}
          </span>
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
            Its key is read only by the part of this server it belongs to.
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
        onStart={onStart}
        problem={problem}
        row={row}
        suite={suite}
      />
    </li>
  );
};
