import { ServiceUnavailable } from "connect/contracts";
import { ServiceRefused, UnexpectedAnswer } from "connect/service";
// Calling a function of the google-drive worker for another Google worker, its failures in words
// that say whether something may have been done.
import { Effect } from "effect";
import { call, CallFailed } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";

/** Codes of a call that was stopped before google-drive ran it. */
const BEFORE_IT_RAN: ReadonlySet<string> = new Set([
  "FORBIDDEN",
  "denied",
  "held",
  "rules_unavailable",
]);

/** What an engine's refusal of a call means, for a read and for a change. */
const meaning = (code: string, readOnly: boolean) => {
  if (code === "function_not_found") {
    return new ServiceUnavailable({
      reason: "the google-drive worker is not running",
      service: "google-drive",
    });
  }
  if (code === "caller_unanswered") {
    return new ServiceUnavailable({
      reason:
        "the engine did not say who called the google-drive worker, and nothing was done; try again",
      service: "google-drive",
    });
  }
  if (code === "invalid_input") {
    return new ServiceRefused({
      reason:
        "the google-drive worker does not take such a call, and nothing was done",
      service: "Google Drive",
      status: 400,
    });
  }
  if (BEFORE_IT_RAN.has(code)) {
    return new ServiceRefused({
      reason: `the call of the google-drive worker was not let through (${code}), and nothing was done`,
      service: "Google Drive",
      status: 403,
    });
  }
  if (code === "TIMEOUT" && readOnly) {
    return new ServiceUnavailable({
      reason: "the google-drive worker did not answer in time",
      service: "google-drive",
    });
  }
  return new UnexpectedAnswer({
    reason: `the google-drive worker's call ended with ${code}; look before sending it again`,
    service: "Google Drive",
  });
};

/**
 * Call a google-drive function. Its worker not running is ServiceUnavailable, and an input it does
 * not take, or a call the engine does not let through, ServiceRefused: nothing was done. However else the engine ends the call (no answer in
 * time, the worker stopping in the middle, an answer nobody can read), a change may have reached
 * Google, so that is UnexpectedAnswer and never a refusal, which would invite a second one. Google's
 * own refusals come through as google-drive answered them.
 */
export const callDrive = <I, O, E>(contract: FunctionSpec<I, O, E>, input: I) =>
  call(contract, input).pipe(
    Effect.catchIf(
      (error): error is CallFailed => error instanceof CallFailed,
      ({ code }) => Effect.fail(meaning(code, contract.readOnly === true))
    )
  );
