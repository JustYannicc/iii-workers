// The one line on an account's row while its service refused it or nearly nothing is left of a limit.
// Otherwise show the shared daily count closest to its limit.
import type { listLimits } from "../../../src/contracts.ts";
import { callsUsed, dailyFor } from "../daily-limits.ts";
import { firstStop } from "../limit-words.ts";
import type { SuiteRow } from "../suites.ts";
import type { Account } from "./service.ts";

type Limits = typeof listLimits.output.Type;

/** An account that works, with what stops it first, by its service where it has several. */
export const withLimit = (
  account: Account,
  suite: SuiteRow,
  limits: Limits | undefined,
  now: number
): Account => {
  const row = suite.accounts.find((each) => each.account === account.id);
  if (
    limits === undefined ||
    row === undefined ||
    account.status.state !== "connected"
  ) {
    return account;
  }
  const [first] = limits.accounts
    .flatMap((entry) => {
      const service = suite.services.find(({ id }) => id === entry.service);
      const stop =
        entry.suite === suite.id &&
        entry.account === account.id &&
        service !== undefined &&
        row.on.includes(service.name)
          ? firstStop(entry, limits.low_percent, now)
          : undefined;
      return service === undefined || stop === undefined
        ? []
        : [{ ...stop, service: service.name }];
    })
    .toSorted((a, b) => a.left - b.left);
  if (first === undefined) {
    const [daily] = dailyFor(limits.daily, row, now);
    if (daily === undefined || daily.used === null) {
      return account;
    }
    return {
      ...account,
      left: `Your agents · ${callsUsed(daily)} · ${daily.functions}`,
    };
  }
  const { service, text } = first;
  return {
    ...account,
    left: suite.services.length > 1 ? `${service} · ${text}` : text,
  };
};
