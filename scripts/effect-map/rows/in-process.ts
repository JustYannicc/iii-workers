import type { Area } from "../types.ts";

const T = "packages/iii-effect-adapters/tests";

export const area: Area = {
  title: "Inside the worker's process",
  rows: [
    {
      id: "core-effect-layer-scope-ref-subscriptionref",
      capability:
        "Core: `Effect`, `Layer`, `Scope`, `Ref`, `SubscriptionRef`, `Deferred`, `Fiber`, `Match`, `Option`, collections, `DateTime`, `Graph`, `ExecutionPlan`",
      onIii:
        "Pure or in-process, inside one invocation or one worker. A layer provided to `serve` is built once for all invocations and released when the worker stops; one provided inside a handler is built per invocation, except that `Effect.provide` reuses a layer the worker already built (Effect 4 shares the worker's `MemoMap`) unless given `{ local: true }`. `Layer.fresh` builds its own.",
      backedBy: "nothing: in-process",
      adapter: "none",
      status: "works",
      evidence: {
        test: [
          `${T}/in-process-layers.test.ts`,
          `${T}/in-process-core.test.ts`,
        ],
        source: [
          "effect/src/Layer.ts",
          "effect/src/internal/layer.ts",
          "packages/iii-effect/src/serve.ts",
        ],
        note: "50 concurrent calls of a served function saw one build of its layer. `Ref`, `SubscriptionRef` and `Deferred` in the worker's layer were shared across invocations (one invocation waited on a `Deferred` another completed); `Graph.topo`, `ExecutionPlan` (two attempts, then the fallback) and `Match` ran in a handler, the plan's attempts on the wide event only as logged.",
        unverified:
          "`DateTime` and the collections were not tested on their own; they are pure.",
      },
    },
    {
      id: "pool-resource-rcref-scopedref",
      capability: "`Pool`, `Resource`, `RcRef`, `ScopedRef`",
      onIii:
        "Built in a layer, one is shared by every invocation of the worker. Built inside a handler, it is released when the invocation's scope closes. `RcRef` with `idleTimeToLive` releases an idle value and builds it again on next use. `Resource` holds a value, refreshed on demand; it releases nothing.",
      backedBy: "nothing: in-process",
      adapter: "none",
      status: "works",
      evidence: {
        test: [`${T}/in-process-resources.test.ts`],
        source: [
          "effect/src/Pool.ts",
          "effect/src/RcRef.ts",
          "effect/src/ScopedRef.ts",
          "effect/src/Resource.ts",
        ],
        note: "A `Pool` of size 2 in the worker's layer never had more than 2 items out across 20 concurrent invocations; one made in a handler was released before the call answered. A `ScopedRef.set` by one invocation released the old value, and the next invocation saw the new one.",
      },
    },
    {
      id: "managedruntime-make",
      capability: "`ManagedRuntime.make`",
      onIii:
        "A runtime for code that is not Effect. Built over the worker's context (`Layer.succeedContext`), it calls through the worker's connection as the invocation; given the worker's `MemoMap` it shares the worker's layers. One that builds `iii-effect`'s `layer` again is refused by the engine (`WORKER_NAMESPACE_CONFLICT`): the build succeeds, the refusal is only logged, its functions are never registered, and the worker's own connection goes on.",
      backedBy: "nothing: in-process",
      adapter: "none",
      status: "works",
      evidence: {
        engine: ["packages/iii-effect-adapters/live/in-process.ts"],
        test: [`${T}/in-process-layers.test.ts`],
        source: [
          "effect/src/ManagedRuntime.ts",
          "packages/iii-effect/src/connection.ts",
          "packages/iii-effect/src/main.ts",
        ],
        note: "On the engine the workers run on, the second connection's function answered `function_not_found`, `engine::workers::list` kept one connection under the name, and a bare SDK connection under the name got `WORKER_NAMESPACE_CONFLICT`. Outside `runMain` nothing provides `OnWorkerStopped`, so the refused layer does not fail.",
      },
    },
    {
      id: "filesystem-path-glob",
      capability: "`FileSystem`, `Path`, `Glob`",
      onIii:
        "Files on the worker's host, not the engine's. Files elsewhere are reached by calling `shell::fs::*` or `sandbox::fs::*` through contracts. `Path.layer` and `Glob` are in `effect`; a real `FileSystem` is `NodeServices.layer` from `@effect/platform-node`. A temporary directory made scoped in a handler is gone when the invocation ends.",
      backedBy: "nothing: in-process",
      adapter: "none",
      status: "works",
      evidence: {
        test: [`${T}/in-process-platform.test.ts`],
        source: [
          "effect/src/FileSystem.ts",
          "effect/src/Glob.ts",
          "@effect/platform-node/src/NodeServices.ts",
        ],
        note: "Read, write, `glob` and `watch` ran in a handler; `watch` starts only when its stream is pulled.",
      },
    },
    {
      id: "childprocess-childprocessspawner",
      capability: "`ChildProcess`, `ChildProcessSpawner`",
      onIii:
        "Processes on the worker's host, with the spawner in `NodeServices.layer`. A child spawned in a handler is killed with its process group when the invocation ends, and when the worker stops; one spawned in the worker's layer lives until the worker stops. A caller that times out does not stop the invocation or its child. A spawner over `shell::exec` is possible but not built.",
      backedBy: "nothing: in-process",
      adapter: "none",
      status: "works",
      evidence: {
        test: [`${T}/in-process-platform.test.ts`],
        source: [
          "effect/src/process/ChildProcessSpawner.ts",
          "@effect/platform-node-shared/src/NodeChildProcessSpawner.ts",
        ],
        unverified:
          "That a caller's timeout leaves the callee running was seen on `testLayer` only, not on an engine.",
      },
    },
    {
      id: "terminal-stdio-console",
      capability: "`Terminal`, `Stdio`, `Console`",
      onIii:
        "The worker's own output. `Console` works with `effect` alone and writes to `globalThis.console`; `Stdio` and `Terminal` (from `@effect/platform-node`) write to `process.stdout`. None of them reaches the wide event or the engine's logs; `Effect.log*` does.",
      backedBy: "nothing: in-process",
      adapter: "none",
      status: "works",
      evidence: {
        engine: ["packages/iii-effect-adapters/live/in-process.ts"],
        test: [`${T}/in-process-console.test.ts`],
        source: [
          "effect/src/Console.ts",
          "effect/src/Stdio.ts",
          "effect/src/Terminal.ts",
          "@effect/platform-node-shared/src/NodeStdio.ts",
          "@effect/platform-node-shared/src/NodeTerminal.ts",
        ],
        note: "On the engine the workers run on, a handler's `Console.log` line was absent from `engine::logs::list` for its trace, which held the handler's wide event.",
      },
    },
    {
      id: "effect-socket-effect-net-effect-workers",
      capability:
        "`effect/socket` (`Socket`, `SocketServer`), `effect/workers`",
      onIii:
        "Sockets and threads on the worker's host, invisible to the engine, each with its layer from `@effect/platform-node` (`NodeSocket`, `NodeSocketServer`, `NodeWorker`). A server or a thread in the worker's layer stops with the worker; a connection or thread opened in a handler closes when the invocation ends. `effect/workers` has nothing to do with iii workers.",
      backedBy: "nothing: in-process",
      adapter: "none",
      status: "works",
      evidence: {
        test: [
          `${T}/in-process-network.test.ts`,
          `${T}/in-process-threads.test.ts`,
        ],
        source: [
          "effect/src/socket/Socket.ts",
          "effect/src/socket/SocketServer.ts",
          "effect/src/workers/Worker.ts",
          "@effect/platform-node/src/NodeWorker.ts",
          "@effect/platform-node-shared/src/NodeSocketServer.ts",
        ],
        note: "A thread is stopped by a close message and exits 0 by itself; one that ignores it is terminated after `Worker.CloseTimeout` (5 s by default).",
      },
    },
    {
      id: "effect-net-effect-devtools",
      capability: "`effect/net`, `effect/devtools`, `DatagramSocket`",
      onIii:
        "DNS, UDP and the DevTools client on the worker's host, invisible to the engine, each with its layer from `@effect/platform-node`.",
      backedBy: "nothing: in-process",
      adapter: "none",
      status: "works",
      evidence: {
        source: [
          "effect/src/net/Dns.ts",
          "effect/src/devtools/DevToolsClient.ts",
          "@effect/platform-node-shared/src/NodeDns.ts",
        ],
        unverified:
          "Not run in a worker: nothing here resolves names, sends datagrams or connects to DevTools.",
      },
    },
    {
      id: "effect-cli-effect-crypto-effect-jose",
      capability:
        "`effect/cli`, `effect/crypto`, `effect/jose`, `effect/encoding`, `effect/protobuf`",
      onIii:
        "Pure or local. A `Command` runs from an argv the input carries, never `process.argv`, with help and errors caught by a `CliOutput` presenter. Keys come from `resolveSecret`, a webhook HMAC reads the raw `request_body` bytes (`Mac.layerWebCrypto` needs no platform package), and protobuf travels as base64 strings.",
      backedBy: "nothing: in-process",
      adapter: "none",
      status: "works",
      evidence: {
        test: [`${T}/in-process-codecs.test.ts`],
        source: [
          "effect/src/cli/Command.ts",
          "effect/src/cli/CliOutput.ts",
          "effect/src/crypto/Mac.ts",
          "effect/src/jose/Jwt.ts",
          "effect/src/protobuf/ProtobufMessage.ts",
          "packages/iii-effect-adapters/src/http-api.ts",
        ],
        note: "An HMAC over the raw bytes verified and the same check over the re-serialised JSON body failed. A JWT signed with a key named by a `SecretRef` setting verified in a second function, and the key appeared on no wide event.",
      },
    },
    {
      id: "testclock-with-testlayer",
      capability: "`TestClock` with `testLayer()`",
      onIii:
        "A served handler that sleeps an hour finishes when `TestClock.adjust` reaches the hour, and a `Schedule` retry inside a handler advances with it, with no engine. On `testLayer` a call's `timeout` also follows `TestClock`; on an engine it is the SDK's own real-time timer. Closing a worker whose handler still sleeps waits on `TestClock` too.",
      backedBy: "`testLayer()` from `iii-effect`",
      adapter: "none",
      status: "works",
      evidence: {
        test: [`${T}/in-process-clock.test.ts`],
        source: [
          "effect/src/testing/TestClock.ts",
          "packages/iii-effect/src/test-layer.ts",
          "packages/iii-effect/src/sdk-client.ts",
          "packages/iii-effect/src/running.ts",
        ],
        note: "`serve`'s shutdown drain polls on Effect's clock: a test that leaves a handler asleep must move the clock past it, or the worker never closes.",
      },
    },
    {
      id: "runtime-makerunmain-noderuntime-runmain",
      capability: "`Runtime.makeRunMain`, `NodeRuntime.runMain`",
      onIii:
        "`runMain` from `iii-effect` is `makeRunMain` with its own signal handling and teardown, and needs no platform package. Use it.",
      backedBy: "nothing: in-process",
      adapter: "none",
      status: "works",
      evidence: {
        test: ["packages/iii-effect/tests/main.test.ts"],
        source: ["packages/iii-effect/src/main.ts", "effect/src/Runtime.ts"],
      },
    },
    {
      id: "layermap",
      capability: "`LayerMap`",
      onIii:
        "One resource per account, built on first use and dropped when idle, which fits functions that take the account as an argument.",
      backedBy: "nothing: in-process",
      adapter: "none",
      status: "works",
      evidence: {
        test: [`${T}/in-process-resources.test.ts`],
        source: ["effect/src/LayerMap.ts"],
        note: "Two accounts built once each across three invocations, both released after a minute idle on `TestClock`, and the next use built again.",
      },
    },
    {
      id: "random",
      capability: "`Random`",
      onIii:
        "In-process and not replayable, which matters only inside a durable workflow. `Random.withSeed` inside a handler repeats on every invocation; a seed around the worker runs one sequence on across invocations.",
      backedBy: "nothing: in-process",
      adapter: "none",
      status: "works",
      evidence: {
        test: [`${T}/in-process-core.test.ts`],
        source: ["effect/src/Random.ts"],
      },
    },
    {
      id: "a-worker-s-page-in-iii-s-console",
      capability:
        "A worker's page in iii's console: `Atom`, `AtomRegistry` and `AsyncResult` with `@effect/atom-react`",
      onIii:
        "The page runs in the console tab, in iii's own frame, drawn with Dashboard Blocks from console-blocks. Its reads and actions are atoms that call the worker's functions through the worker's own contracts, typed failures included, through the tab's engine client.",
      backedBy: "the console's page host and its engine client (`host.iii`)",
      adapter:
        "`iii-effect-ui` (`query`, `action`, `ConsolePage`, `consoleWorker`)",
      status: "adapter",
      evidence: {
        test: [
          "packages/iii-effect-ui/tests/page.test.ts",
          "workers/greeter/tests/page.test.ts",
        ],
        source: ["packages/iii-effect-ui/src/page.ts"],
        unverified:
          "Not drawn in a console here: the tests run the page's atoms against a console stand-in (`iii-effect-ui/testing`).",
      },
    },
    {
      id: "effect-ui-atom-atomregistry-atomrpc-atomhttpapi",
      capability: "`effect/ui` in the browser, `AtomRpc`, `AtomHttpApi`",
      onIii:
        "Browser and native UI: mounting, hydration and event handlers run where the page does. A worker has no render loop.",
      backedBy: "nothing",
      adapter: "none",
      status: "does-not-fit",
      evidence: {
        source: [
          "effect/src/ui/Renderer.ts",
          "effect/src/ui/UiAtom.ts",
          "effect/src/reactivity/AtomRpc.ts",
          "effect/src/reactivity/AtomHttpApi.ts",
        ],
        unverified:
          "`AtomRpc` and `AtomHttpApi` were not run; they are clients for a UI.",
      },
    },
    {
      id: "atomregistry-and-html-server-rendering",
      capability:
        "`Atom`, `AtomRegistry` without a UI; `effect/ui/html` `HtmlServer.renderToHtml`",
      onIii:
        "An `AtomRegistry` in the worker's layer is state its invocations share, with derived atoms and `subscribe`; it needs no DOM. `renderToHtml` renders a component to HTML inside a handler, for a function to return.",
      backedBy: "nothing: in-process",
      adapter: "none",
      status: "works",
      evidence: {
        test: [`${T}/in-process-chat-ui.test.ts`],
        source: [
          "effect/src/reactivity/AtomRegistry.ts",
          "effect/src/reactivity/Atom.ts",
          "effect/src/ui/html/HtmlServer.ts",
        ],
      },
    },
    {
      id: "effect-chat-with-a-platform-adapter",
      capability:
        "`effect/chat` with a platform adapter (`@effect/chat-slack` and others)",
      onIii:
        "Posting is outbound HTTP from the worker. A platform's webhook (`SlackChat.layerWebhook`) is one `POST` route on an `HttpRouter` that checks a `Mac` signature over the raw body, so `serveHttpRouter` can put it behind the engine. Discord's gateway is a websocket of the worker's own.",
      backedBy: "`http::on-request` for webhooks",
      adapter: "none beyond the `HttpRouter` adapter",
      status: "works",
      evidence: {
        test: [`${T}/in-process-chat-ui.test.ts`],
        source: [
          "effect/src/chat/ChatHandler.ts",
          "@effect/chat-slack/src/SlackChat.ts",
          "packages/iii-effect-adapters/src/http-api.ts",
        ],
        note: "Against a stand-in: a route built as `SlackChat.layerWebhook` builds it, served with `serveHttpRouter` on `testLayer`, answered a signed event 200 and reached `ChatHandler`, and a forged one 401.",
        unverified:
          "`@effect/chat-slack` is not installed here, so its own `layerWebhook` and posting to Slack were not run; no other platform adapter was read.",
      },
    },
    {
      id: "effect-chat-core-in-a-handler",
      capability: "`effect/chat` `Chat`, `ChatTest`",
      onIii:
        "The platform-neutral chat service runs inside a handler; `ChatTest.layer` is an in-memory platform for tests.",
      backedBy: "nothing: in-process",
      adapter: "none",
      status: "works",
      evidence: {
        test: [`${T}/in-process-chat-ui.test.ts`],
        source: [
          "effect/src/chat/Chat.ts",
          "effect/src/chat/ChatAdapter.ts",
          "effect/src/chat/ChatTest.ts",
        ],
      },
    },
  ],
};
