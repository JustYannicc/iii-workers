// The accounts an agent connected with a key from the person's password vault: the person never
// pasted that key, so the row says which item it came from. Connect answers it to its page alone.
import type { accountsFromVault } from "../../src/contracts.ts";
import type { AccountRow, SuiteRow } from "./suites.ts";

/** An account connected that way, by its suite's id and its name, with the item's name then. */
export type VaultAccount =
  (typeof accountsFromVault.output.Type)["accounts"][number];

/** The rows with each item's name on the account that was connected with its key. */
export const withVaultItems = (
  suites: readonly SuiteRow[],
  items: readonly VaultAccount[]
): readonly SuiteRow[] => {
  if (items.length === 0) {
    return suites;
  }
  const inSuite = (suite: SuiteRow): SuiteRow => {
    const own = new Map(
      items.flatMap(({ account, item, service }) =>
        service === suite.id ? [[account, item] as const] : []
      )
    );
    const row = {
      ...suite,
      accounts: suite.accounts.map((account) => {
        const vaultItem = own.get(account.account);
        return vaultItem === undefined ? account : { ...account, vaultItem };
      }),
    };
    return suite.otherWays === undefined
      ? row
      : { ...row, otherWays: suite.otherWays.map(inSuite) };
  };
  return suites.map(inSuite);
};

/** What an account's row says of the vault item its key came from. */
export const vaultLine = ({ vaultItem }: AccountRow): string | undefined =>
  vaultItem === undefined
    ? undefined
    : `Connected by an agent with “${vaultItem}” from your password vault.`;
