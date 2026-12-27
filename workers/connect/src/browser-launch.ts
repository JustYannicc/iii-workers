// A key that licenses the program iii's browser worker launches (auth.checked_by: browser). No request
// of connect's can test it; the program does, at each launch, and ends the launch with an exit status
// of its own when it does not take the key. The browser keeps how the latest launch went.
import { Effect, Option } from "effect";
import { call } from "iii-effect";

import type { AccountRecord } from "./accounts.ts";
import { browserChromium } from "./callees.ts";
import type { Service } from "./contracts.ts";
import { copies } from "./declared-copy-records.ts";
import { holdsTakenOver } from "./declared-permission.ts";
import { launchCheckOf } from "./proof.ts";

/** The browser runs the program with --version for its answer, which takes a moment. */
const BROWSER_ANSWERS_WITHIN_MS = 8000;

/**
 * From when a launch was given the account's key: since its copy was written, which is what the
 * program is handed, or since the key was linked. A key taken over was there all along.
 */
const givenSince = Effect.fnUntraced(function* givenSince(
  service: Service,
  record: AccountRecord
) {
  if (holdsTakenOver(record)) {
    return 0;
  }
  const copy = Option.getOrUndefined(yield* copies.get(service.id));
  return Date.parse(copy?.at ?? record.began_at ?? record.connected_at);
});

/**
 * What the latest launch says of an account's key: when the program ran with it, that it refused it,
 * or nothing, as when the browser has not started with this key yet, does not answer, or failed to
 * start for a reason of its own.
 */
export const latestLaunch = Effect.fn("connect.latestLaunch")(
  function* latestLaunch(service: Service, record: AccountRecord) {
    const check = launchCheckOf(service);
    if (check === undefined) {
      return;
    }
    const answer = yield* call(
      browserChromium,
      {},
      { timeout: BROWSER_ANSWERS_WITHIN_MS }
    ).pipe(
      Effect.tapError(({ _tag }) =>
        Effect.logInfo("the browser did not say how its last launch went", {
          failure: _tag,
        })
      ),
      Effect.option
    );
    const launch = Option.getOrUndefined(answer)?.provider ?? undefined;
    if (
      launch === undefined ||
      launch.worker !== check.provider ||
      launch.timestamp < (yield* givenSince(service, record))
    ) {
      return;
    }
    const at = new Date(launch.timestamp).toISOString();
    if (launch.state === "launched") {
      return { at, took: true };
    }
    const exit = launch.exit_code ?? undefined;
    return launch.code === "launch_failed" &&
      exit !== undefined &&
      check.refused_exits.includes(exit)
      ? { at, took: false }
      : undefined;
  }
);
