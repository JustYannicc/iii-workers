import { createToolUsage } from "@iii-workers/pools-tools/server";
import type { PreparedUsage } from "@iii-workers/pools-tools/server";
import {
  AccessVerificationError,
  isAccessDenied,
  isAccessForbidden,
  isAccessRateLimited,
} from "access/client";
import type { boundAccessClient } from "access/client";
import { Effect } from "effect";
import type { SqlClient } from "effect/sql";
import { privateSql } from "iii-effect-adapters/private-sql";

import type { TeamConfig } from "./config.ts";
import type { accessRoute } from "./identity.ts";

// Open once per active generation. A failed collector leaves intake unavailable.
export const openToolUsage = (
  config: Pick<TeamConfig, "tools" | "pool">,
  check: Effect.Effect<void, unknown, SqlClient.SqlClient>,
  enqueue?: Parameters<typeof createToolUsage>[2]
) =>
  config.tools
    ? createToolUsage(check, config.pool, enqueue).pipe(
        Effect.orElseSucceed(() => null)
      )
    : Effect.succeed(null);

const UPSTREAM_TIMEOUT_MS = 5000;

type ToolAcceptor = NonNullable<Parameters<typeof accessRoute>[3]>;
type ToolPayload = Parameters<ToolAcceptor>[1];

// What the intake tells the collector about a claim Access has consumed.
// One claim's hold on the weeks it could affect.
export interface Reservation {
  // Discard only this claim's staged counters.
  readonly invalidate: () => void;
  // Apply a staged batch once, unless it was discarded.
  readonly release: () => void;
}

interface ClaimWatch<R extends Reservation> {
  // Keep the weeks this claim could affect open until it is settled.
  readonly hold: () => R;
}

// A claim can commit even if its reply is lost. Never retry a claim or
// forward the key to the counter service. The collector reserves the claim's
// week before Access is asked, until the claim settles or the deadline
// discards its staged batch. The reservation ends without
// loss on a definite refusal or a successful count. Invalidate uncertain,
// rejected or interrupted claims before release so no partial batch is added.
export const toolIntake =
  <R extends Reservation>(
    access: Pick<ReturnType<typeof boundAccessClient>, "consumeTools">,
    count: (
      reservation: R,
      caller: string,
      payload: ToolPayload,
      signal: AbortSignal,
      directoryRevision?: number,
      directoryHistory?: string
    ) => Promise<boolean>,
    watch: ClaimWatch<R>,
    deadlineMs = UPSTREAM_TIMEOUT_MS
  ): ToolAcceptor =>
  async (key, payload, signal, until) => {
    // Check the request clock at each handoff even when its timer is delayed.
    // The claim still settles on its own deadline once consumption starts.
    const checkUpload = () => {
      signal.throwIfAborted();
      if (until !== undefined && performance.now() >= until) {
        throw new AccessVerificationError("unavailable");
      }
    };
    checkUpload();
    const reservation = watch.hold();
    let ended = false;
    const end = (lost: boolean) => {
      if (ended) {
        return;
      }
      ended = true;
      if (lost) {
        reservation.invalidate();
      }
      reservation.release();
    };
    let principal: Awaited<ReturnType<typeof access.consumeTools>>;
    // Not the caller's signal: a caller leaving must not turn a refusal into
    // an unknown outcome. The deadline ends the reservation by itself, even if
    // Access never answers, and a success after it is never counted.
    const startedAt = performance.now();
    const deadline = AbortSignal.timeout(deadlineMs);
    const expired = Promise.withResolvers<never>();
    const expire = () => {
      expired.reject(new AccessVerificationError("unavailable"));
    };
    deadline.addEventListener("abort", expire, { once: true });
    let requested = false;
    try {
      // A pause while acquiring the hold can use the last of the budget.
      checkUpload();
      requested = true;
      principal = await Promise.race([
        access.consumeTools(key, deadline),
        expired.promise,
      ]);
      // A stalled process can deliver a reply after the deadline before the
      // timer runs: judge it by the clock, never by which settled first.
      if (performance.now() - startedAt >= deadlineMs) {
        throw new AccessVerificationError("unavailable");
      }
    } catch (error) {
      // Only these answers say Access consumed nothing.
      const refused =
        isAccessDenied(error) ||
        isAccessForbidden(error) ||
        isAccessRateLimited(error);
      end(requested && !refused);
      throw error;
    } finally {
      deadline.removeEventListener("abort", expire);
    }
    const { caller, directoryRevision, directoryHistory } = principal;
    // From here the claim is consumed: an abort reports it lost at once, even
    // while the count is still running.
    const abort = () => {
      end(true);
    };
    signal.addEventListener("abort", abort, { once: true });
    try {
      checkUpload();
      const accepted = await count(
        reservation,
        caller,
        payload,
        signal,
        directoryRevision,
        directoryHistory
      );
      // A verified batch the collector would not take is a claim it lost.
      checkUpload();
      end(!accepted);
      return accepted;
    } catch (error) {
      end(true);
      throw error;
    } finally {
      signal.removeEventListener("abort", abort);
      end(false);
    }
  };

// Only preparation can create the hold used for this particular upload.
export const productionToolIntake =
  (
    access: Pick<ReturnType<typeof boundAccessClient>, "consumeTools">,
    tools: Pick<PreparedUsage, "prepare">,
    run: (
      effect: Effect.Effect<boolean, unknown, SqlClient.SqlClient>,
      signal: AbortSignal
    ) => Promise<boolean>
  ): ToolAcceptor =>
  async (key, payload, signal, until) => {
    const hold = await Effect.runPromise(privateSql(tools.prepare()), {
      signal,
    });
    return await toolIntake(
      access,
      async (reservation, caller, body, abort, revision, history) =>
        await run(reservation.accept(caller, body, revision, history), abort),
      { hold }
    )(key, payload, signal, until);
  };
