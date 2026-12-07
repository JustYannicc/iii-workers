// The JSON-RPC methods of one app's MCP address: initialize, tools, resources. What the address
// offers comes in as `offer`, read from the engine once per HTTP request by mcp.ts.
import type { Duration } from "effect";
import { Data, Effect } from "effect";
import { CallFailed, call, EvlogLogger, VIEW_MIME } from "iii-effect";
import type { IIIWorker } from "iii-effect";

import { anyFunction, functionsInfo, INFO_BATCH, viewRead } from "./engine.ts";
import type { FunctionInfo } from "./engine.ts";
import { isRecord, viewsOf } from "./offer.ts";
import type { Offer, Offered } from "./offer.ts";

const EXTENSION = "io.modelcontextprotocol/ui";
const VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26"];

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

/** A failure as the MCP host shows it: what the function said, never a stack. */
const failureText = (failure: unknown): string => {
  if (failure instanceof CallFailed) {
    return `${failure.code}: ${failure.message}`;
  }
  if (isRecord(failure)) {
    const { _tag: tag, ...fields } = failure;
    return `${String(tag)} ${JSON.stringify(fields)}`;
  }
  return String(failure);
};

const toolOf = (tool: Offered, schemas: Partial<FunctionInfo>) => {
  const output = objectSchema(schemas.response_schema);
  const ui = {
    ...(tool.view === undefined ? {} : { resourceUri: tool.view.uri }),
    visibility: tool.visibility,
  };
  return {
    description: tool.description,
    inputSchema: objectSchema(schemas.request_schema) ?? { type: "object" },
    name: tool.name,
    title: tool.id,
    ...(output === undefined ? {} : { outputSchema: output }),
    ...(tool.readOnly ? { annotations: { readOnlyHint: true } } : {}),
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
  timeout: Duration.Duration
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
        serverInfo: { name: `signalbox-door/${app}`, version: "0.0.1" },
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
        return yield* call(anyFunction(tool.id), params.arguments ?? {}, {
          timeout,
        }).pipe(
          Effect.map((output) => ({
            content: [{ text: JSON.stringify(output), type: "text" }],
            ...(isRecord(output) ? { structuredContent: output } : {}),
          })),
          Effect.catch((error) => {
            log.set({ door: { failed: failureText(error) } });
            return Effect.succeed({
              content: [{ text: failureText(error), type: "text" }],
              isError: true,
            });
          })
        );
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
        const view = yield* call(viewRead(reader), { uri }, { timeout });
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
  timeout: Duration.Duration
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
  return answer(app, offer, method, params, timeout).pipe(
    Effect.match({
      onFailure: (failure) => ({
        error:
          failure instanceof RpcError
            ? { code: failure.code, message: failure.message }
            : { code: -32_603, message: failureText(failure) },
        id,
        jsonrpc: "2.0",
      }),
      onSuccess: (result) => ({ id, jsonrpc: "2.0", result }),
    })
  );
};
