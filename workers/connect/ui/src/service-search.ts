// Match only names the person sees, an email or a phone number under its cover among them. Keep the
// whole row, including every way to sign in.
import { mcpTitles } from "../../src/mcp-titles.ts";
import { accountTitle, calledIn } from "./look.ts";
import type { ServiceRow } from "./service-list.ts";
import { stepAccountTitle, stepCalled } from "./steps.ts";
import type { SuiteRow } from "./suites.ts";

const normalized = (text: string) => text.trim().normalize().toLowerCase();

const suiteMatches = (suite: SuiteRow, matches: (text?: string) => boolean) =>
  matches(suite.name) ||
  matches(suite.without?.has) ||
  suite.services.some((service) => matches(service.name)) ||
  suite.accounts.some((account) => {
    const { title, who } = accountTitle(account);
    const { details, tag } = calledIn(suite, account);
    return (
      matches(title) ||
      matches(who) ||
      matches(tag) ||
      details.some(matches) ||
      matches(account.email) ||
      account.labels.some(matches) ||
      account.tools?.some(({ name }) => matches(name)) === true
    );
  });

export const searchServices = (
  rows: readonly ServiceRow[],
  search: string,
  /** Whether the console is on a stream or a shared screen. */
  live = false
): readonly ServiceRow[] => {
  const query = normalized(search);
  if (query === "") {
    return rows;
  }
  const matches = (text?: string) =>
    text !== undefined && normalized(text).includes(query);
  return rows.filter(
    (row) =>
      matches(row.name) ||
      row.unserved.some((stored) => matches(stored.name)) ||
      row.suites.some((suite) =>
        [suite, ...(suite.otherWays ?? [])].some((way) =>
          suiteMatches(way, matches)
        )
      ) ||
      row.steps.some(
        (step) =>
          matches(step.name) ||
          step.accounts.some((account) => {
            const { title, who } = stepAccountTitle(account, step.name);
            return (
              matches(title) ||
              matches(who) ||
              matches(stepCalled(step, account, live).tag)
            );
          })
      ) ||
      row.mcp.some(
        (service) =>
          matches(service.name) ||
          matches(service.manual?.host) ||
          [
            ...mcpTitles(service.name, service.row?.accounts ?? []).values(),
          ].some(matches)
      )
  );
};
