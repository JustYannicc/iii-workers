// The live proof's worker: a flow that waits until a time, then makes one keyed outside call, for a
// record on its own and for a set of three; the set reports once. Run by live/restart.ts.
import { appendFileSync, readFileSync } from "node:fs";

import { Effect, Layer, Schema } from "effect";
import { call, implement, layer, runMain, serve } from "iii-effect";

import { defineFlow, goto } from "../src/index.ts";
import { flowId, liveFunctions } from "./contracts.ts";

const worker = process.env.FLOW_LIVE_WORKER ?? "flow-live";
const counts = process.env.FLOW_LIVE_COUNTS ?? "flow-live.counts";
const fns = liveFunctions(worker);
const seen = (key: string) => {
  try {
    return readFileSync(counts, "utf-8")
      .split("\n")
      .some((line) => line.includes(`"key":"${key}"`));
  } catch {
    return false;
  }
};

const flow = defineFlow({
  data: Schema.Struct({ dueAt: Schema.Finite, name: Schema.String }),
  description: "Live proof of iii-effect-flow",
  flush: false,
  id: flowId(worker),
  set: {
    done: (set, members, { idempotencyKey }) =>
      call(fns.effect, {
        key: idempotencyKey,
        what: `set ${set}: ${members.length}`,
      }).pipe(Effect.asVoid),
    label: "Report the set",
  },
  stages: {
    act: {
      label: "Make the outside call",
      next: ["done"],
      run: ({ name }, { idempotencyKey }) =>
        call(fns.effect, { key: idempotencyKey, what: name }).pipe(
          Effect.as(goto("done"))
        ),
    },
    done: "end",
    wait: {
      label: "Wait for the time",
      to: "act",
      until: ({ dueAt }) => new Date(dueAt),
    },
  },
  start: "wait",
  sweep: "10 seconds",
  worker,
});

const effectLive = implement(fns.effect, ({ key, what }) =>
  Effect.sync(() => {
    const repeat = seen(key);
    appendFileSync(
      counts,
      `${JSON.stringify({ at: Date.now(), key, pid: process.pid, repeat, what })}\n`
    );
    return { repeat };
  })
);
const startLive = implement(fns.start, ({ run, waitMs }) =>
  Effect.gen(function* startRun() {
    const dueAt = Date.now() + waitMs;
    const one = yield* flow.start(`${run}/one`, { dueAt, name: "one" });
    const many = yield* flow.startMany(
      `${run}/set`,
      ["a", "b", "c"].map((name) => ({
        data: { dueAt, name },
        key: `${run}/set/${name}`,
      }))
    );
    return { started: (one ? 1 : 0) + many };
  }).pipe(Effect.orDie)
);

runMain(
  serve(effectLive, startLive).pipe(
    Layer.provideMerge(flow.layer),
    Layer.provide(
      layer({
        description: "Live proof of iii-effect-flow.",
        name: worker,
        version: "0.0.0-live",
      })
    )
  )
);
