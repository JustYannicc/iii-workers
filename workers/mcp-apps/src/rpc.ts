// The JSON-RPC methods of one app's MCP address: initialize, tools, resources. What the address
// offers comes in as `offer`, read from the engine once per HTTP request by mcp.ts.
import type { Duration } from "effect";
import { Data, Effect, Exit, Option, Schema } from "effect";
import { call, EvlogLogger, VIEW_MIME } from "iii-effect";
import type { CallFailed, IIIWorker } from "iii-effect";

import { admit, codeOf, idOf } from "./admit.ts";
import type { Turn } from "./admit.ts";
import { anyFunction, functionsInfo, INFO_BATCH, viewRead } from "./engine.ts";
import type { FunctionInfo } from "./engine.ts";
import { isRecord, viewsOf } from "./offer.ts";
import type { Offer, Offered } from "./offer.ts";

const EXTENSION = "io.modelcontextprotocol/ui";
const VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26"];

const decodeJson = Schema.decodeUnknownOption(Schema.Json);

/** A JSON-RPC error the endpoint answers with. */
class RpcError extends Data.TaggedError("RpcError")<{
  readonly code: number;
  readonly message: string;
}> {}

/** A JSON Schema as MCP hosts take it: an object schema, without the `$schema` some validators refuse. */
const withoutDialect = ({
  $schema: _dialect,
  ...rest
}: Readonly<Record<string, unknown>>) => rest;
const objectSchema = (schema: unknown) =>
  isRecord(schema) && schema.type === "object"
    ? withoutDialect(schema)
    : undefined;

/**
 * A failed call as the MCP host and the wide event see it: the function's id and the failure's
 * code, never what another worker said, which may quote anything.
 */
const failedText = (functionId: string, code: string) =>
  code === "answer_unwritten"
    ? `${functionId} ran, but its answer could not be written (${code}): what it was asked to do may be done, so look before calling it again.`
    : `${functionId} did not answer (${code}).`;

/** A call the door makes for the MCP host: refused, failed (both in fixed words), or answered. */
type Outcome<A> =
  | { readonly _tag: "refused" | "failed"; readonly text: string }
  | { readonly _tag: "answered"; readonly value: A };

/**
 * Call `functionId` for the MCP host: only once `admit` lets it, and only for the request's time
 * left. A failure is reported by its code alone.
 */
const admitted = <A, E>(
  functionId: string,
  args: Schema.Json,
  turn: Turn,
  run: (within: Duration.Duration) => Effect.Effect<A, E, IIIWorker>
) =>
  Effect.gen(function* callAdmitted() {
    const admission = yield* admit(functionId, args, turn);
    if (admission._tag === "refused") {
      return admission satisfies Outcome<A>;
    }
    const ran = yield* Effect.exit(run(admission.within));
    if (Exit.isSuccess(ran)) {
      return { _tag: "answered", value: ran.value } satisfies Outcome<A>;
    }
    const code = codeOf(ran);
    const log = yield* EvlogLogger;
    log.set({ door: { failed: code } });
    return {
      _tag: "failed",
      text: failedText(functionId, code),
    } satisfies Outcome<A>;
  });

/**
 * An MCP server's tool result as mcp-client hands it on, back in MCP's own shape: its blocks
 * (an image's `mime` is MCP's `mimeType`), and `structuredContent` and `_meta` as the server sent them.
 */
const resultOf = (
  output: Readonly<Record<string, unknown>>,
  content: readonly unknown[]
) => ({
  content: content.map((block) =>
    isRecord(block) && block.type === "image" && typeof block.mime === "string"
      ? { data: block.data, mimeType: block.mime, type: "image" }
      : block
  ),
  ...(isRecord(output.structuredContent)
    ? { structuredContent: output.structuredContent }
    : {}),
  ...(isRecord(output._meta) ? { _meta: output._meta } : {}),
});

/** An MCP server's own annotations as it gave them; else `readOnlyHint` for a read-only function. */
const annotationsOf = (tool: Offered) => {
  if (tool.annotations !== undefined) {
    return { annotations: tool.annotations };
  }
  return tool.readOnly ? { annotations: { readOnlyHint: true } } : {};
};

const toolOf = (tool: Offered, schemas: Partial<FunctionInfo>) => {
  // An MCP server's tool gets no outputSchema: mcp-client leaves out a structuredContent larger
  // than it hands on, and an MCP host would refuse that result as breaking the schema.
  const output = tool.toolResult
    ? undefined
    : objectSchema(schemas.response_schema);
  const ui = {
    ...(tool.view === undefined ? {} : { resourceUri: tool.view.uri }),
    visibility: tool.visibility,
  };
  return {
    description: tool.description,
    inputSchema: objectSchema(schemas.request_schema) ?? { type: "object" },
    name: tool.name,
    title: tool.title ?? tool.id,
    ...(output === undefined ? {} : { outputSchema: output }),
    ...annotationsOf(tool),
    // The flat key is the standard's older spelling, which some MCP hosts still read.
    _meta: {
      ui,
      ...(tool.view === undefined ? {} : { "ui/resourceUri": tool.view.uri }),
    },
  };
};

/** The answer to one JSON-RPC request of `app`'s address. */
const answer = (
  app: string,
  offer: Effect.Effect<Offer, CallFailed, IIIWorker>,
  method: string,
  params: Readonly<Record<string, unknown>>,
  turn: Turn
): Effect.Effect<unknown, RpcError | CallFailed, IIIWorker | EvlogLogger> => {
  switch (method) {
    case "initialize": {
      const asked = params.protocolVersion;
      return Effect.succeed({
        capabilities: {
          extensions: { [EXTENSION]: { mimeTypes: [VIEW_MIME] } },
          resources: {},
          tools: { listChanged: false },
        },
        protocolVersion:
          typeof asked === "string" && VERSIONS.includes(asked)
            ? asked
            : VERSIONS[0],
        serverInfo: { name: `mcp-apps/${app}`, version: "0.0.1" },
      });
    }
    case "ping": {
      return Effect.succeed({});
    }
    case "tools/list": {
      return Effect.gen(function* listTools() {
        const tools = [...(yield* offer).tools.values()];
        const batches = Array.from(
          { length: Math.ceil(tools.length / INFO_BATCH) },
          (_, index) =>
            tools
              .slice(index * INFO_BATCH, (index + 1) * INFO_BATCH)
              .map((tool) => tool.id)
        );
        const answers = yield* Effect.all(
          batches.map((ids) => call(functionsInfo, { function_ids: ids })),
          { concurrency: 4 }
        );
        const schemas = new Map(
          answers.flatMap(({ functions }) =>
            functions.map((info) => [info.function_id, info] as const)
          )
        );
        return {
          tools: tools.map((tool) => toolOf(tool, schemas.get(tool.id) ?? {})),
        };
      });
    }
    case "tools/call": {
      return Effect.gen(function* callTool() {
        const log = yield* EvlogLogger;
        const { name } = params;
        const tool =
          typeof name === "string" ? (yield* offer).tools.get(name) : undefined;
        log.set({ door: { tool: String(name) } });
        if (tool === undefined) {
          return yield* Effect.fail(
            new RpcError({
              code: -32_602,
              message: `Unknown tool: ${String(name)}`,
            })
          );
        }
        log.set({ door: { function: tool.id } });
        const args = decodeJson(params.arguments ?? {});
        if (Option.isNone(args)) {
          return yield* Effect.fail(
            new RpcError({
              code: -32_602,
              message: "Invalid params: arguments",
            })
          );
        }
        // Nobody at the door is proven, so every call is an agent's: agent-guard, then
        // approval-gate, before it runs, and only for the request's time left.
        const ran = yield* admitted(tool.id, args.value, turn, (within) =>
          call(anyFunction(tool.id), args.value, { timeout: within })
        );
        if (ran._tag !== "answered") {
          return { content: [{ text: ran.text, type: "text" }], isError: true };
        }
        const output = ran.value;
        return tool.toolResult &&
          isRecord(output) &&
          Array.isArray(output.content)
          ? resultOf(output, output.content)
          : {
              content: [{ text: JSON.stringify(output), type: "text" }],
              ...(isRecord(output) ? { structuredContent: output } : {}),
            };
      });
    }
    case "resources/list": {
      return offer.pipe(
        Effect.map((current) => ({
          resources: [...viewsOf(current).keys()].map((uri) => ({
            mimeType: VIEW_MIME,
            name: uri.slice("ui://".length),
            uri,
          })),
        }))
      );
    }
    case "resources/templates/list": {
      return Effect.succeed({ resourceTemplates: [] });
    }
    case "resources/read": {
      return Effect.gen(function* readResource() {
        const { uri } = params;
        const reader =
          typeof uri === "string" ? viewsOf(yield* offer).get(uri) : undefined;
        if (typeof uri !== "string" || reader === undefined) {
          return yield* Effect.fail(
            new RpcError({
              code: -32_002,
              message: `Resource not found: ${String(uri)}`,
            })
          );
        }
        // The reader is a call the door makes for the MCP host, so it passes the same checks.
        const log = yield* EvlogLogger;
        // The reader's id only: the view's address after `ui://` is a server's own text.
        log.set({ door: { function: reader } });
        const read = yield* admitted(reader, { uri }, turn, (within) =>
          call(viewRead(reader), { uri }, { timeout: within })
        );
        if (read._tag !== "answered") {
          return yield* Effect.fail(
            new RpcError({
              code: read._tag === "refused" ? -32_001 : -32_603,
              message: read.text,
            })
          );
        }
        const view = read.value;
        return {
          contents: [
            {
              mimeType: VIEW_MIME,
              text: view.text,
              uri,
              ...(view._meta === undefined ? {} : { _meta: view._meta }),
            },
          ],
        };
      });
    }
    default: {
      return Effect.fail(
        new RpcError({ code: -32_601, message: `Method not found: ${method}` })
      );
    }
  }
};

/** One JSON-RPC message in, its answer out; a notification gets none. */
export const handle = (
  app: string,
  offer: Effect.Effect<Offer, CallFailed, IIIWorker>,
  message: unknown,
  turn: Turn
) => {
  if (!isRecord(message) || typeof message.method !== "string") {
    return Effect.succeed({
      error: { code: -32_600, message: "Invalid Request" },
      id: isRecord(message) ? (message.id ?? null) : null,
      jsonrpc: "2.0",
    });
  }
  const { id, method } = message;
  if (id === undefined) {
    return Effect.succeed(undefined);
  }
  const params = isRecord(message.params) ? message.params : {};
  return answer(app, offer, method, params, turn).pipe(
    Effect.match({
      onFailure: (failure) => ({
        error:
          failure instanceof RpcError
            ? { code: failure.code, message: failure.message }
            : {
                code: -32_603,
                message: `Internal error: the engine did not answer (${idOf(failure.code)}).`,
              },
        id,
        jsonrpc: "2.0",
      }),
      onSuccess: (result) => ({ id, jsonrpc: "2.0", result }),
    })
  );
};
