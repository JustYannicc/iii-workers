// cloakbrowser::status: whether the worker can supply CloakBrowser, never the key.
import { Effect, Option } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { currentBuild } from "./builds.ts";
import { CloakHQ } from "./cloakhq.ts";
import { status } from "./contracts.ts";
import { lastPlatform, readLicence } from "./key.ts";
import { hasSeed } from "./seed.ts";
import { settings } from "./settings.ts";
import { inPlaceOf } from "./starts.ts";

/** A record filled one field at a time. */
type Mutable<T> = { -readonly [K in keyof T]: T[K] };

export const statusLive = implement(status, (input) =>
  Effect.gen(function* report() {
    const log = yield* EvlogLogger;
    const platform = yield* lastPlatform;
    const current = yield* settings.get;
    const licence = yield* readLicence(current.license_key);
    const keyReason = "problem" in licence ? licence.problem : undefined;
    const found = yield* Effect.result(
      Effect.all([
        hasSeed,
        currentBuild(platform, {
          check_every_minutes: current.check_every_minutes,
          fresh: input.fresh === true,
          persist: false,
        }),
      ])
    );
    if (found._tag === "Failure") {
      const differs = found.failure._tag === "SeedDiffers";
      const problem = differs ? "seed_differs" : "state_unavailable";
      log.set({ report: { platform, reason: problem } });
      return {
        key: keyReason === undefined,
        platform,
        // Whatever else is wrong: with another seed every site sees a new device.
        reason: differs ? problem : (keyReason ?? problem),
        seed: differs,
      };
    }
    const [seed, outcome] = found.success;
    const reason = keyReason ?? outcome.problem ?? "ok";
    const reported: Mutable<typeof status.output.Type> = {
      key: keyReason === undefined,
      platform,
      reason,
      seed,
    };
    if (outcome.build !== undefined) {
      const { pinned } = yield* CloakHQ;
      const earlier = Option.getOrUndefined(
        yield* Effect.option(
          inPlaceOf(platform, outcome.build, outcome.kept, pinned)
        )
      );
      reported.current = earlier ?? outcome.build;
      if (earlier !== undefined) {
        reported.held_back = outcome.build;
      }
    }
    if (
      outcome.found !== undefined &&
      outcome.found.sha256 !== outcome.build?.sha256
    ) {
      reported.found = outcome.found;
    }
    if (outcome.kept.previous !== undefined) {
      reported.previous = outcome.kept.previous;
    }
    if (outcome.checked_at !== undefined) {
      reported.checked_at = outcome.checked_at;
    }
    log.set({
      report: { platform, reason, version: outcome.build?.version ?? "none" },
    });
    return reported;
  })
);
