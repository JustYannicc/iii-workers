// The dialogs of a server's account: its name, what it may do, its limits, its removal.
import { useAtomSet, useBroadcasting } from "iii-effect-ui/react";
import type { ReactNode } from "react";

import { bothWays } from "../both-ways.ts";
import { aloud } from "../called.ts";
import { mcpCalled, whyNotMcpTitle } from "../mcp-accounts.ts";
import type { McpServiceShown } from "../mcp-accounts.ts";
import { calledAgain, isPersonal, renamedTo } from "../personal.ts";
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
  const live = useBroadcasting();
  const row = shown.row?.accounts.find(({ server }) => server === picked?.id);
  if (picked === undefined || row === undefined) {
    return null;
  }
  const calledAs = (now: boolean) =>
    mcpCalled(service.name, shown.row?.accounts ?? [], row.label, now);
  const called = calledAs(live);
  const { agents = "unknown", label } = row;
  const account = { label, service: service.id };
  return (
    <AccountMenu
      called={called}
      entry={entry}
      from={service.name}
      limits={noLimits(service.name)}
      logo={logo}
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
            say(
              bothWays((now) =>
                renamedTo("The account", title, now && isPersonal(title))
              )
            );
          });
        }
        return why;
      }}
      onUnname={() => {
        void calls.run(async () => {
          await rename(account);
          say(
            called.given === "original"
              ? "The account goes by its original name again."
              : calledAgain("The account", undefined, live)
          );
        });
      }}
      removal={{
        onRemove: () => {
          void calls.run(async () => {
            await remove(account);
            say(
              bothWays(
                (now) =>
                  `Removed ${aloud(calledAs(now), `the ${service.name} account`)}.`
              )
            );
          });
        },
        says: () =>
          `This signs the account out and removes it here. ${service.name} may still list the app as allowed. You can remove it there.`,
      }}
      uses={
        <AccountUses
          // A list read without mcp-client says nothing of now, whatever its row still holds.
          agents={shown.row?.mcp_client === "cant_check" ? "unknown" : agents}
          called={called}
          logo={logo}
          onClose={onClose}
          service={service}
        />
      }
    />
  );
};
