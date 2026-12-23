// A deliberate client choice applies to the next sign-in. Leaving it automatic lets Connect keep
// an existing account on its saved client, or choose the right default for a site's own address.
import { CopyButton } from "console-blocks/copy-button";
import { Field, FieldLabel } from "console-blocks/ui/field";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "console-blocks/ui/select";
import { useState } from "react";

import { RedirectUris } from "./redirect-uris.tsx";
import { clientsAt } from "./suites.ts";
import type { Action, AccountRow, OAuthApp, SuiteRow } from "./suites.ts";

const AUTOMATIC = "__connect_automatic__";

/** A client's ref for an account listed in connect::clients::list, if the page can see it. */
export const clientForAccount = (
  suite: SuiteRow,
  account: string
): OAuthApp | undefined =>
  suite.clients?.find((client) => client.accounts.includes(account));

/** A selected ref remains valid only while that client can still be used. */
export const usableClientChoice = (
  suite: SuiteRow,
  clientRef: string | undefined,
  site?: string
): string | undefined =>
  clientsAt(suite, site).find((client) => client.ref === clientRef)?.ref;

/** A deliberate selection carried into the start call before any confirmation is shown. */
export const withClientChoice = (
  action: Action,
  clientRef: string | undefined
): Action =>
  clientRef === undefined
    ? action
    : { ...action, input: { ...action.input, client_ref: clientRef } };

/** Forget a removed client and consume a choice only for this suite's own sign-in. */
export const useClientChoice = (suite: SuiteRow, site?: string) => {
  const [selected, setSelected] = useState<{ ref: string }>();
  const value = usableClientChoice(suite, selected?.ref, site);
  if (selected?.ref !== value) {
    setSelected(undefined);
  }
  return {
    value,
    handleChange: (ref: string | undefined) => {
      setSelected(ref === undefined ? undefined : { ref });
    },
    take: (row: SuiteRow, action: Action) => {
      if (row.id !== suite.id || value === undefined) {
        return action;
      }
      const ref = usableClientChoice(row, value, action.input.site);
      if (ref === undefined) {
        return action;
      }
      return {
        ...withClientChoice(action, ref),
        onClientUsed: () => {
          // A late start must not consume a newer choice, even of the same client.
          setSelected((current) =>
            current === selected ? undefined : current
          );
        },
      };
    },
  };
};

/**
 * Whether a sole client still has to be picked: an existing account can have lost its old one, and
 * then only an explicit pick moves it to this one on its next sign-in.
 */
const needsPick = (
  suite: SuiteRow,
  only: OAuthApp,
  account: string | undefined,
  site: string | undefined
): boolean => {
  if (account !== undefined) {
    return !only.accounts.includes(account);
  }
  return site === undefined
    ? !suite.accounts.every((row) => only.accounts.includes(row.account))
    : !only.isDefault;
};

/** Let a person select a client for the next sign-in, or keep Connect's default behavior. */
export const OAuthClientPicker = ({
  account,
  suite,
  site,
  value,
  onChange,
}: {
  /** The account it signs in again, on that account's row; none for a new one. */
  account?: string;
  suite: SuiteRow;
  site?: string | undefined;
  value: string | undefined;
  onChange: (clientRef: string | undefined) => void;
}) => {
  const clients = clientsAt(suite, site);
  const [first] = clients;
  if (
    first === undefined ||
    (clients.length === 1 && !needsPick(suite, first, account, site))
  ) {
    return null;
  }
  const selected = clients.find((client) => client.ref === value);
  const address = first.site ?? suite.name;
  const items = [
    { label: "Automatic", value: AUTOMATIC },
    ...clients.map((client) => ({
      label: `${client.name}${client.isDefault ? " · default" : ""}`,
      value: client.ref,
    })),
  ];
  return (
    <Field
      className={
        site === undefined
          ? "max-w-96 min-w-0 pb-3 @md:pl-13"
          : "max-w-96 min-w-0"
      }
    >
      <FieldLabel>Client for the next sign-in</FieldLabel>
      <Select
        items={items}
        onValueChange={(next) => {
          onChange(next === AUTOMATIC || next === null ? undefined : next);
        }}
        value={selected?.ref ?? AUTOMATIC}
      >
        <SelectTrigger aria-label={`Client for the next sign-in to ${address}`}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {items.map((item) => (
            <SelectItem key={item.value} value={item.value}>
              {item.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {selected === undefined ? (
        <p className="text-muted-foreground text-xs">
          Automatic keeps the account’s client at the same sign-in address. For
          a new account or a new sign-in address, it uses the current default.
        </p>
      ) : (
        <div className="flex min-w-0 flex-col gap-2">
          <p className="text-sm [overflow-wrap:anywhere]">
            {selected.name} · Client ID <code>{selected.clientId}</code>
          </p>
          <RedirectUris app={selected.redirects} Copy={CopyButton} />
        </div>
      )}
    </Field>
  );
};

/** A visible note showing which OAuth app an account is already bound to. */
export const AccountClient = ({
  row,
  suite,
}: {
  row: AccountRow;
  suite: SuiteRow;
}) => {
  const client = clientForAccount(suite, row.account);
  // With one app there is nothing to tell apart, unless it no longer works.
  const says = (suite.clients ?? []).length > 1 || client?.usable === false;
  return client === undefined || !says ? null : (
    <p className="text-muted-foreground text-sm text-pretty">
      OAuth app: <span className="text-foreground">{client.name}</span>
      {client.site !== undefined && ` · ${client.site}`}
      {!client.usable && " · Previous sign-in address"}
    </p>
  );
};
