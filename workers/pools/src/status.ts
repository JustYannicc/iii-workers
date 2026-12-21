import { Effect } from "effect";
import { readStatus } from "gateway/managed";
import type { ManagedStatus, ManagedTeam } from "gateway/managed";
import { EvlogLogger, implement } from "iii-effect";

import { status } from "./contracts.ts";

// The reader protocol is closed. The tracking mode belongs only on the event.
export const statusLive = (team: Pick<ManagedTeam, "status"> | undefined) =>
  implement(status, () =>
    Effect.gen(function* statusHandler() {
      const log = yield* EvlogLogger;
      const read: ManagedStatus =
        team === undefined
          ? { protocol: 1, ready: false, reason: "stopped" }
          : yield* Effect.promise(async () => await readStatus(team.status));
      const restartTracking = team?.status.restartTracking;
      log.set({
        pools: {
          ready: read.ready,
          reason: read.reason ?? null,
          ...(restartTracking !== undefined && { restartTracking }),
        },
      });
      return read;
    })
  );
