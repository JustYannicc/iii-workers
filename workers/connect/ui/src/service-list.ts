// One entry per displayed service. A shared worker can offer several different sign-ins.
// Only its installation notice is redundant, never an account or a sign-in action.

import { isSetupOnly } from "../../src/setup-only.ts";
import { withTools } from "./account-tools.ts";
import { withVaultItems } from "./account-vault.ts";
import type { VaultAccount } from "./account-vault.ts";
import { detailsOnPage, withAppsCovered } from "./app-names.ts";
import { isVault, withVault } from "./keeper.ts";
import type { KeeperAnswer } from "./keeper.ts";
import { suitesUnder, workerName } from "./look.ts";
import type { Tab } from "./look.ts";
import { mcpServicesOf, mcpUnder } from "./mcp-accounts.ts";
import type { ManualAccount, McpRow, McpServiceShown } from "./mcp-accounts.ts";
import type { Installation, ToolInUse } from "./page-lists.ts";
import { stepsUnder } from "./steps.ts";
import type { StepRow } from "./steps.ts";
import { suitesOf } from "./suites.ts";
import type { Snapshot, SuiteRow, Unserved } from "./suites.ts";
import type { WebReadiness } from "./web-readiness.ts";

export interface ServiceRow {
  readonly name: string;
  readonly suites: SuiteRow[];
  readonly steps: StepRow[];
  readonly apps: Installation[];
  readonly unserved: Unserved[];
  readonly mcp: McpServiceShown[];
}

const byName = new Intl.Collator(undefined, { sensitivity: "base" });
const keyOf = (name: string) => name.trim().normalize().toLocaleLowerCase();

export const installationName = (app: Installation) =>
  app.name?.trim() ?? workerName(app.worker);

const actionable = (app: Installation) =>
  !isSetupOnly(app.worker) &&
  (app.needs.length > 0 ||
    app.status !== undefined ||
    app.settings !== undefined);

export const serviceRows = (
  suites: readonly SuiteRow[],
  steps: readonly StepRow[],
  apps: readonly Installation[] = [],
  keeper?: KeeperAnswer | null,
  managed: readonly McpServiceShown[] = [],
  unserved: readonly Unserved[] = []
): readonly ServiceRow[] => {
  const names = new Map<string, ServiceRow>();
  const ids = new Map<string, ServiceRow>();
  const rowFor = (name: string): ServiceRow => {
    const key = keyOf(name);
    const current = names.get(key);
    if (current !== undefined) {
      return current;
    }
    const row: ServiceRow = {
      apps: [],
      mcp: [],
      name,
      steps: [],
      suites: [],
      unserved: [],
    };
    names.set(key, row);
    return row;
  };
  for (const suite of suites) {
    const row = rowFor(suite.name);
    row.suites.push(suite);
    for (const way of [suite, ...(suite.otherWays ?? [])]) {
      ids.set(way.id, row);
      for (const service of way.services) {
        ids.set(service.id, row);
      }
    }
  }
  for (const service of managed) {
    const row = ids.get(service.id) ?? rowFor(service.name);
    row.mcp.push(service);
    ids.set(service.id, row);
  }
  for (const step of steps) {
    const row = ids.get(step.id) ?? rowFor(step.name);
    row.steps.push(step);
    ids.set(step.id, row);
  }
  for (const app of withVault(apps, keeper).filter(actionable)) {
    const row = ids.get(app.worker) ?? rowFor(installationName(app));
    if (
      row.suites.length +
        row.steps.length +
        row.mcp.length +
        row.apps.length ===
      0
    ) {
      row.apps.push(app);
    }
  }
  for (const stored of unserved) {
    rowFor(stored.name).unserved.push(stored);
  }
  return [...names.values()].toSorted((a, b) => byName.compare(a.name, b.name));
};

export const catalogue = (
  data: Snapshot,
  steps: readonly StepRow[],
  apps: readonly Installation[],
  keeper: KeeperAnswer | null | undefined,
  readiness?: WebReadiness,
  mcp: readonly McpRow[] = [],
  manual: readonly ManualAccount[] = [],
  tools: readonly ToolInUse[] = [],
  fromVault: readonly VaultAccount[] = [],
  live = false
) => {
  const services = data.services.filter(
    ({ declared, id }) => declared?.setup_only !== true && !isSetupOnly(id)
  );
  const made = suitesOf(services, data.accounts, data.clients, readiness, live);
  const suites = withTools(
    withVaultItems(
      live ? withAppsCovered(made, detailsOnPage(data, steps, mcp)) : made,
      fromVault
    ),
    tools
  );
  const offered = steps.filter((step) => !isSetupOnly(step.id));
  const owners = new Set([
    ...services.map((service) => service.owner ?? service.id),
    ...offered.map((step) => step.worker),
  ]);
  return {
    rows: serviceRows(
      suites,
      offered,
      [...(data.unavailable ?? []), ...apps].filter(
        (app) => !owners.has(app.worker) || isVault(app)
      ),
      keeper,
      mcpServicesOf(services, mcp, manual),
      data.unserved?.filter((stored) => !isSetupOnly(stored.id))
    ),
  };
};

const appUnder = (app: Installation, tab: Tab): boolean => {
  if (app.status === undefined) {
    return tab === "available" && app.needs.some((need) => need !== "account");
  }
  if (
    app.status.state === "needs_attention" ||
    (isVault(app) && app.status.state === "cant_check")
  ) {
    return tab === "attention";
  }
  return app.status.state === "working" && tab === "connected";
};

export const rowsUnder = (
  rows: readonly ServiceRow[],
  tab: Tab,
  keep?: ReadonlySet<string>,
  /** The rows, by name, whose dialog is open. */
  held?: ReadonlySet<string>
): readonly ServiceRow[] => {
  if (tab === "all") {
    return rows;
  }
  return rows.filter(
    (row) =>
      held?.has(row.name) === true ||
      suitesUnder(row.suites, tab, keep).length > 0 ||
      stepsUnder(row.steps, tab).length > 0 ||
      mcpUnder(row.mcp, tab).length > 0 ||
      row.apps.some((app) => appUnder(app, tab))
  );
};
