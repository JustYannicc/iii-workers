import * as Schema from "effect/Schema";
import { fakeConsole } from "iii-effect-ui/testing";

import { removeAccount, setEnabled } from "../../src/accounts-contract.ts";
import { balanceApply, balanceExplain } from "../../src/balance-contract.ts";
import { capacityRunway } from "../../src/capacity-contract.ts";
import { accountsList, poolMode } from "../../src/contracts.ts";
import { present } from "../../src/fields.ts";
import {
  historyStatus,
  usageAccounts,
  usageForecast,
  usageOverview,
  usageSeries,
} from "../../src/history-contract.ts";
import type { UsageRange } from "../../src/history-contract.ts";
import { resetsList, resetsUsed, resetUse } from "../../src/resets-contract.ts";
import type { Account } from "../src/types.ts";
import type { ResetScene } from "./resets.ts";
import { fixtureResets } from "./resets.ts";
import { fixtureAccounts, labs, stamp } from "./usage-rows.ts";
import {
  accountsFixture,
  forecastFixture,
  overviewFixture,
  seriesFixture,
  statusFixture,
} from "./usage.ts";

interface FixtureOptions {
  readonly empty?: boolean;
  readonly fail?: boolean;
  readonly delay?: number;
  readonly resets?: ResetScene;
  /** The accounts to list instead of the ordinary ones. */
  readonly listed?: readonly Account[];
  /** No history source is set up. */
  readonly historyOff?: boolean;
}

export const fixtureApi = ({
  empty = false,
  fail = false,
  delay = 0,
  listed = fixtureAccounts,
  historyOff = false,
}: FixtureOptions = {}) => {
  const scenario = empty || historyOff ? "empty" : "recorded";
  let accounts: readonly Account[] = empty ? [] : listed;
  let applied: readonly string[] | undefined;
  let failNext = fail;

  const respond = async <T>(answer: () => T) => {
    if (delay > 0) {
      // oxlint-disable-next-line promise/avoid-new -- model a delayed fixture response.
      await new Promise<void>((resolve) => {
        setTimeout(resolve, delay);
      });
    }
    return answer();
  };

  return {
    list: async () =>
      await respond(() => ({
        accounts,
        instance: "fixture",
        observedAt: stamp(-120_000),
      })),
    historyStatus: async () =>
      await respond(() => ({
        ...statusFixture(scenario),
        configured: !historyOff,
      })),
    usageOverview: async (range: UsageRange) =>
      await respond(() => {
        if (failNext) {
          failNext = false;
          throw new Error("Couldn't read usage history.");
        }
        return overviewFixture(range, scenario);
      }),
    usageSeries: async (range: UsageRange) =>
      await respond(() => seriesFixture(range, scenario)),
    usageForecast: async (range: UsageRange) =>
      await respond(() => forecastFixture(range, scenario)),
    usageAccounts: async (range: UsageRange & { cursor?: string }) =>
      await respond(() => accountsFixture(range, scenario)),
    explain: async () =>
      await respond(() => ({
        ...present({
          applying:
            applied === undefined
              ? undefined
              : { notes: [], providers: applied, unfinished: false },
        }),
        instance: "fixture",
        vendors: labs.flatMap((kind) => {
          const members = accounts.filter((account) => account.kind === kind);
          if (members.length === 0) {
            return [];
          }
          return [
            {
              kind,
              even: true,
              mode: "watch" as const,
              trigger: [],
              workedOutAt: stamp(-120_000),
              accounts: members.map(({ index, label, available }) => ({
                index,
                label,
                share: 1 / members.length,
                weight: 1,
                why: "",
                usable: available,
                reason: "even" as const,
              })),
            },
          ];
        }),
      })),
    apply: async ({ on, provider }: typeof balanceApply.input.Type) =>
      await respond(() => {
        const rest = (applied ?? []).filter((each) => each !== provider);
        const providers = on ? [...rest, provider].toSorted() : rest;
        applied = providers.length === 0 ? undefined : providers;
        return { notes: [], providers, unfinished: false };
      }),
    setEnabled: async (index: string, enabled: boolean) =>
      await respond(() => {
        accounts = accounts.map((account) =>
          account.index === index ? { ...account, enabled } : account
        );
        return { index, enabled };
      }),
    remove: async (index: string) =>
      await respond(() => {
        accounts = accounts.filter((account) => account.index !== index);
        return { index, removed: true };
      }),
  };
};

export const fixtureConsole = (options?: FixtureOptions) => {
  const fixture = fixtureApi(options);
  const resets = fixtureResets(options?.resets);
  return fakeConsole(async (id, payload) => {
    switch (id) {
      case poolMode.id: {
        return { mode: "personal" };
      }
      case accountsList.id: {
        return await fixture.list();
      }
      case resetsUsed.id: {
        return { instance: "main", on: false, uses: [] };
      }
      case resetsList.id: {
        const { accounts } = await fixture.list();
        return resets.list(
          accounts,
          Schema.decodeUnknownSync(resetsList.input)(payload).index
        );
      }
      case resetUse.id: {
        return resets.use(Schema.decodeUnknownSync(resetUse.input)(payload));
      }
      case capacityRunway.id: {
        return { calculatedAt: stamp(), instance: "fixture", kinds: [] };
      }
      case balanceExplain.id: {
        return await fixture.explain();
      }
      case balanceApply.id: {
        return await fixture.apply(
          Schema.decodeUnknownSync(balanceApply.input)(payload)
        );
      }
      case historyStatus.id: {
        return await fixture.historyStatus();
      }
      case usageOverview.id: {
        return await fixture.usageOverview(
          Schema.decodeUnknownSync(usageOverview.input)(payload)
        );
      }
      case usageSeries.id: {
        return await fixture.usageSeries(
          Schema.decodeUnknownSync(usageSeries.input)(payload)
        );
      }
      case usageForecast.id: {
        return await fixture.usageForecast(
          Schema.decodeUnknownSync(usageForecast.input)(payload)
        );
      }
      case usageAccounts.id: {
        return await fixture.usageAccounts(
          Schema.decodeUnknownSync(usageAccounts.input)(payload)
        );
      }
      case setEnabled.id: {
        const { index, enabled } = Schema.decodeUnknownSync(setEnabled.input)(
          payload
        );
        return await fixture.setEnabled(index, enabled);
      }
      case removeAccount.id: {
        const { index } = Schema.decodeUnknownSync(removeAccount.input)(
          payload
        );
        return await fixture.remove(index);
      }
      default: {
        throw new Error(`No fixture for ${id}`);
      }
    }
  });
};
