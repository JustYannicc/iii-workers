import type { Area } from "../types.ts";

export const area: Area = {
  title: "Workflows",
  rows: [
    {
      id: "workflowengine",
      capability: "`WorkflowEngine`",
      onIii:
        "Each execution is one `state` scope holding its payload, step results, deferred results and result; a small second scope lists what needs attention. A sweep, on a cron tick or at a clock's deadline, fires due clocks and replays the runs a dead process left.",
      backedBy:
        "`state::get`, `state::compare-and-set`, `state::delete`, `state::list`, with flush `state::claim-namespace` and `<worker>::state::compare-and-set` (`durable: true`), `cron::on-tick` observed by `<worker>::workflow::sweep`",
      adapter:
        "`iii-effect-workflow` `layer({ worker })`; `layer({ journal })` takes another store with five operations",
      status: "adapter",
      evidence: {
        engine: [
          "packages/iii-effect-workflow/live/order.ts",
          "packages/iii-effect-workflow/live/map-steps.ts",
        ],
        test: [
          "packages/iii-effect-workflow/tests/recovery.test.ts",
          "packages/iii-effect-workflow/tests/journal.test.ts",
          "packages/iii-effect-workflow/tests/faults.test.ts",
          "packages/iii-effect-workflow/tests/effect-suite/suite.test.ts",
        ],
        source: ["effect/src/workflow/WorkflowEngine.ts"],
        note: "`live/order.ts` (`kill -9` mid-sleep and mid-activity) ran on the engine the workers run on with Effect 4.2.1; its `--restart-engine` form, `live/flush.ts` and `live/measure.ts` ran only on a scratch engine. Effect's own `WorkflowEngine` test file, unchanged from 4.2.0 to 4.2.1, passes 42 of 49 cases on the test layer (7 skipped by design); it is run with `test:effect-suite`, not `pnpm test`.",
      },
    },
    {
      id: "workflow-make-execute-poll-tolayer",
      capability: "`Workflow.make`, `execute`, `poll`, `toLayer`",
      onIii:
        "A workflow starts from an ordinary function the author writes, and the same payload joins the same execution.",
      backedBy: "as `WorkflowEngine`",
      adapter: "`iii-effect-workflow`",
      status: "adapter",
      evidence: {
        engine: ["packages/iii-effect-workflow/live/order.ts"],
        test: ["packages/iii-effect-workflow/tests/engine.test.ts"],
      },
    },
    {
      id: "activity-make",
      capability: "`Activity.make`",
      onIii:
        "A step whose result is recorded once under its name and attempt. A replay returns that result without running the step.",
      backedBy: "`state::get`, `state::compare-and-set`",
      adapter: "`iii-effect-workflow`",
      status: "adapter",
      evidence: {
        engine: ["packages/iii-effect-workflow/live/order.ts"],
        test: [
          "packages/iii-effect-workflow/tests/engine.test.ts",
          "packages/iii-effect-workflow/tests/recovery.test.ts",
        ],
      },
    },
    {
      id: "activity-retry-activity-currentattempt",
      capability: "`Activity.retry`, `Activity.CurrentAttempt`",
      onIii:
        "Each attempt is its own record (`act/<name>/<attempt>`), so a replay in another process reads every attempt back. With a `schedule`, the failure's time is recorded as an activity and the pause is a `DurableClock.sleep` that a timer or the next process's sweep fires.",
      backedBy: "as `Activity.make` and `DurableClock.sleep`",
      adapter: "`iii-effect-workflow`",
      status: "adapter",
      evidence: {
        engine: ["packages/iii-effect-workflow/live/map-steps.ts"],
        test: [
          "packages/iii-effect-workflow/tests/map-activity.test.ts",
          "packages/iii-effect-workflow/tests/effect-suite/suite.test.ts",
        ],
        source: ["effect/src/workflow/Activity.ts"],
        note: "On the engine the workers run on, a retry spaced 2 seconds completed on its second attempt 2.1 s after the start, its clock fired by its own call of the sweep.",
      },
    },
    {
      id: "activity-idempotencykey",
      capability: "`Activity.idempotencyKey`",
      onIii:
        "The first 32 hex digits of SHA-256 over `<execution id>-<name>` (`<execution id>-<attempt>-<name>` with `includeAttempt`): the same in every replay and every process, for the outside system to drop a repeated side effect.",
      backedBy: "nothing: in-process",
      adapter: "none",
      status: "works",
      evidence: {
        test: ["packages/iii-effect-workflow/tests/map-activity.test.ts"],
        source: [
          "effect/src/workflow/Activity.ts",
          "effect/src/workflow/internal/crypto.ts",
        ],
      },
    },
    {
      id: "durableclock-sleep",
      capability: "`DurableClock.sleep`",
      onIii:
        "A deadline record plus a timer in the worker that calls the sweep at the deadline. After a restart the sweep fires it, late by the downtime plus at most one sweep interval. Every sleep is durable: `DurableClock.InMemoryThreshold` is zero, not Effect's 60 seconds.",
      backedBy:
        "`state::compare-and-set`, `state::list`, `<worker>::workflow::sweep`, `cron::on-tick`",
      adapter: "`iii-effect-workflow`",
      status: "adapter",
      evidence: {
        engine: [
          "packages/iii-effect-workflow/live/order.ts",
          "packages/iii-effect-workflow/live/map-steps.ts",
        ],
        test: [
          "packages/iii-effect-workflow/tests/recovery.test.ts",
          "packages/iii-effect-workflow/tests/clocks.test.ts",
        ],
        note: "After a `kill -9` during a sleep on the engine the workers run on (Effect 4.2.1), the clock fired 2.8 s after its deadline with the worker back 1.5 s after it.",
      },
    },
    {
      id: "durabledeferred-make-await-token-succeed-done",
      capability: "`DurableDeferred.make`, `await`, `token`, `succeed`, `done`",
      onIii:
        "A named wait that a plain function call completes with its token. The first completion wins.",
      backedBy: "`state::compare-and-set`",
      adapter: "`iii-effect-workflow`",
      status: "adapter",
      evidence: {
        engine: ["packages/iii-effect-workflow/live/order.ts"],
        test: ["packages/iii-effect-workflow/tests/engine.test.ts"],
      },
    },
    {
      id: "durabledeferred-raceall-activity-raceall-durabledeferred-into",
      capability:
        "`DurableDeferred.raceAll`, `Activity.raceAll`, `DurableDeferred.into`",
      onIii:
        "The winner is recorded as the deferred `raceAll/<name>` (`raceAll/Activity/<name>` for activities), so an approval can race a durable timeout and a replay in another process reads the winner without running the arms. A losing timeout's clock row stays until its deadline, when the sweep drops it. `into` runs its effect again on every replay; the deferred keeps the first exit.",
      backedBy: "`state::compare-and-set`",
      adapter: "`iii-effect-workflow`",
      status: "adapter",
      evidence: {
        engine: ["packages/iii-effect-workflow/live/map-steps.ts"],
        test: [
          "packages/iii-effect-workflow/tests/map-race.test.ts",
          "packages/iii-effect-workflow/tests/effect-suite/suite.test.ts",
        ],
        source: [
          "effect/src/workflow/DurableDeferred.ts",
          "effect/src/workflow/Activity.ts",
        ],
        unverified: "`Activity.raceAll` and `into` were not run on an engine.",
      },
    },
    {
      id: "a-workflow-s-interrupt-workflow-withcompensation",
      capability:
        "A workflow's `interrupt`, `Workflow.withCompensation`, `Workflow.addFinalizer`",
      onIii:
        "Compensations register again on every replay and run when the run is interrupted or fails for good.",
      backedBy: "as `WorkflowEngine`",
      adapter: "`iii-effect-workflow`",
      status: "adapter",
      evidence: {
        test: [
          "packages/iii-effect-workflow/tests/engine.test.ts",
          "packages/iii-effect-workflow/tests/effect-suite/suite.test.ts",
        ],
        unverified: "Not run on an engine.",
      },
    },
    {
      id: "a-child-workflow",
      capability: "A child workflow (`execute` inside a workflow)",
      onIii:
        "The parent is recorded with the child and woken when the child completes.",
      backedBy: "`state::compare-and-set`, `state::list`",
      adapter: "`iii-effect-workflow`",
      status: "adapter",
      evidence: {
        test: [
          "packages/iii-effect-workflow/tests/engine.test.ts",
          "packages/iii-effect-workflow/tests/effect-suite/suite.test.ts",
        ],
        unverified: "Not run on an engine.",
      },
    },
    {
      id: "workflow-suspendonfailure-a-workflow-s-resume",
      capability: "`Workflow.SuspendOnFailure`, a workflow's `resume`",
      onIii:
        "A failed run parks with `failed: true` on its `exec` record; sweeps, completions and restarts leave it, and only `resume` replays it. A failing activity is not recorded under it, so `resume` runs that activity again; inside `Activity.retry` the attempts are recorded. `resume` also clears a run the sweep marked stuck.",
      backedBy: "as `WorkflowEngine`",
      adapter: "`iii-effect-workflow`",
      status: "adapter",
      evidence: {
        engine: ["packages/iii-effect-workflow/live/map-steps.ts"],
        test: [
          "packages/iii-effect-workflow/tests/map-suspend-on-failure.test.ts",
          "packages/iii-effect-workflow/tests/stuck.test.ts",
          "packages/iii-effect-workflow/tests/effect-suite/suite.test.ts",
        ],
        source: [
          "effect/src/workflow/Workflow.ts",
          "effect/src/workflow/WorkflowEngine.ts",
        ],
        note: "A failure is stored as a defect in the suspension's cause, as Effect's `intoResult` squashes it.",
      },
    },
    {
      id: "durablequeue-make-process-worker",
      capability: "`DurableQueue.make`, `process`, `worker`",
      onIii:
        "A run offers its work to a `PersistedQueue` under the step's idempotency key and parks; a consumer, in this process or the next, completes the run's deferred. A replay offers again and the store keeps one element. The store is Effect's SQL one over the `SqlClient` adapter; there is none on `state` or `queue`.",
      backedBy:
        "`database` through the `SqlClient` adapter, and as `WorkflowEngine`",
      adapter:
        "none of its own: `iii-effect-workflow` with Effect's `PersistedQueue.layerStoreSql` over `iii-effect-adapters/sql-client`",
      status: "works",
      evidence: {
        test: ["packages/iii-effect-workflow/tests/map-durable-queue.test.ts"],
        source: [
          "effect/src/workflow/DurableQueue.ts",
          "effect/src/persistence/PersistedQueue.ts",
        ],
        unverified:
          "Not run on an engine: the engine the workers run on has no `database` worker, and no scratch engine run was made. The test runs against the node:sqlite stand-in of `database`.",
      },
    },
    {
      id: "workflowproxy-torpcgroup-tohttpapigroup-workflowproxyserver",
      capability:
        "`WorkflowProxy.toRpcGroup`, `toHttpApiGroup`, `WorkflowProxyServer`",
      onIii:
        "Execute, discard and resume for each workflow (no interrupt). The `HttpApi` group served with `serveHttpApi` and a prefix is one iii function per operation (`shop::workflows-order`, `-discard`, `-resume`); a payload the workflow's schema refuses is a 400. The execute operation holds the request until the run completes. Nothing serves the `RpcGroup` form.",
      backedBy: "`http`, the engine's function registry",
      adapter:
        "`iii-effect-adapters/http-api` `serveHttpApi` for the HTTP group; nothing for the `RpcGroup` form",
      status: "adapter",
      evidence: {
        test: ["packages/iii-effect-workflow/tests/map-proxy.test.ts"],
        source: [
          "effect/src/workflow/WorkflowProxy.ts",
          "effect/src/workflow/WorkflowProxyServer.ts",
        ],
        unverified:
          "Not run through the engine's `http` worker; the test calls the route functions with the payload it sends. The `RpcGroup` form was not run.",
      },
    },
    {
      id: "changing-a-workflow-s-code-while",
      capability: "Changing a workflow's code while executions wait",
      onIii:
        "Neither Effect nor iii keeps a version. A replay runs whatever is registered under the workflow's name today, matched to the record by step name: a step added in front runs, a renamed step runs again. Effect warns that a changed `Activity.retry` policy can stop a replay early or repeat waits.",
      backedBy: "nothing",
      adapter: "none",
      status: "does-not-fit",
      evidence: {
        test: ["packages/iii-effect-workflow/tests/map-code-change.test.ts"],
        source: [
          "effect/src/workflow/Workflow.ts",
          "effect/src/workflow/Activity.ts",
        ],
      },
    },
    {
      id: "durableratelimiter",
      capability: "`DurableRateLimiter`",
      onIii:
        "Not in Effect 4.2.1: `effect/workflow` has `Activity`, `DurableClock`, `DurableDeferred`, `DurableQueue`, `Workflow`, `WorkflowEngine`, `WorkflowProxy` and `WorkflowProxyServer`. Call the `RateLimiter` service's `consume` inside an activity, or wait with `DurableClock.sleep`.",
      backedBy: "nothing",
      adapter: "none",
      status: "does-not-fit",
      evidence: {
        source: [
          "effect/src/workflow/index.ts",
          "effect/src/persistence/RateLimiter.ts",
        ],
        unverified: "`RateLimiter.consume` inside an activity was not run.",
        note: "No file of the installed `effect` 4.2.1 (source or build) names `DurableRateLimiter`.",
      },
    },
  ],
};
