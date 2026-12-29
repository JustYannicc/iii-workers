import type { Area } from "../types.ts";

const LIVE = "packages/iii-effect/live/across-call.ts";
const STOPPING = "packages/iii-effect/live/across-call-stopping.ts";
const T = (name: string) => `packages/iii-effect/tests/${name}.test.ts`;

export const area: Area = {
  title: "Functions and calls",
  rows: [
    {
      id: "a-function-as-a-contract-definefunction",
      capability:
        "A function as a contract: `defineFunction`, `implement`, `serve`",
      onIii:
        "One iii function per contract, registered with its input and output schemas as `request_format` and `response_format` (`engine::functions::info` returns them as `request_schema` and `response_schema`, as registered).",
      backedBy: "the engine's function registry, `engine::functions::info`",
      adapter: "none: `iii-effect` itself",
      status: "works",
      evidence: {
        engine: [
          LIVE,
          "packages/iii-effect-adapters/live/tools.ts",
          "packages/iii-effect-adapters/live/stream.ts",
        ],
        test: [T("contract"), T("serve")],
      },
    },
    {
      id: "call-with-a-contract",
      capability: "`call` with a contract",
      onIii:
        "One call through the engine. A declared failure arrives as its own class; iii's codes (`TIMEOUT` from the call's `timeout`, `function_not_found`, `invocation_stopped` when the callee's worker dies mid-call) and `iii-effect`'s own (`invalid_input`, `caller_unanswered`, `interrupted`, `undecodable_failure`, and, once the function ran, `invalid_output` and `answer_unwritten`) arrive as `CallFailed{code}`.",
      backedBy: "the engine's call routing",
      adapter: "none: `iii-effect` itself",
      status: "works",
      evidence: {
        engine: [LIVE, "packages/iii-effect-adapters/live/tools.ts"],
        test: [
          T("across-call-failures"),
          T("serve"),
          T("across-call-interrupt"),
        ],
      },
    },
    {
      id: "observe",
      capability: "`observe(source, target)`",
      onIii:
        "The target runs whenever the source runs, as an engine observer with an optional stable id, listed by `engine::observers::list` and removed when the observing scope closes.",
      backedBy: "engine observers, `engine::observers::list`",
      adapter: "none: `iii-effect` itself",
      status: "works",
      evidence: {
        engine: [LIVE],
        test: [T("serve")],
        source: ["packages/iii-effect/src/sdk-client.ts"],
      },
    },
    {
      id: "schema-as-the-wire-format",
      capability:
        "`Schema` as the wire format (`Schema.toCodecJson`, `Schema.toJsonSchemaDocument`)",
      onIii:
        "Payloads are JSON written by each schema's JSON codec. `Date`, `DateTimeUtc`, `DateTimeZoned` (with its zone), `BigInt`, `Option`, unions, brands, `Uint8Array` (base64), `HashMap`, `HashSet`, `Chunk`, `Exit` and `Cause` come back as sent, a `Class` or `TaggedClass` as an instance, a `Schema.Defect` as an `Error` with the name and message. `Schema.Number` advertises `NaN` and `Infinity` as strings, so `defineFunction` throws at start-up on it; `Schema.Duration`, whose `Infinity` is a tag, passes and round-trips. A description annotated on a `Date`, `DateTime`, `BigInt` or `Redacted` field is dropped from `request_format`; `annotateKey` keeps it.",
      backedBy: "the engine's function registry",
      adapter: "none: `iii-effect` itself",
      status: "works",
      evidence: {
        engine: [LIVE],
        test: [T("across-call-schema"), T("contract")],
        source: [
          "packages/iii-effect/src/contract.ts",
          "packages/iii-effect/src/finite.ts",
          "packages/iii-effect/src/json-format.ts",
          "effect/src/Schema.ts",
        ],
      },
    },
    {
      id: "stopping-a-worker",
      capability: "Stopping a worker (`runMain` closing `serve`)",
      onIii:
        "Running invocations get `shutdownGrace` to finish before the worker leaves, so a SIGTERM mid-call within the grace answers the call. Past the grace the handler is interrupted, its finalizers run before the layers under `serve` close, and the caller gets `CallFailed{interrupted}`. A worker killed outright gives its caller `invocation_stopped`.",
      backedBy: "the engine's worker connection",
      adapter: "none: `iii-effect` itself",
      status: "works",
      evidence: {
        engine: [LIVE, STOPPING],
        test: [T("shutdown"), T("across-call-scope")],
      },
    },
    {
      id: "fibers-a-handler-forks",
      capability:
        "Fibers a handler forks (`Effect.forkChild`, `forkScoped`, `forkDetach`, `FiberSet`)",
      onIii:
        "Each invocation runs in its own scope, so a `forkChild` or `forkScoped` fiber is interrupted when it ends. A `forkDetach` fiber outlives it and the worker's close: its spans stay in the caller's trace, its logs reach no wide event, and the shutdown drain does not wait for it.",
      backedBy: "nothing: in-process",
      adapter: "none",
      status: "works",
      evidence: {
        test: [T("across-call-scope")],
        source: [
          "packages/iii-effect/src/serve.ts",
          "effect/src/Effect.ts",
          "effect/src/FiberSet.ts",
        ],
        unverified:
          "A `FiberSet` in a layer was not run; it is read as a fiber of the layer's scope, which outlives the invocation like `forkDetach`.",
      },
    },
    {
      id: "rpc-make-rpcgroup-rpcclient-an-rpc",
      capability:
        "`Rpc.make`, `RpcGroup`, `RpcClient`, an `Rpc` with `stream: true`",
      onIii:
        "Each `Rpc` would be its own iii function, served through `serve` and called through `call`, with a streaming result as an iii stream. Not built: contracts stay the way to write a function (design question 1).",
      backedBy: "`serve` and `call` from `iii-effect`",
      adapter: "none",
      status: "designed",
      evidence: {
        source: [
          "effect/src/rpc/Rpc.ts",
          "effect/src/rpc/RpcServer.ts",
          "effect/src/rpc/RpcClient.ts",
          "packages/iii-effect/src/serve.ts",
          "packages/iii-effect/src/call.ts",
        ],
        unverified:
          "The prototype that ran this on an engine is not in this repository, and nothing of it was rerun.",
      },
    },
    {
      id: "rpcmiddleware-rpctest-makeclient",
      capability: "`RpcMiddleware`, `RpcTest.makeClient`",
      onIii:
        "In-process, with no engine involved: `RpcTest.makeClient` runs a group and its middleware, headers included. A middleware behind iii would see no headers, because `serve` hands a handler no call metadata.",
      backedBy: "nothing: in-process",
      adapter: "none",
      status: "works",
      evidence: {
        test: [T("across-call-rpc")],
        source: [
          "effect/src/rpc/RpcTest.ts",
          "effect/src/rpc/RpcMiddleware.ts",
          "packages/iii-effect/src/serve.ts",
        ],
      },
    },
    {
      id: "a-contract-as-an-rpc",
      capability: "A contract as an `Rpc` (`toRpc`, `fromRpc`)",
      onIii:
        "One definition feeding the Effect modules that take an `Rpc`. It needs `defineFunction` to keep its id as a literal type; `FunctionSpec.id` is a `string` today. A contract as an `effect/ai` tool is built: see AI.",
      backedBy: "nothing: in-process",
      adapter: "none",
      status: "designed",
      evidence: {
        source: [
          "packages/iii-effect/src/contract.ts",
          "effect/src/rpc/Rpc.ts",
        ],
        unverified:
          "No conversion is in this repository; the prototype's is not, and its size was not measured again.",
      },
    },
    {
      id: "discard-true-on-an-rpcclient-request",
      capability: "`discard: true` on an `RpcClient` request",
      onIii:
        "Fire-and-forget would map to iii's void call, which the SDK sends without waiting for an answer. `call` has no void form, so nothing maps `discard` yet.",
      backedBy: "the engine's call routing",
      adapter: "none",
      status: "designed",
      evidence: {
        source: [
          "effect/src/rpc/RpcClient.ts",
          "packages/iii-effect/src/call.ts",
          "packages/iii-effect/src/sdk-client.ts",
        ],
        note: "The void call is `TriggerAction.Void` in iii-sdk 0.27.1 (`invokeRemote`, read in the installed `dist/index.mjs`).",
        unverified: "A void call was not sent to an engine.",
      },
    },
    {
      id: "a-multiplexed-rpcserver-protocol-a-binary",
      capability:
        "A multiplexed `RpcServer.Protocol`, a binary `RpcSerialization`",
      onIii:
        "One function carrying every message loses per-function schemas, observers, permissions and callers that are not Effect, and a call's payload is JSON (bytes go through iii's streams).",
      backedBy: "one function per worker",
      adapter: "none",
      status: "does-not-fit",
      evidence: {
        source: [
          "effect/src/rpc/RpcServer.ts",
          "effect/src/rpc/RpcSerialization.ts",
          "packages/iii-effect/src/contract.ts",
          "packages/iii-effect/src/sdk-client.ts",
        ],
        note: "Reasoned from how the engine addresses, lists, observes and permits functions by id.",
        unverified: "Not built, and not run on an engine.",
      },
    },
    {
      id: "requestresolver-batching",
      capability: "`RequestResolver` batching (`makeGrouped`, `batchN`)",
      onIii:
        "The engine has no batch call, so batching pays only when the callee offers a many-form such as `database::executeBatch`: then `RequestResolver.make` over one `call` sends one call per batch.",
      backedBy: "the callee's many-form",
      adapter: "`RequestResolver.make` over a `call`",
      status: "designed",
      evidence: {
        test: [T("across-call-rpc")],
        source: ["effect/src/RequestResolver.ts"],
        note: "The test batches ten requests into one call of a stand-in many-form; no worker here offers one.",
      },
    },
    {
      id: "interrupting-a-call-in-flight",
      capability:
        "Interrupting a `call` in flight (`Fiber.interrupt`, `Effect.timeout`, a closing `Scope`)",
      onIii:
        "The caller stops waiting at once and gets its own exit (an interruption, a `TimeoutError`, or `CallFailed{TIMEOUT}` from the call's `timeout`). iii has no cancel message: the callee is never told, runs to its end, runs its finalizers with its own success, and its wide event says success.",
      backedBy: "nothing: iii has no cancel message for a call",
      adapter: "none",
      status: "does-not-fit",
      evidence: {
        engine: [LIVE],
        test: [T("across-call-interrupt")],
        source: ["packages/iii-effect/src/sdk-client.ts"],
      },
    },
    {
      id: "a-callees-cause-across-a-call",
      capability: "A callee's `Exit` and `Cause` through `call`",
      onIii:
        "The caller's Cause holds one `Fail`. A declared failure arrives as its own class, with a stack made where the caller decoded it; anything else is `CallFailed`. A defect keeps only its message (an object that is not an `Error` reads `[object Object]`), not its class or stack, and is a failure on the caller, not a defect. Of a Cause with several failures or a failure and a defect, only the first failure crosses. A contract field typed `Schema.Cause` or `Schema.Exit` carries a whole Cause as data.",
      backedBy: "the SDK's one error per call: a code and a message",
      adapter: "none: `iii-effect` itself (`wire.ts`)",
      status: "works",
      evidence: {
        engine: [LIVE],
        test: [T("across-call-failures"), T("across-call-schema")],
        source: [
          "packages/iii-effect/src/wire.ts",
          "packages/iii-effect/src/sdk-client.ts",
        ],
      },
    },
    {
      id: "context-across-a-call",
      capability:
        "Trace context, `Effect.annotateLogs`, `Effect.annotateSpans`, a `Reference` or a service set by a caller",
      onIii:
        "The trace crosses: the callee's span is a child of the SDK's `execute` span, itself a child of the caller's `call` span. Nothing else does: the callee runs in its worker's context, so the caller's log and span annotations, References and services are not there. What a callee needs travels in the payload, or as the call's `metadata`, which `serve` does not hand to the handler.",
      backedBy: "the traceparent the SDK sends with each call",
      adapter: "none: `iii-effect` itself",
      status: "works",
      evidence: {
        engine: [LIVE],
        test: [T("across-call-context")],
        source: [
          "packages/iii-effect/src/serve.ts",
          "packages/iii-effect/src/test-layer.ts",
        ],
      },
    },
    {
      id: "redacted-across-a-call",
      capability: "`Redacted` and `Schema.Redacted` in a contract",
      onIii:
        "A `Schema.Redacted` field crosses as its plaintext and the callee gets a `Redacted`; with `disallowJsonEncode` the call fails before anything is sent. The wide event, an Effect span annotation, a log and a defect show `<redacted>` or `{}`. **The SDK records every payload and failure message on its `execute` span, which the engine stores, hiding only keys named like a secret (`password`, `secret`, `token`, `api_key`, …)**: a field named `pin` reaches the engine's trace store in plaintext.",
      backedBy:
        "the SDK's payload events (`iii.invocation.input`, `iii.invocation.output`)",
      adapter: "none: `iii-effect` itself",
      status: "works",
      evidence: {
        engine: [LIVE],
        test: [T("across-call-redacted")],
        source: [
          "effect/src/Schema.ts",
          "packages/iii-effect/src/event-safe.ts",
        ],
        note: "The SDK's redaction is `redactAndTruncate` in `@iii-dev/helpers` 0.27.1; `III_DISABLE_TRACE_PAYLOADS=1` turns the payload events off.",
      },
    },
  ],
};
