// One entry per displayed service. A shared worker can offer several different sign-ins.
// Only its installation notice is redundant, never an account or a sign-in action.

import type { KeeperAnswer } from "./keeper.ts";
import { suitesUnder, workerName } from "./look.ts";
import type { Tab } from "./look.ts";
import { mcpServicesOf, mcpUnder } from "./mcp-accounts.ts";
import type { McpRow, McpServiceShown } from "./mcp-accounts.ts";
import type { Installation } from "./page-lists.ts";
import { stepsUnder } from "./steps.ts";
import type { StepRow } from "./steps.ts";
import { suitesOf } from "./suites.ts";
import type { Snapshot, SuiteRow } from "./suites.ts";
import type { WebReadiness } from "./web-readiness.ts";

export interface ServiceRow {
  readonly name: string;
  readonly suites: SuiteRow[];
  readonly steps: StepRow[];
  readonly apps: Installation[];
  readonly mcp: McpServiceShown[];
  keeper?: KeeperAnswer | null;
}

const byName = new Intl.Collator(undefined, { sensitivity: "base" });
const keyOf = (name: string) => name.trim().normalize().toLocaleLowerCase();

export const withRefusals = (
  rows: readonly ServiceRow[],
  refused: NonNullable<Snapshot["refused_registrations"]>
) =>
  refused.length === 0
    ? rows
    : [
        ...rows,
        ...refused.map((refusal) => ({ name: refusal.worker, refusal })),
      ].toSorted((a, b) => byName.compare(a.name, b.name));

export const installationName = (app: Installation) =>
  app.name?.trim() ?? workerName(app.worker);

export const reportsVault = (apps: readonly Installation[]) =>
  apps.some((app) => app.worker === "onepassword" && app.status !== undefined);

// Setup credentials have no account actions. Never hide the service that uses them.
export const setupOnly = (id: string) =>
  id === "home-exit-node" || id === "cloudflare-dns";

const actionable = (app: Installation) =>
  !setupOnly(app.worker) &&
  (app.needs.length > 0 ||
    app.status !== undefined ||
    app.settings !== undefined);

const showKeeper = (
  apps: readonly Installation[],
  keeper: KeeperAnswer | null
) =>
  !reportsVault(apps) &&
  (keeper === null ||
    keeper.keeper === "onepassword" ||
    keeper.state === "not_in_use");

export const serviceRows = (
  suites: readonly SuiteRow[],
  steps: readonly StepRow[],
  apps: readonly Installation[] = [],
  keeper?: KeeperAnswer | null,
  managed: readonly McpServiceShown[] = []
): readonly ServiceRow[] => {
  const names = new Map<string, ServiceRow>();
  const ids = new Map<string, ServiceRow>();
  const rowFor = (name: string): ServiceRow => {
    const key = keyOf(name);
    const current = names.get(key);
    if (current !== undefined) {
      return current;
    }
    const row: ServiceRow = { apps: [], mcp: [], name, steps: [], suites: [] };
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
  if (keeper !== undefined && showKeeper(apps, keeper)) {
    const row = ids.get("onepassword") ?? rowFor("1Password");
    row.keeper = keeper;
    ids.set("onepassword", row);
  }
  for (const app of apps.filter(actionable)) {
    const row = ids.get(app.worker) ?? rowFor(installationName(app));
    if (
      row.keeper === undefined &&
      row.suites.length +
        row.steps.length +
        row.mcp.length +
        row.apps.length ===
        0
    ) {
      row.apps.push(app);
    }
  }
  return [...names.values()].toSorted((a, b) => byName.compare(a.name, b.name));
};

export const catalogue = (
  data: Snapshot,
  steps: readonly StepRow[],
  apps: readonly Installation[],
  keeper: KeeperAnswer | null | undefined,
  readiness?: WebReadiness,
  mcp: readonly McpRow[] = []
) => {
  const services = data.services.filter((service) => !setupOnly(service.id));
  const suites = suitesOf(services, data.accounts, data.clients, readiness);
  const offered = steps.filter((step) => !setupOnly(step.id));
  const owners = new Set([
    ...services.map((service) => service.owner ?? service.id),
    ...offered.map((step) => step.worker),
  ]);
  return {
    rows: serviceRows(
      suites,
      offered,
      [...(data.unavailable ?? []), ...apps].filter(
        (app) => !owners.has(app.worker) || app.worker === "onepassword"
      ),
      keeper,
      mcpServicesOf(services, mcp)
    ),
  };
};

const appUnder = (app: Installation, tab: Tab): boolean => {
  if (app.status === undefined) {
    return tab === "available" && app.needs.some((need) => need !== "account");
  }
  if (app.status.state === "needs_attention") {
    return tab === "attention";
  }
  return app.status.state === "working" && tab === "connected";
};

export const rowsUnder = (
  rows: readonly ServiceRow[],
  tab: Tab,
  keep?: ReadonlySet<string>
): readonly ServiceRow[] => {
  if (tab === "all") {
    return rows;
  }
  return rows.filter(
    (row) =>
      suitesUnder(row.suites, tab, keep).length > 0 ||
      stepsUnder(row.steps, tab).length > 0 ||
      mcpUnder(row.mcp, tab).length > 0 ||
      row.apps.some((app) => appUnder(app, tab)) ||
      (tab === "connected" && row.keeper?.state === "working") ||
      (tab === "attention" &&
        (row.keeper === null || row.keeper?.state === "needs_attention"))
  );
};
