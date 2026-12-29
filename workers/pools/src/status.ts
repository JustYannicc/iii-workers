import { Effect } from "effect";
import { readStatus } from "gateway/managed";
import type { ManagedStatus, ManagedTeam } from "gateway/managed";
import { EvlogLogger, implement } from "iii-effect";

import { status } from "./contracts.ts";

// Keep writer observations on the private event and out of the readiness reply.
export const statusLive = (team: Pick<ManagedTeam, "status"> | undefined) =>
  implement(status, () =>
    Effect.gen(function* statusHandler() {
      const log = yield* EvlogLogger;
      const read: ManagedStatus =
        team === undefined
          ? { protocol: 1, ready: false, reason: "stopped" }
          : yield* Effect.promise(async () => await readStatus(team.status));
      const restartTracking = team?.status.restartTracking;
      const fieldRefusals = team?.status.fieldRefusals?.snapshot();
      const ownRefusals = team?.status.ownRefusals?.total() ?? 0;
      const notOnlyBusy =
        read.reason === "starting" ? team?.status.notOnlyBusy?.() : undefined;
      log.set({
        pools: {
          ready: read.ready,
          reason: read.reason ?? null,
          // Why a look that took too long wasn't put down to the load.
          ...(notOnlyBusy !== undefined && { notOnlyBusy }),
          ...(restartTracking !== undefined && { restartTracking }),
          ...(fieldRefusals && { fieldRefusals }),
          ...(ownRefusals > 0 && { ownRefusals }),
          ...(team?.status.claudeFallbackObserved && {
            claudeFallbackObserved: true,
          }),
        },
      });
      return read;
    })
  );
