import type { UsageAccountSeries } from "../../../src/history-contract.ts";

/** Account pages read for one drilldown; past this the drilldown says it is partial. */
export const accountPages = 20;

export interface SeriesRead {
  readonly groups: readonly UsageAccountSeries[];
  readonly truncated: boolean;
  readonly asOfChanged: boolean;
}

/** A single account may have buckets on more than one page. */
export const addAccountPage = (
  groups: Map<string, UsageAccountSeries>,
  page: readonly UsageAccountSeries[]
) => {
  for (const group of page) {
    const key = JSON.stringify([
      group.key.provider,
      group.key.account,
      group.accountDisplay,
    ]);
    const previous = groups.get(key);
    groups.set(
      key,
      previous === undefined
        ? group
        : { ...group, buckets: [...previous.buckets, ...group.buckets] }
    );
  }
};
