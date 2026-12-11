import type { Area } from "../types.ts";

const LIVE_MODEL = "packages/iii-effect-adapters/live/language-model.ts";
const LIVE_TOOLS = "packages/iii-effect-adapters/live/tools.ts";
const MODEL_TEST = "packages/iii-effect-adapters/tests/language-model.test.ts";
const TOOLS_TEST = "packages/iii-effect-adapters/tests/tools.test.ts";
const GATE_TEST = "packages/iii-effect-adapters/tests/tool-gate.test.ts";
const REAL_MODELS =
  "Real models of two provider families (Anthropic, OpenAI) answered through the engine's llm-router.";

export const area: Area = {
  title: "AI",
  rows: [
    {
      id: "languagemodel-generatetext-languagemodel-generateobject",
      capability:
        "`LanguageModel.generateText`, `LanguageModel.generateObject`, structured output, `Prompt`, `Response`",
      onIii:
        "One `router::complete` call per generation; the router picks provider, account and key, and the worker holds none. An object goes as `response_format` where the catalog says the model supports structured output (OpenAI, xAI); elsewhere the schema is in the system prompt and the answer decoded with it (every Claude model on a stock `provider-anthropic`). The prompt maps to the router's messages and the answer to response parts; a call with no id (or an empty one) is named by its turn and its place. `IdGenerator` is not used.",
      backedBy: "`router::complete`, `router::models::get`",
      adapter: "`iii-effect-adapters/language-model` `layer({ model })`",
      status: "adapter",
      evidence: {
        engine: [LIVE_MODEL],
        test: [MODEL_TEST],
        note: REAL_MODELS,
      },
    },
    {
      id: "languagemodel-streamtext",
      capability: "`LanguageModel.streamText`",
      onIii:
        "One `router::chat` call writing frames into an engine pipe the worker opens; text, reasoning and tool-call deltas arrive as the model writes them. A reader that stops early cancels the pipe and calls `router::abort`.",
      backedBy: "`router::chat`, `engine::channels::create`, `router::abort`",
      adapter: "`iii-effect-adapters/language-model`",
      status: "adapter",
      evidence: {
        engine: [LIVE_MODEL],
        test: [MODEL_TEST],
        note: `${REAL_MODELS} A stream cut short by its reader (the pipe cancelled, the turn aborted once) ran only in tests.`,
      },
    },
    {
      id: "tool-choice",
      capability: "`toolChoice`",
      onIii:
        "`auto` works; `none` leaves the tools out; `oneOf` narrows them. `required` and a named tool fail with `InvalidRequestError` on a stock router, which has no `tool_choice`; the choice is sent when the router's request schema has the field.",
      backedBy: "`router::complete`",
      adapter: "`iii-effect-adapters/language-model`",
      status: "adapter",
      evidence: { test: [MODEL_TEST], unverified: "A forced tool call." },
    },
    {
      id: "tool-toolkit-from-contracts",
      capability: "`Tool`, `Toolkit` from contracts",
      onIii:
        "Each contract becomes a tool named by its id with `::` written as `__`, whose handler asks the `ToolGate`, then `call`s. A failure or a refusal goes back to the model as a tool result; a function outside the toolkit is refused before anything runs.",
      backedBy: "any function",
      adapter:
        "`iii-effect-adapters/tools` `toolkitFromContracts(...contracts)`",
      status: "adapter",
      evidence: {
        engine: [LIVE_MODEL, LIVE_TOOLS],
        test: [TOOLS_TEST],
        note: `${REAL_MODELS} live/tools.ts drives a scripted model.`,
      },
    },
    {
      id: "tool-dynamic-for-functions-with-no",
      capability: "`Tool.dynamic` for functions with no contract",
      onIii:
        "Tools built from what `engine::functions::info` says about each function. The callee checks the parameters. The router's providers send tools non-strict, so the engine's schemas pass as they are.",
      backedBy: "`engine::functions::info`",
      adapter: "`iii-effect-adapters/tools` `toolkitFromEngine(ids)`",
      status: "adapter",
      evidence: {
        engine: [LIVE_TOOLS],
        test: [TOOLS_TEST],
        note: "Driven by a scripted model: the tool calls were real, the model was not.",
      },
    },
    {
      id: "tool-gate",
      capability: "A model's tool calls under the engine's rules for agents",
      onIii:
        "Before each call, the pre-call hooks iii's harness runs for its agents (`approval-gate`, guards), run the way the harness runs them; a deny or a hold refuses the call, no hook observing lets it run, and hooks that cannot be read deny it. Advisory: the engine enforces nothing on a worker's calls.",
      backedBy:
        "`engine::observers::list`, the hooks' targets, `approval::evaluate`",
      adapter: "`iii-effect-adapters/tool-gate` `preCallHooks({ sessionId })`",
      status: "adapter",
      evidence: {
        engine: [LIVE_TOOLS, LIVE_MODEL],
        test: [GATE_TEST],
        note: "On the engine a guard hook refused `state::get` to the model. `approval-gate` itself ran only against a stand-in.",
      },
    },
    {
      id: "chat-and-generatetext-with-a-toolkit",
      capability: "`Chat` and `generateText` with a toolkit (the agent loop)",
      onIii:
        "History and the loop live in the worker's memory; each `generateText` is one model call and the tool calls it asked for. A retry or a fallback around it runs those tool calls again.",
      backedBy: "nothing: in-process",
      adapter: "none",
      status: "works",
      evidence: {
        engine: [LIVE_MODEL],
        test: [MODEL_TEST],
        note: REAL_MODELS,
      },
    },
    {
      id: "chat-persistence",
      capability: "`Chat.Persistence` (`Chat.layerPersisted`)",
      onIii:
        "Chat history kept in `state`: `layerPersisted` needs a `BackingPersistence`, which `Persistence.layerBackingKvs` gives over the `KeyValueStore` adapter. A second transcript store beside `session-manager`'s: for history a person should see, use the harness.",
      backedBy: "`state::*`",
      adapter: "none beyond the `KeyValueStore` adapter",
      status: "works",
      evidence: {
        source: [
          "effect/src/ai/Chat.ts",
          "effect/src/persistence/Persistence.ts",
        ],
        unverified: "Not run.",
      },
    },
    {
      id: "an-agent-loop-that-survives-a",
      capability:
        "A durable agent loop (restart, steering, holds for a person, sub-agents, compaction)",
      onIii:
        "Handed to iii's `harness`: `harness::send`, and `harness::on-turn-completed` for the answer.",
      backedBy: "`harness::send`, `session-manager`",
      adapter: "none",
      status: "does-not-fit",
      evidence: {
        unverified:
          "Read in iii's harness source, outside this repository; not run from here.",
      },
    },
    {
      id: "genai-spans",
      capability: "GenAI spans (`Telemetry`)",
      onIii:
        "`LanguageModel.generateText` and its tool calls are Effect spans in the engine's trace; the adapter adds `gen_ai.response.model` and `gen_ai.provider.name`.",
      backedBy: "`engine::traces::tree`",
      adapter: "`iii-effect-adapters/language-model`",
      status: "adapter",
      evidence: {
        test: [MODEL_TEST],
        unverified: "The spans in a real engine's trace tree were not read.",
      },
    },
    {
      id: "execution-plan",
      capability: "Model fallback and retry (`ExecutionPlan`, `Effect.retry`)",
      onIii:
        "`Effect.withExecutionPlan` over `IiiLanguageModel.layer`s; failures are `AiError` reasons with `isRetryable`, and a missing `llm-router` is a configuration error, not retried. The router retries too (`retry_max`): pass `retryMax: 0` where Effect retries.",
      backedBy: "`router::complete`",
      adapter: "`iii-effect-adapters/language-model`",
      status: "adapter",
      evidence: {
        engine: [LIVE_MODEL],
        test: [MODEL_TEST],
        note: "On the engine: a fallback from a model the router does not know.",
      },
    },
    {
      id: "embeddingmodel-transcriptionmodel",
      capability: "`EmbeddingModel`, `TranscriptionModel`",
      onIii:
        "`router::embed`, with concurrent requests as one call, and `router::transcribe`, audio as bytes.",
      backedBy: "`router::embed`, `router::transcribe`",
      adapter:
        "`iii-effect-adapters/media-models` `embeddingLayer`, `transcriptionLayer`",
      status: "adapter",
      evidence: {
        test: [MODEL_TEST],
        unverified:
          "No embedding or speech-to-text model behind the engine's router to run them against.",
      },
    },
    {
      id: "tokenizer",
      capability: "`Tokenizer`",
      onIii:
        "The router only counts tokens (`router::count_tokens`), and a `Tokenizer` must return token ids. To fit a prompt to a window, use `context::assemble`.",
      backedBy: "`router::count_tokens`",
      adapter: "none",
      status: "does-not-fit",
      evidence: {
        source: ["effect/src/ai/Tokenizer.ts"],
      },
    },
    {
      id: "decision-model",
      capability: "`DecisionModel`, `Decision`",
      onIii:
        "`classify`, `rate` and `probability` map onto `judge::evaluate`'s `choice`, `score` and `noul`; `locate` has no counterpart. A `DecisionModel` over `judge::evaluate` keeps model and key in `judge`.",
      backedBy: "`judge::evaluate`",
      adapter: "none",
      status: "designed",
      evidence: {
        source: ["effect/src/ai/DecisionModel.ts", "effect/src/ai/Decision.ts"],
      },
    },
    {
      id: "mcpserver-mcpclient",
      capability: "`McpServer`, `McpClient`, `Skill`, `AgUi`",
      onIii:
        "iii's `mcp-server` already serves every function and `mcp-client` registers an outside server's tools as functions that `toolkitFromEngine` picks up. `AgUi` has no iii counterpart.",
      backedBy: "`mcp-server`, `mcp-client`",
      adapter: "none",
      status: "does-not-fit",
      evidence: {
        source: ["effect/src/ai/McpServer.ts", "effect/src/ai/McpClient.ts"],
      },
    },
    {
      id: "response-id-tracker",
      capability: "`ResponseIdTracker`, `WorkloadIdentity`",
      onIii:
        "Incremental provider calls and workload tokens: the router keeps neither, so they matter only to a provider package.",
      backedBy: "none",
      adapter: "none",
      status: "does-not-fit",
      evidence: {
        source: [
          "effect/src/ai/ResponseIdTracker.ts",
          "effect/src/ai/WorkloadIdentity.ts",
        ],
      },
    },
    {
      id: "provider-packages-at-the-front-door",
      capability:
        "Provider packages (`@effect/ai-openai-compat`, `@effect/ai-anthropic`, `@effect/ai-openai`, …), against the engine's front door only",
      onIii:
        "A worker never holds a vendor's key. A provider package may speak the vendor's format only to the engine's own model front door (the gateway), with that worker's own client key (issued per client, withdrawable), for what the router cannot carry (a forced tool call, a provider-only option); it skips the router's routing, retries and catalog. `front-door.ts` builds the client from the worker's environment (`III_FRONT_DOOR_URL`, `III_FRONT_DOOR_KEY` as `secret://NAME`), never from a setting or a caller, refuses an address that is not https or loopback http, and resolves the key as a `Redacted`. Advisory, as the tool gate is: a worker that builds its own client with a key of its own is not stopped, and iii 0.27.1 does not hold a secret's consumers list between workers.",
      backedBy: "`secrets::resolve`, the engine's front door",
      adapter: "`iii-effect-adapters/front-door` `layer(make)`",
      status: "adapter",
      evidence: {
        engine: ["packages/iii-effect-adapters/live/front-door.ts"],
        test: ["packages/iii-effect-adapters/tests/provider-package.test.ts"],
        note: "Against stand-in front doors, the engine run on a scratch engine with OpenTelemetry on: the request is a span of the trace with its address and no header, and no span holds the key. Not run against the engine's real front door.",
      },
    },
  ],
};
