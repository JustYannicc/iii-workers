import { Effect } from "effect";
import { readStatus } from "gateway/managed";
import type { ManagedTeam } from "gateway/managed";
import { EvlogLogger, implement } from "iii-effect";

import { status } from "./contracts.ts";

// Only the closed status goes on the wide event, as it goes back to the caller.
export const statusLive = (team: Pick<ManagedTeam, "status">) =>
  implement(status, () =>
    Effect.gen(function* statusHandler() {
      const log = yield* EvlogLogger;
      const read = yield* Effect.promise(
        async () => await readStatus(team.status)
      );
      log.set({ pools: { ready: read.ready, reason: read.reason ?? null } });
      return read;
    })
  );
