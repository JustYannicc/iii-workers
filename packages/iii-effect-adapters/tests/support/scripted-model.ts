// A scripted model for toolkit tests: it calls its first tool once, then answers with the JSON of
// the result it got back. No real model is called.
import { Effect, Layer, Stream } from "effect";
import { Chat, LanguageModel, Tool } from "effect/ai";
import type { Prompt, Response } from "effect/ai";

import { ungated } from "../../src/tool-gate.ts";
import type { ToolGate } from "../../src/tool-gate.ts";
import type { IiiToolkit } from "../../src/tools.ts";

export interface Seen {
  description: string | undefined;
  name: string;
  parameters: unknown;
}

const finish = (reason: "stop" | "tool-calls"): Response.PartEncoded => ({
  reason,
  type: "finish",
  usage: { inputTokens: { total: 1 }, outputTokens: { total: 1 } },
});

const toolResults = (prompt: Prompt.Prompt) =>
  prompt.content.flatMap((message) =>
    message.role === "tool"
      ? message.content.filter((part) => part.type === "tool-result")
      : []
  );

/**
 * A model that calls its first tool once with `params`, then answers with the JSON of the tool
 * result it got back. It records the tools it was shown.
 */
const scripted = (params: unknown, shown: Seen[]) =>
  Layer.effect(
    LanguageModel.LanguageModel,
    LanguageModel.make({
      generateText: (options) =>
        Effect.sync(() => {
          for (const tool of options.tools) {
            shown.push({
              description: tool.description,
              name: String(tool.name),
              parameters: Tool.getJsonSchema(tool),
            });
          }
          const [result] = toolResults(options.prompt);
          const [tool] = options.tools;
          if (result === undefined && tool !== undefined) {
            return [
              {
                id: "call-1",
                name: String(tool.name),
                params,
                type: "tool-call",
              },
              finish("tool-calls"),
            ];
          }
          const answer = {
            isFailure: result?.isFailure,
            result: result?.result,
          };
          return [
            { text: JSON.stringify(answer), type: "text" },
            finish("stop"),
          ];
        }),
      streamText: () => Stream.empty,
    })
  );

/** Two rounds of a chat: the tool call and its result, then the model's answer. */
export const converse = <R = never>(
  kit: IiiToolkit,
  params: unknown,
  shown: Seen[] = [],
  gate: Layer.Layer<ToolGate, never, R> = ungated
) =>
  Effect.gen(function* twoRounds() {
    const chat = yield* Chat.fromPrompt("What does the tool say?");
    const first = yield* chat.generateText({
      prompt: [],
      toolkit: kit.toolkit,
    });
    const second = yield* chat.generateText({
      prompt: [],
      toolkit: kit.toolkit,
    });
    return {
      answer: JSON.parse(second.text) as unknown,
      results: first.toolResults.map((part) => ({
        isFailure: part.isFailure,
        name: part.name,
        result: part.encodedResult,
      })),
    };
  }).pipe(
    Effect.provide([Layer.provide(kit.handlers, gate), scripted(params, shown)])
  );
