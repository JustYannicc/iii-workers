// The command-line tools that use a connected account: which row each belongs to, and what the row
// says of them. A tool is no sign-in of its own, so it is one more line on the account it uses.
import { namesIn } from "./choices.ts";
import type { ToolInUse } from "./page-lists.ts";
import type { AccountRow, SuiteRow } from "./suites.ts";

/** The rows with each tool on the account it uses, by the service's id and the account's name. */
export const withTools = (
  suites: readonly SuiteRow[],
  tools: readonly ToolInUse[]
): readonly SuiteRow[] => {
  if (tools.length === 0) {
    return suites;
  }
  const inSuite = (suite: SuiteRow): SuiteRow => {
    const names = new Map(suite.services.map(({ id, name }) => [id, name]));
    const own = tools.filter(({ service }) => names.has(service));
    const row =
      own.length === 0
        ? suite
        : {
            ...suite,
            accounts: suite.accounts.map((account) => {
              // A tool loses a signed-out account and a service that is turned off at once, before
              // it was tried again and its worker says so.
              const used = own.filter(
                ({ account: name, service }) =>
                  name === account.account &&
                  !account.needsPerson &&
                  account.on.includes(names.get(service) ?? "")
              );
              return used.length === 0 ? account : { ...account, tools: used };
            }),
          };
    return row.otherWays === undefined
      ? row
      : { ...row, otherWays: row.otherWays.map(inSuite) };
  };
  return suites.map(inSuite);
};

/**
 * What an account's row says of its tools. One that did not answer as the account is left out:
 * nothing here could be done about it, and the account's own line says what is wrong with that.
 */
export const toolLines = ({ tools = [] }: AccountRow): readonly string[] => {
  const names = tools.filter(({ works }) => works).map(({ name }) => name);
  return names.length === 0
    ? []
    : [
        `Also used by the command-line ${names.length === 1 ? "tool" : "tools"} ${namesIn(names)}.`,
      ];
};
