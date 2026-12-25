// Telling connect about the services when the worker starts: one per network whose bridge
// MESSAGES_BRIDGES_NETWORKS names and a module describes, so each is a row of its own on connect's
// page ("WhatsApp"), signed in by steps this worker drives (`auth.type: "worker_steps"`), its
// sessions kept on this machine. Each id is `messages-bridges-<network>`: an id connect has not
// seen goes to the first worker that registers it, and this worker's name and a dash is the form
// connect gives a worker named for it; each is a suite of its own.
// A connect from before `worker_steps` answers the description as invalid input. The worker goes
// on serving everything else, says so once per change of what connect answers, and asks again now
// and then, so a connect that takes it later registers it without a restart.
import { ServiceRejected } from "connect/contracts";
import { Duration, Effect, Layer, Schema } from "effect";
import { call, defineFunction, sayOnChange } from "iii-effect";

import { Machine } from "./machine.ts";
import { networkOf, serviceIdOf } from "./networks/index.ts";

/**
 * Connect's `connect::services::register`, with the description this worker gives: its id, its
 * name and `auth: { type: "worker_steps", kept: "on_machine", accounts: "several" }` (a network
 * keeps as many logins on this machine as connect names accounts, each its own), and nothing else,
 * as connect asks of a service whose worker signs it in.
 */
export const register = defineFunction({
  description:
    "Registers a service's description with connect, which keeps it; called by the service's worker as it starts.",
  error: ServiceRejected,
  id: "connect::services::register",
  input: Schema.Struct({
    auth: Schema.Struct({
      accounts: Schema.Literal("several"),
      kept: Schema.Literal("on_machine"),
      type: Schema.Literal("worker_steps"),
    }),
    id: Schema.String,
    name: Schema.String,
  }),
  onBehalf: "nobody_else",
  output: Schema.Struct({ service: Schema.String, sign_in_url: Schema.String }),
});

/** What one try ended with. */
export type Registered =
  | { readonly outcome: "registered" }
  | { readonly outcome: "not_answering"; readonly reason: string }
  | { readonly outcome: "refused"; readonly reason: string };

const SAID = "messages-bridges registration with connect";
/**
 * Codes with which a call says connect took the call and refused what it holds. A call that failed
 * inside connect (`invocation_failed`) is none: the same description can be taken on the next try.
 */
const REFUSALS = new Set(["invalid_input", "undecodable_failure"]);

/** The services this worker registers: one per described network with a bridge here. */
export const servicesOf = (bridges: readonly { readonly network: string }[]) =>
  bridges.flatMap(({ network }) => {
    const known = networkOf(network);
    return known.described
      ? [{ id: serviceIdOf(network), name: known.label }]
      : [];
  });

/** One try at registering one service. */
export const registerOnce = (service: {
  readonly id: string;
  readonly name: string;
}) =>
  call(register, {
    auth: { accounts: "several", kept: "on_machine", type: "worker_steps" },
    id: service.id,
    name: service.name,
  }).pipe(
    Effect.as<Registered>({ outcome: "registered" }),
    // Swallowed on purpose: a refusal becomes the outcome, said once per change by `registering`.
    Effect.catchTag("ServiceRejected", ({ message }) =>
      Effect.succeed<Registered>({ outcome: "refused", reason: message })
    ),
    // Swallowed on purpose: connect away or refusing becomes the outcome, said once per change.
    Effect.catchTag("CallFailed", (failed) =>
      Effect.succeed<Registered>(
        REFUSALS.has(failed.code)
          ? {
              outcome: "refused",
              reason: `connect does not take this registration yet (${failed.code}): it has no worker_steps sign-in`,
            }
          : {
              outcome: "not_answering",
              reason: `connect is not answering yet (${failed.code})`,
            }
      )
    )
  );

/**
 * Tries until connect takes the registration: again after `notAnswering` while connect is not
 * there, after `refused` while it refuses. What it answers is said once per change, never on every
 * try; the rest of the worker serves meanwhile.
 */
export const registering = (waits: {
  readonly notAnswering: Duration.Input;
  readonly refused: Duration.Input;
}) =>
  Effect.gen(function* tryingUntilTaken() {
    const { bridges } = yield* Machine;
    yield* Effect.forEach(
      servicesOf(bridges),
      (service) =>
        Effect.gen(function* tryingOne() {
          const said = `${SAID} of ${service.id}`;
          for (;;) {
            const tried = yield* registerOnce(service);
            if (tried.outcome === "registered") {
              yield* sayOnChange(said, undefined);
              return;
            }
            yield* sayOnChange(said, tried.reason);
            yield* Effect.sleep(
              Duration.fromInputUnsafe(
                tried.outcome === "refused" ? waits.refused : waits.notAnswering
              )
            );
          }
        }),
      { concurrency: "unbounded", discard: true }
    );
  });

/** The registration, tried in the background as the worker starts. */
export const registered = Layer.effectDiscard(
  Effect.forkScoped(
    registering({ notAnswering: "5 seconds", refused: "10 minutes" })
  )
);
