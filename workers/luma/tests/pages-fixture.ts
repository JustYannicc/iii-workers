// The worker with web-sessions and approval-gate standing in: web-sessions answers each run as
// the test says and records it; the gate keeps a receipt only for a call a person allowed. Calls
// come as the agent harness makes them. No engine, no browser, no Luma.
import { Effect, Layer, Schema } from "effect";
import { call, implement, memoryState, serve, testLayer } from "iii-effect";
import type { FunctionSpec, IIIWorker } from "iii-effect";
import { layer as keyValueStore } from "iii-effect-adapters/key-value-store";
import { GateStandIn } from "person-approval/testing";
import { run } from "web-sessions/contracts";

import { handlers } from "../src/functions.ts";
import { PREVIEW } from "../src/pages.ts";
import { SCOPE } from "../src/record.ts";
import { settings } from "../src/settings.ts";

const defaults = Schema.decodeUnknownSync(settings.schema)({});

export type RunInput = typeof run.input.Type;
export type RunOutput = typeof run.output.Type;
type RunFailure = NonNullable<typeof run.error>["Type"];

/** What web-sessions answers a run with. */
export type Answer = (
  input: RunInput,
  n: number
) => RunOutput | RunFailure | "lost";

export const SESSION = "session-1";
/** Calls as an agent's turn makes them: the harness names its session on each. */
export const fromAgent = { metadata: { __harness_session: SESSION } };

/** The worker on stand-ins. `runs` holds each run web-sessions was asked for, in order. */
export const onPages = (answer: Answer) => {
  const runs: RunInput[] = [];
  const gate = new GateStandIn();
  const state = memoryState();
  const webSessions = implement(run, (input) =>
    Effect.suspend(() => {
      runs.push(input);
      const reply = answer(input, runs.length);
      if (reply === "lost") {
        // The run went ahead but its answer never came back.
        return Effect.die(new Error("timed out"));
      }
      return reply instanceof Error
        ? Effect.fail(reply)
        : Effect.succeed(reply);
    })
  );
  const layer = Layer.mergeAll(
    serve(...handlers),
    serve(webSessions, gate.consume)
  ).pipe(
    Layer.provide([settings.of(defaults), keyValueStore({ scope: SCOPE })]),
    Layer.provideMerge(
      testLayer({ caller: { worker: "harness" }, name: "luma", state })
    )
  );
  return {
    /** A person allows `spec` called with `input`, then the harness runs it. */
    approved: <I, O, E>(spec: FunctionSpec<I, O, E>, input: I) =>
      Effect.suspend(() => {
        gate.allow(spec, input, SESSION);
        return call(spec, input, fromAgent);
      }),
    gate,
    run: async <A, E>(effect: Effect.Effect<A, E, IIIWorker>) =>
      await Effect.runPromise(
        Effect.result(effect).pipe(Effect.provide(layer))
      ),
    runs,
  };
};

/** The digest web-sessions gives a preview: 64 hex digits. */
export const DIGEST = "a".repeat(64);

/** A run that stopped at the preview, as web-sessions answers a write without approval. */
export const stoppedAt = (
  shows: Readonly<Record<string, string>>
): RunOutput => ({
  account: "personal",
  previews: { [PREVIEW]: DIGEST },
  results: { [PREVIEW]: shows },
  stopped: "preview",
});
