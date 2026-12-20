import { Effect, Schema } from "effect";
import { call, defineFunction } from "iii-effect";

import { read, Unavailable } from "./contracts.ts";

const Failure = Schema.Struct({
  error: Schema.Struct({
    code: Schema.Literals([
      "NOT_OWNER",
      "UNAVAILABLE",
      "INVALID_ENTRY",
      "BINDING_MISMATCH",
      "TOOL_REFUSED",
      "MANUAL_CONFLICT",
      "FINGERPRINT_MISMATCH",
    ]),
  }),
});

export const binding = defineFunction({
  id: "mcp-client::managed::binding",
  description: "Read the current managed sign-in without its credentials.",
  input: Schema.Struct({ server: Schema.String }),
  output: Schema.Union([
    Failure,
    Schema.Struct({
      server: Schema.String,
      fingerprint: Schema.String,
      signed_in: Schema.Boolean,
      // Absent or null while signed out.
      generation: Schema.optionalKey(Schema.NullOr(Schema.String)),
      // mcp-client reports no account identity yet.
      identity: Schema.Null,
    }),
  ]),
});

export const invoke = defineFunction({
  id: "mcp-client::managed::invoke",
  description: "Call a read-only tool on the expected managed sign-in.",
  input: Schema.Struct({
    server: Schema.String,
    tool: Schema.String,
    arguments: Schema.JsonObject,
    // mcp-client checks the sign-in by fingerprint and generation only.
    expect: Schema.Struct({
      fingerprint: Schema.String,
      generation: Schema.String,
      identity: Schema.Null,
    }),
  }),
  output: Schema.Union([Failure, read.output]),
});

const functionInfo = defineFunction({
  id: "engine::functions::info",
  description: "The registering worker and the marks on one tool.",
  input: Schema.Struct({ function_id: Schema.String }),
  output: Schema.Struct({
    function_id: Schema.String,
    worker_name: Schema.String,
    metadata: Schema.Struct({
      internal: Schema.optionalKey(Schema.Boolean),
      ui: Schema.optionalKey(
        Schema.Struct({
          visibility: Schema.optionalKey(
            Schema.Array(Schema.Literals(["app", "model"]))
          ),
        })
      ),
      mcp: Schema.Struct({
        server: Schema.String,
        tool: Schema.String,
        views: Schema.optionalKey(Schema.Boolean),
        // A tool without the hint, or with anything but true, is no read.
        annotations: Schema.optionalKey(
          Schema.Struct({ readOnlyHint: Schema.optionalKey(Schema.Unknown) })
        ),
      }),
    }),
  }),
});

// A tool may have a view. The view reader and tools reserved for the app are never reads for a model.
export const markedRead = (server: string, tool: string) => {
  const id = `mcp::${server}::${tool}`;
  return call(functionInfo, { function_id: id }).pipe(
    Effect.map((info) => {
      const { internal, mcp, ui } = info.metadata;
      return (
        info.function_id === id &&
        info.worker_name === "mcp-client" &&
        mcp.server === server &&
        mcp.tool === tool &&
        mcp.annotations?.readOnlyHint === true &&
        mcp.views !== true &&
        internal !== true &&
        (ui?.visibility === undefined || ui.visibility.includes("model"))
      );
    }),
    Effect.mapError(() => new Unavailable())
  );
};
