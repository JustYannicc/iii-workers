// The dialogs of a server's account: its name, what it may do, its limits, its removal.
import { useAtomSet } from "iii-effect-ui/react";
import type { ReactNode } from "react";

import { whyNotMcpTitle } from "../mcp-accounts.ts";
import type { McpServiceShown } from "../mcp-accounts.ts";
import { announce, removeMcpAccount, renameMcpAccount } from "../state.ts";
import { tidyTitle } from "../steps.ts";
import { AccountUses } from "./account-uses.tsx";
import type { Calls } from "./mcp-sign-in.ts";
import { AccountMenu, noLimits } from "./menu-dialog.tsx";
import type { AccountMenuEntry } from "./menu-dialog.tsx";
import type { Account, Service } from "./service.ts";

export const McpMenu = ({
  account: picked,
  calls,
  entry,
  logo,
  onClose,
  service,
  shown,
}: {
  /** None once the list no longer has it. */
  readonly account: Account | undefined;
  readonly calls: Calls;
  readonly entry: AccountMenuEntry;
  readonly logo: ReactNode;
  readonly onClose: () => void;
  readonly service: Service;
  readonly shown: McpServiceShown;
}) => {
  const rename = useAtomSet(renameMcpAccount, { mode: "promise" });
  const remove = useAtomSet(removeMcpAccount, { mode: "promise" });
  const say = useAtomSet(announce);
  const row = shown.row?.accounts.find(({ server }) => server === picked?.id);
  if (picked === undefined || row === undefined) {
    return null;
  }
  const { name } = picked;
  const { agents = "unknown", label } = row;
  const account = { label, service: service.id };
  return (
    <AccountMenu
      entry={entry}
      limits={noLimits(service.name)}
      logo={logo}
      name={name}
      onClose={onClose}
      onRename={(typed) => {
        const title = tidyTitle(typed);
        const why = whyNotMcpTitle(
          service.name,
          shown.row?.accounts ?? [],
          row,
          title
        );
        if (why === null) {
          void calls.run(async () => {
            await rename({ ...account, title });
            say(`The account is now called ${title}.`);
          });
        }
        return why;
      }}
      removal={{
        onRemove: () => {
          void calls.run(async () => {
            await remove(account);
            say(`Removed ${name}.`);
          });
        },
        says: `This signs the account out and removes it here. ${service.name} may still list the app as allowed. You can remove it there.`,
      }}
      uses={
        <AccountUses
          // A list read without mcp-client says nothing of now, whatever its row still holds.
          agents={shown.row?.mcp_client === "cant_check" ? "unknown" : agents}
          logo={logo}
          name={name}
          onClose={onClose}
          service={service}
        />
      }
    />
  );
};
