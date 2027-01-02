// Readiness comes from the sign-ins already read for this list, matched by account id.
import type { AccountRecord } from "./accounts.ts";
import { belongsTo } from "./agents-account.ts";
import type { ServiceAccountRow } from "./contracts.ts";
import { FROM } from "./token-use.ts";

export const withAgentsTools = (
  stored: readonly AccountRecord[],
  enabled: boolean
) => {
  const byId = new Map(stored.map((record) => [record.account_id, record]));
  const signIns = Map.groupBy(stored, (record) => record.with_account);
  return (row: ServiceAccountRow): ServiceAccountRow => {
    const { account_id: id, agents_way: choice } = row;
    if (id === undefined) {
      return row;
    }
    const account = byId.get(id);
    const signIn =
      enabled && account?.service === row.service
        ? signIns.get(id)?.find((each) => belongsTo(each, account))
        : undefined;
    if (choice === "unknown") {
      return {
        ...row,
        agents_tools: { ready: signIn?.status === "connected" },
      };
    }
    const tools = choice?.agents_use === "tools";
    if (signIn === undefined && !tools && choice?.went_back === undefined) {
      return row;
    }
    return {
      ...row,
      agents_tools: {
        ready: signIn?.status === "connected",
        ...(tools && !enabled && { switched_off: true as const }),
        ...((choice?.agents_after_untick ?? "by_date") === "by_date" && {
          api_until: new Date(FROM).toISOString(),
        }),
      },
    };
  };
};
