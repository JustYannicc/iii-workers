import type { ManagedStartupReporter } from "./config-error.ts";
// Only workers/pools may import the gateway/managed entry point.
import type { TeamConfig } from "./config.ts";
import type { PoolService } from "./managed-service.ts";
import { managedLayer, statusHolder } from "./runtime.ts";
import type { ManagedReason, Opener, StatusHolder } from "./runtime.ts";
import type { OpenSignals } from "./writer-signals.ts";

export {
  writerConditions,
  writerFaults,
  WriterSignals,
} from "./writer-signals.ts";
export type { AccountOut } from "../proxy/accounts-out.ts";
export type { LeftOut } from "../proxy/left-out.ts";
export type { OwnRefusal } from "./own-refusals.ts";
export type { RenewalTrouble } from "../proxy/renewal-trouble.ts";
export type { AnswersWord } from "../proxy/answers.ts";
export type { SilentPage } from "../proxy/usage-pages.ts";
export type { UsageCheck } from "../proxy/usage-shape.ts";
export type { StoreState } from "../proxy/vault-marks.ts";
export type {
  MissedReason,
  OutsideWord,
  TeamAvailability,
  WriterCondition,
  WriterFault,
  WriterRecorder,
} from "./writer-signals.ts";
export type {
  ManagedStartupCode,
  ManagedStartupReporter,
} from "./config-error.ts";
export { serveAvailability } from "./availability-worker.ts";
export { auditService } from "./audit-delivery.ts";
export {
  draftInventory,
  MissingSubscriptionWindowsError,
} from "./draft-inventory.ts";
export { readRenewalHolds, renewalHolds } from "./renewal-holds.ts";
export type { RenewalHolds } from "./renewal-holds.ts";
export { quotaInput, quotaSignals, scheduledQuota } from "./scheduled-quota.ts";
export type { QuotaInput, QuotaSignal } from "./scheduled-quota.ts";
export type { PoolService } from "./managed-service.ts";
export { hasManagedSettings } from "./config.ts";
export { socketDoor } from "./managed-socket.ts";
export type { AcceptPeer } from "./managed-socket.ts";
export { statusHolder } from "./runtime.ts";
export type { ManagedService } from "./managed-service.ts";
export type { ManagedReason, StatusHolder } from "./runtime.ts";

export interface ManagedStatus {
  readonly protocol: 1;
  readonly ready: boolean;
  readonly reason?: ManagedReason;
}

// Reads the team's state as the closed status the Gateway polls. A probe
// that fails or hangs answers not ready. One that is only slow under load says
// so: the supervisor would take it for a broken pool otherwise, and end it.
export const readStatus = async (
  status: StatusHolder
): Promise<ManagedStatus> => {
  const timeout = Promise.withResolvers<ManagedReason>();
  const timer = setTimeout(() => {
    const busy = status.notOnlyBusy && status.notOnlyBusy() === undefined;
    timeout.resolve(busy === true ? "busy" : "starting");
  }, 1500);
  try {
    const reason = await Promise.race([status.probe(), timeout.promise]);
    if (status.draining) {
      return { protocol: 1, ready: false, reason: "draining" };
    }
    return reason === undefined
      ? { protocol: 1, ready: true }
      : { protocol: 1, ready: false, reason };
  } catch {
    return { protocol: 1, ready: false, reason: "starting" };
  } finally {
    clearTimeout(timer);
  }
};

export interface ManagedDoor {
  readonly read: (env: NodeJS.ProcessEnv) => TeamConfig;
  readonly open: Opener;
  readonly reportRefusal?: ManagedStartupReporter;
}

export const managedTeam = (
  door: ManagedDoor,
  service?: PoolService,
  observe?: OpenSignals
) => {
  const status = statusHolder();
  return {
    status,
    layer: managedLayer(
      door.read,
      () => door.open,
      status,
      service,
      observe,
      door.reportRefusal
    ),
  };
};

export type ManagedTeam = ReturnType<typeof managedTeam>;
