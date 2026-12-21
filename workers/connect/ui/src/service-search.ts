// Match only names the person sees. Keep the whole row, including every way to sign in.
import { accountTitle } from "./look.ts";
import type { ServiceRow } from "./service-list.ts";
import { stepAccountTitle } from "./steps.ts";
import type { Snapshot, SuiteRow } from "./suites.ts";

const normalized = (text: string) => text.trim().normalize().toLowerCase();

const suiteMatches = (suite: SuiteRow, matches: (text?: string) => boolean) =>
  matches(suite.name) ||
  suite.services.some((service) => matches(service.name)) ||
  suite.accounts.some((account) => {
    const { title, who } = accountTitle(account);
    return matches(title) || matches(who) || account.labels.some(matches);
  });

export const searchServices = (
  rows: readonly ServiceRow[],
  refused: NonNullable<Snapshot["refused_registrations"]>,
  search: string
) => {
  const query = normalized(search);
  if (query === "") {
    return { rows, refused };
  }
  const matches = (text?: string) =>
    text !== undefined && normalized(text).includes(query);
  return {
    rows: rows.filter(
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
              return matches(title) || matches(who);
            })
        ) ||
        row.mcp.some(
          (service) =>
            matches(service.name) ||
            service.row?.accounts.some((account) => matches(account.label)) ===
              true
        )
    ),
    refused: refused.filter(
      (row) => matches(row.worker) || matches(row.service)
    ),
  };
};
