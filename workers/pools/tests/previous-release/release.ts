// The code of one release that opens a pool's stored data, by the paths both releases have.
// Types are this checkout's. A path the previous release lacks fails the load by name.
import path from "node:path";

import { vi } from "vitest";

import { root, unpack } from "./unpack.ts";

/** Where the previous release keeps a module this one has moved: this path to that one. */
const moved = new Map<string, string>();

const load = async (tree: string) => {
  const from = async <A>(file: string) => {
    const place = tree === root ? file : (moved.get(file) ?? file);
    try {
      return await vi.importActual<A>(path.join(tree, place));
    } catch (error) {
      throw new Error(
        `${tree === root ? "This release" : "The previous release"} does not load ${place}. If the module only moved, name its old path in tests/previous-release/release.ts; docs/previous-release.md says what else it can be.`,
        { cause: error }
      );
    }
  };
  const [
    iii,
    generation,
    access,
    accessKeys,
    accessDaily,
    accessDirectory,
    rebaseline,
    audit,
    grants,
    router,
    drain,
    recovery,
    commits,
    adminAudit,
    takeover,
    outbox,
    routeState,
    ingest,
    maintenance,
    ledgerContracts,
    ledgerQueries,
    intervals,
    toolReport,
    monitor,
    watchSettings,
    collector,
    captureLayout,
    aliases,
    watchQueries,
    watchContracts,
    watchPolicy,
    dispatch,
    notice,
    watchOutbox,
    inventoryPublisher,
    grantDrain,
    grantMoves,
    setup,
    permissions,
    samplingMode,
    layout,
    inventory,
    expectations,
    vaultDisconnect,
    vault,
  ] = await Promise.all([
    from<typeof import("iii-effect")>("packages/iii-effect/src/index.ts"),
    from<typeof import("iii-effect-adapters/generation")>(
      "packages/iii-effect-adapters/src/generation.ts"
    ),
    from<typeof import("../../../access/src/store.ts")>(
      "workers/access/src/store.ts"
    ),
    from<typeof import("../../../access/src/keys.ts")>(
      "workers/access/src/keys.ts"
    ),
    from<typeof import("../../../access/src/daily.ts")>(
      "workers/access/src/daily.ts"
    ),
    from<typeof import("../../../access/src/directory.ts")>(
      "workers/access/src/directory.ts"
    ),
    from<typeof import("../../../access/src/rebaseline.ts")>(
      "workers/access/src/rebaseline.ts"
    ),
    from<typeof import("../../../gateway/src/proxy/account-audit.ts")>(
      "workers/gateway/src/proxy/account-audit.ts"
    ),
    from<typeof import("../../../gateway/src/team/grant-wiring.ts")>(
      "workers/gateway/src/team/grant-wiring.ts"
    ),
    from<typeof import("../../../gateway/src/routing/router.ts")>(
      "workers/gateway/src/routing/router.ts"
    ),
    from<typeof import("../../../gateway/src/routing/drain.ts")>(
      "workers/gateway/src/routing/drain.ts"
    ),
    from<typeof import("../../../gateway/src/team/managed-recovery.ts")>(
      "workers/gateway/src/team/managed-recovery.ts"
    ),
    from<typeof import("../../../gateway/src/proxy/refresh-recovery.ts")>(
      "workers/gateway/src/proxy/refresh-recovery.ts"
    ),
    from<typeof import("../../../gateway/src/team/managed-admin-audit.ts")>(
      "workers/gateway/src/team/managed-admin-audit.ts"
    ),
    from<typeof import("../../../gateway/src/team/usage-takeover.ts")>(
      "workers/gateway/src/team/usage-takeover.ts"
    ),
    from<typeof import("../../../gateway/src/team/outbox.ts")>(
      "workers/gateway/src/team/outbox.ts"
    ),
    from<typeof import("../../../gateway/src/routing/store.ts")>(
      "workers/gateway/src/routing/store.ts"
    ),
    from<typeof import("../../../ledger/src/ingest.ts")>(
      "workers/ledger/src/ingest.ts"
    ),
    from<typeof import("../../../ledger/src/maintenance.ts")>(
      "workers/ledger/src/maintenance.ts"
    ),
    from<typeof import("../../../ledger/src/contracts.ts")>(
      "workers/ledger/src/contracts.ts"
    ),
    from<typeof import("../../../ledger/src/queries.ts")>(
      "workers/ledger/src/queries.ts"
    ),
    from<typeof import("../../../ledger/src/intervals.ts")>(
      "workers/ledger/src/intervals.ts"
    ),
    from<typeof import("../../../../packages/pools-tools/src/report.ts")>(
      "packages/pools-tools/src/report.ts"
    ),
    from<typeof import("../../../watch/src/monitor.ts")>(
      "workers/watch/src/monitor.ts"
    ),
    from<typeof import("../../../watch/src/settings.ts")>(
      "workers/watch/src/settings.ts"
    ),
    from<typeof import("../../../watch/src/collector.ts")>(
      "workers/watch/src/collector.ts"
    ),
    from<typeof import("../../../watch/src/capture-layout.ts")>(
      "workers/watch/src/capture-layout.ts"
    ),
    from<typeof import("../../../watch/src/aliases.ts")>(
      "workers/watch/src/aliases.ts"
    ),
    from<typeof import("../../../watch/src/queries.ts")>(
      "workers/watch/src/queries.ts"
    ),
    from<typeof import("../../../watch/src/contracts.ts")>(
      "workers/watch/src/contracts.ts"
    ),
    from<typeof import("../../../watch/src/policy.ts")>(
      "workers/watch/src/policy.ts"
    ),
    from<typeof import("../../../watch/src/dispatch.ts")>(
      "workers/watch/src/dispatch.ts"
    ),
    from<typeof import("../../../watch/src/notice.ts")>(
      "workers/watch/src/notice.ts"
    ),
    from<typeof import("../../../watch/src/outbox.ts")>(
      "workers/watch/src/outbox.ts"
    ),
    from<typeof import("../../../watch/src/inventory-publisher.ts")>(
      "workers/watch/src/inventory-publisher.ts"
    ),
    from<typeof import("../../../watch/src/grants/coordinator.ts")>(
      "workers/watch/src/grants/coordinator.ts"
    ),
    from<typeof import("../../../watch/src/grants/transitions.ts")>(
      "workers/watch/src/grants/transitions.ts"
    ),
    from<typeof import("../../src/setup/initialize.ts")>(
      "workers/pools/src/setup/initialize.ts"
    ),
    from<typeof import("../../src/setup/permissions.ts")>(
      "workers/pools/src/setup/permissions.ts"
    ),
    from<typeof import("../../src/sampling-mode.ts")>(
      "workers/pools/src/sampling-mode.ts"
    ),
    from<typeof import("../../src/restore/layout.ts")>(
      "workers/pools/src/restore/layout.ts"
    ),
    from<typeof import("../../src/restore/inventory.ts")>(
      "workers/pools/src/restore/inventory.ts"
    ),
    from<typeof import("../../../gateway/src/team/quota-expectations.ts")>(
      "workers/gateway/src/team/quota-expectations.ts"
    ),
    from<typeof import("../../../gateway/src/proxy/vault-disconnect.ts")>(
      "workers/gateway/src/proxy/vault-disconnect.ts"
    ),
    from<typeof import("../../../gateway/src/proxy/vault.ts")>(
      "workers/gateway/src/proxy/vault.ts"
    ),
  ]);
  return {
    iii,
    generation,
    access,
    accessKeys,
    accessDaily,
    accessDirectory,
    rebaseline,
    audit,
    grants,
    router,
    drain,
    recovery,
    commits,
    adminAudit,
    takeover,
    outbox,
    routeState,
    ingest,
    maintenance,
    ledgerContracts,
    ledgerQueries,
    intervals,
    toolReport,
    monitor,
    watchSettings,
    collector,
    captureLayout,
    aliases,
    watchQueries,
    watchContracts,
    watchPolicy,
    dispatch,
    notice,
    watchOutbox,
    inventoryPublisher,
    grantDrain,
    grantMoves,
    setup,
    permissions,
    samplingMode,
    layout,
    inventory,
    expectations,
    vaultDisconnect,
    vault,
  };
};
export type Release = Awaited<ReturnType<typeof load>>;

const loadBoth = async () => {
  const { tree, remove } = unpack();
  try {
    const [previous, current] = await Promise.all([load(tree), load(root)]);
    return { previous, current };
  } finally {
    remove();
  }
};

export const { previous, current } = await loadBoth();
