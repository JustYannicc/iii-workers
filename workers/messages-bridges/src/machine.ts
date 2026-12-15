// The machine as a service handlers reach, and where each request goes with which token: the
// homeserver with the worker's own access token, a bridge's provisioning API with its shared
// secret. Each secret is resolved through iii's secrets worker for the request that needs it, held
// as a Redacted, and never kept, logged or returned.
import { Context, Effect, Layer } from "effect";
import { resolveSecret } from "iii-effect-adapters/secrets";
import { BackendUnavailable, NotSupported } from "messages/backend";

import { machineFromEnvironment } from "./environment.ts";
import type { Bridge, MachineEnvironment } from "./environment.ts";
import { BACKEND } from "./http.ts";
import type { Where } from "./http.ts";

export class Machine extends Context.Service<Machine, MachineEnvironment>()(
  "messages-bridges/Machine"
) {}

/** The machine from this process's environment; an incomplete one is said once at start. */
export const machineLayer = Layer.effect(
  Machine,
  Effect.gen(function* reading() {
    const read = machineFromEnvironment();
    if ("problems" in read) {
      yield* Effect.logWarning(
        `messages-bridges reaches no network until its environment is complete: ${read.problems.join("; ")}`
      );
    }
    return read.machine;
  })
);

/** A machine whose environment is incomplete refuses every call that would reach a network. */
export const notSetUp = Effect.gen(function* checking() {
  const { unset } = yield* Machine;
  if (unset !== undefined) {
    return yield* new BackendUnavailable({ backend: BACKEND, reason: unset });
  }
});

const unreadable = (ref: string, code: string) =>
  new BackendUnavailable({
    backend: BACKEND,
    reason: `${ref} could not be read from iii's secrets (${code}): is it there, with messages-bridges among its readers?`,
  });

/** The homeserver, with the worker's access token. */
export const homeserver = Effect.gen(function* reaching() {
  yield* notSetUp;
  const machine = yield* Machine;
  const token = yield* resolveSecret(machine.token).pipe(
    Effect.mapError((failure) => unreadable(machine.token, failure.code))
  );
  return {
    base: machine.homeserver,
    token,
    what: "the homeserver",
  } satisfies Where;
});

/** A bridge's provisioning API, with its shared secret. */
export const provisioning = (bridge: Bridge) =>
  resolveSecret(bridge.secret).pipe(
    Effect.mapError((failure) => unreadable(bridge.secret, failure.code)),
    Effect.map((token): Where => ({
      base: bridge.url,
      token,
      what: `the ${bridge.network} bridge`,
    }))
  );

/** The bridge of a network, or NotSupported: no bridge of it runs here. */
export const bridgeOf = (network: string, operation: string) =>
  Effect.gen(function* finding() {
    yield* notSetUp;
    const { bridges } = yield* Machine;
    const found = bridges.find((each) => each.network === network);
    return (
      found ??
      (yield* new NotSupported({
        backend: BACKEND,
        network,
        operation,
        reason: `needs another route: no ${network} bridge is named in MESSAGES_BRIDGES_NETWORKS`,
        route: "another_route",
      }))
    );
  });
