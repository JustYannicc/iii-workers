import type { Area } from "../types.ts";

export const area: Area = {
  title: "AI",
  rows: [
    {
      id: "tool-toolkit-from-contracts",
      capability: "`Tool`, `Toolkit` from contracts",
      onIii:
        "Each contract becomes a tool named by its id with `::` written as `__`, whose handler is a `call`. A failure goes back to the model as a tool result.",
      backedBy: "any function",
      adapter:
        "`iii-effect-adapters/tools` `toolkitFromContracts(...contracts)`",
      status: "adapter",
      evidence: {
        engine: ["packages/iii-effect-adapters/live/tools.ts"],
        test: ["packages/iii-effect-adapters/tests/tools.test.ts"],
        note: "Driven by a scripted model: the tool calls were real, the model was not.",
      },
    },
    {
      id: "tool-dynamic-for-functions-with-no",
      capability: "`Tool.dynamic` for functions with no contract",
      onIii:
        "Tools built from what `engine::functions::info` says about each function. The callee checks the parameters.",
      backedBy: "`engine::functions::info`",
      adapter: "`iii-effect-adapters/tools` `toolkitFromEngine(ids)`",
      status: "adapter",
      evidence: {
        engine: ["packages/iii-effect-adapters/live/tools.ts"],
        test: ["packages/iii-effect-adapters/tests/tools.test.ts"],
        note: "Driven by a scripted model: the tool calls were real, the model was not.",
      },
    },
    {
      id: "languagemodel-generatetext-languagemodel-generateobject",
      capability:
        "`LanguageModel.generateText`, `LanguageModel.generateObject`",
      onIii:
        "One `router::complete` call per generation, with `response_format` for objects. The router picks the provider and holds the credential.",
      backedBy: "`router::complete`",
      adapter: "`IiiLanguageModel.layer({ model })`",
      status: "designed",
      evidence: {
        unverified:
          "Not checked from this repository: it ran on an engine against a stand-in for the router, by a script that is not in this repository, and no real model has answered.",
      },
    },
    {
      id: "languagemodel-streamtext",
      capability: "`LanguageModel.streamText`",
      onIii:
        "Today one completion replayed as stream parts. Real streaming needs `router::chat` writing into a stream that `iii-effect` cannot open yet.",
      backedBy: "`router::chat`",
      adapter: "`IiiLanguageModel`",
      status: "designed",
      evidence: {
        unverified:
          "Not checked from this repository: it ran on an engine against a stand-in for the router, by a script that is not in this repository, and no real model has answered.",
      },
    },
    {
      id: "chat-and-generatetext-with-a-toolkit",
      capability: "`Chat` and `generateText` with a toolkit (the agent loop)",
      onIii: "History and the loop live in the worker's memory.",
      backedBy: "nothing: in-process",
      adapter: "none",
      status: "works",
      evidence: {
        engine: ["packages/iii-effect-adapters/live/tools.ts"],
        note: "Driven by a scripted model: the tool calls were real, the model was not.",
      },
    },
    {
      id: "an-agent-loop-that-survives-a",
      capability: "An agent loop that survives a restart",
      onIii:
        "The loop is handed to iii's harness, which is queue-backed and resumes.",
      backedBy: "`harness::send`, `harness::status`",
      adapter: "a contract for `harness::send`",
      status: "designed",
      evidence: {
        unverified:
          "Not checked from this repository: it was read in source, and which files is not recorded here.",
      },
    },
    {
      id: "chat-persistence",
      capability: "`Chat.Persistence` (`Chat.layerPersisted`)",
      onIii:
        "Chat history kept in `state`: `layerPersisted` needs a `BackingPersistence`, which `Persistence.layerBackingKvs` gives over the `KeyValueStore` adapter. Not run. iii's session manager would be another store.",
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
      id: "embeddingmodel-transcriptionmodel",
      capability: "`EmbeddingModel`, `TranscriptionModel`",
      onIii:
        "`EmbeddingModel.make` over `router::embed` and `TranscriptionModel.make` over `router::transcribe`.",
      backedBy: "`router::embed`, `router::transcribe`",
      adapter: "none",
      status: "designed",
      evidence: {
        unverified:
          "Not checked from this repository: it was read in source, and which files is not recorded here.",
      },
    },
    {
      id: "tokenizer",
      capability: "`Tokenizer`",
      onIii:
        "The router only counts tokens, and a `Tokenizer` must return token ids.",
      backedBy: "`router::count_tokens`",
      adapter: "none",
      status: "does-not-fit",
      evidence: {
        unverified:
          "Not checked from this repository: it was read in source, and which files is not recorded here.",
      },
    },
    {
      id: "genai-spans",
      capability: "GenAI spans (`Telemetry`)",
      onIii:
        "`LanguageModel.generateText` and its tool calls are spans in the engine's trace.",
      backedBy: "`engine::traces::tree`",
      adapter: "none",
      status: "works",
      evidence: {
        unverified:
          "Not checked from this repository: it ran on an engine against a stand-in for the router, by a script that is not in this repository, and no real model has answered.",
      },
    },
    {
      id: "mcpserver-mcpclient",
      capability: "`McpServer`, `McpClient`",
      onIii:
        "iii's `mcp-server` already offers every function as a tool, and `mcp-client` registers an outside server's tools as functions that `toolkitFromEngine` picks up.",
      backedBy: "`mcp-server`, `mcp-client`",
      adapter: "none",
      status: "does-not-fit",
      evidence: {
        unverified:
          "Not checked from this repository: it was read in source, and which files is not recorded here.",
      },
    },
    {
      id: "provider-packages-used-directly-and-decisionmodel",
      capability:
        "Provider packages used directly (`@effect/ai-openai`, `@effect/ai-anthropic`, `@effect/ai-openai-compat`), and `DecisionModel`",
      onIii:
        "The worker speaks the vendor's format itself, with the key from `resolveSecret`, for what the router cannot carry. A `DecisionModel` comes only from such a package; the router has no function for it.",
      backedBy: "`secrets::resolve`",
      adapter: "none",
      status: "designed",
      evidence: {
        unverified:
          "Not checked from this repository: it was read in source, and which files is not recorded here.",
      },
    },
  ],
};
