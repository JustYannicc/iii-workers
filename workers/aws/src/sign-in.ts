// Connect owns the device flow. Only its public challenge and status reach the AWS page.
import { deviceStart, deviceState } from "connect/contracts";
import * as Effect from "effect/Effect";
import { call, implement } from "iii-effect";
import type { CallFailed } from "iii-effect/contract";

import { signInState, startSignIn } from "./contracts.ts";
import { withholdText } from "./credentials.ts";
import { note } from "./send.ts";
import { ConnectNotReady, ServiceUnavailable } from "./shapes.ts";

const unavailable = (reason: string) =>
  new ServiceUnavailable({ reason: withholdText(reason), service: "aws" });

const signInFailure = (
  failure: NonNullable<typeof deviceStart.error>["Type"] | CallFailed
) => {
  if (failure._tag === "UnknownService") {
    return new ConnectNotReady({ reason: "connect does not know AWS" });
  }
  if (failure._tag === "CallFailed") {
    return failure.code === "function_not_found"
      ? new ConnectNotReady({
          reason: "connect has no device sign-in functions",
        })
      : unavailable("Connect did not answer the sign-in request. Try again.");
  }
  if (failure._tag === "NotOwner") {
    return unavailable(
      "Connect did not recognize this worker as the owner of AWS."
    );
  }
  if (failure._tag === "NameTaken") {
    return unavailable(
      "That sign-in name is already in use. Pick another name."
    );
  }
  return unavailable(failure.reason);
};

export const startSignInLive = implement(
  startSignIn,
  ({ start_url, ...fields }) =>
    call(deviceStart, { ...fields, service: "aws", site: start_url }).pipe(
      Effect.mapError(signInFailure),
      Effect.tap(() => note({ sign_in: "waiting" }))
    )
);

export const signInStateLive = implement(signInState, ({ attempt }) =>
  call(deviceState, { attempt, service: "aws" }).pipe(
    Effect.mapError(signInFailure),
    Effect.tap(({ state }) => note({ sign_in: state }))
  )
);
