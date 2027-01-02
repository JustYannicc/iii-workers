// cloakbrowser::browser::launch: what the browser launches, for the browser worker alone. Every
// failure is a reply the browser reads (`{ error }`), after which it launches its own Chromium.
import { Clock, Effect, Ref } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { buildIdOf, currentBuild } from "./builds.ts";
import { Browser } from "./callers.ts";
import { CloakHQ } from "./cloakhq.ts";
import { launch } from "./contracts.ts";
import { LastPlatform, readLicence } from "./key.ts";
import { platformTag } from "./manifest.ts";
import { deviceSeed } from "./seed.ts";
import { settings } from "./settings.ts";
import { inPlaceOf, noteHanded } from "./starts.ts";

const refuse = (
  code: "not_configured" | "unsupported_platform" | "unavailable" | "refused",
  message: string
) => ({ error: { code, message } });

/**
 * All a launch may take, inside the browser's own wait for the answer (its `timeout_ms`, ten
 * seconds unless set, which also covers the engine's lookup of this worker).
 */
const LAUNCH_BUDGET_MS = 8000;
/** Left over for what follows the check (a state write) and the answer's way back. */
const MARGIN_MS = 700;

/**
 * The secrets worker's own refusals: the key is not there for this worker (a person fixes it on the
 * Connections page). Any other code (a timeout, no secrets worker, a store that cannot be opened)
 * is a passing failure: unavailable.
 */
const KEY_REFUSALS = new Set(["SECRET_NOT_FOUND", "SECRET_FORBIDDEN"]);

const answer = (input: typeof launch.input.Type) =>
  Effect.gen(function* handle() {
    const deadline = (yield* Clock.currentTimeMillis) + LAUNCH_BUDGET_MS;
    const log = yield* EvlogLogger;
    const browser = yield* Browser;
    const caller = yield* browser.isBrowser;
    if (caller !== "browser") {
      log.set({ launch: { outcome: `caller_${caller}` } });
      return caller === "unknown"
        ? refuse(
            "unavailable",
            "the engine could not say who is calling, so the licence key was not handed out"
          )
        : refuse(
            "refused",
            `only the ${browser.name} worker is answered: the reply carries the licence key`
          );
    }
    const tag = platformTag(input.os, input.arch);
    if (tag === undefined) {
      log.set({ launch: { outcome: "unsupported_platform" } });
      return refuse(
        "unsupported_platform",
        "this worker hands out CloakBrowser builds for Linux on x86_64 and aarch64 only"
      );
    }
    yield* Ref.set(yield* LastPlatform, tag);
    const current = yield* settings.get;
    const licence = yield* readLicence(current.license_key);
    if ("problem" in licence) {
      log.set({
        launch: {
          outcome: licence.problem,
          platform: tag,
          secrets_code: licence.code ?? "none",
        },
      });
      if (licence.problem === "key_malformed") {
        return refuse(
          "not_configured",
          "the licence key is not a CloakBrowser key (cb_ and letters, digits, - and _): paste it again on the Connections page"
        );
      }
      return KEY_REFUSALS.has(licence.code ?? "")
        ? refuse(
            "not_configured",
            "no licence key could be read: paste it on the Connections page (CloakBrowser)"
          )
        : refuse(
            "unavailable",
            `the licence key could not be read right now (secrets: ${licence.code ?? "no answer"})`
          );
    }
    const { value } = licence;
    // The seed first: the check then gets what is left of the budget.
    const found = yield* Effect.result(
      Effect.gen(function* fromState() {
        const seed = yield* deviceSeed;
        const outcome = yield* currentBuild(tag, {
          check_every_minutes: current.check_every_minutes,
          deadline_ms: deadline - MARGIN_MS,
          persist: true,
        });
        if (outcome.build === undefined) {
          return { outcome, seed };
        }
        const { pinned } = yield* CloakHQ;
        const earlier = yield* inPlaceOf(
          tag,
          outcome.build,
          outcome.kept,
          pinned
        );
        yield* noteHanded(tag, earlier ?? outcome.build);
        return { earlier, outcome, seed };
      })
    );
    if (found._tag === "Failure") {
      if (found.failure._tag === "SeedDiffers") {
        log.set({ launch: { outcome: "seed_differs", platform: tag } });
        return refuse(
          "unavailable",
          "the device seed kept in state is not the one CLOAKBROWSER_SEED_FILE holds, so no build was handed out"
        );
      }
      log.set({ launch: { outcome: "state_unavailable", platform: tag } });
      return refuse(
        "unavailable",
        "the worker's record of checked builds and its device seed could not be read from state"
      );
    }
    const { earlier, outcome, seed } = found.success;
    if (outcome.build === undefined) {
      log.set({
        launch: { outcome: outcome.problem ?? "no_build", platform: tag },
      });
      return refuse(
        "unavailable",
        `no CloakBrowser build could be checked (${outcome.problem ?? "none accepted yet"})`
      );
    }
    const { origin } = yield* CloakHQ;
    const { version, sha256 } = earlier ?? outcome.build;
    log.set({
      launch: {
        check_problem: outcome.problem ?? "none",
        held_back: earlier === undefined ? "none" : outcome.build.version,
        outcome: "build",
        platform: tag,
        version,
      },
    });
    return {
      args: {
        add: [
          `--fingerprint=${seed}`,
          `--fingerprint-platform=${current.fingerprint_platform}`,
        ],
        drop: ["enable-automation"],
      },
      build: {
        executable: "chrome" as const,
        format: "tar.gz" as const,
        headers: { Authorization: `Bearer ${value}`, "X-Platform": tag },
        id: buildIdOf({ sha256, version }, tag),
        sha256,
        url: `${origin}/api/download/${version}`,
      },
      env: { CLOAKBROWSER_LICENSE_KEY: value },
    };
  });

/** A state worker or engine that stalls past the budget: the browser launches its own. */
const outOfTime = Effect.gen(function* late() {
  const log = yield* EvlogLogger;
  log.set({ launch: { outcome: "timeout" } });
  return refuse("unavailable", "the worker could not answer in time");
});

export const launchLive = implement(launch, (input) =>
  answer(input).pipe(
    Effect.timeoutOrElse({
      duration: LAUNCH_BUDGET_MS,
      orElse: () => outOfTime,
    })
  )
);
