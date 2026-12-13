/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// One tool call to AWS's managed MCP server, over MCP's Streamable HTTP transport: initialize,
// say initialized, call the tool. Every request goes through connect, signed as the role the call
// chose; this file only speaks the protocol. An answer may be JSON or an event stream, which
// connect hands on as text.
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import type { Json, JsonObject } from "effect/Schema";

import { MCP } from "./connect.ts";
import type { Reply } from "./connect.ts";
import { isFields, isList, withholdText } from "./credentials.ts";
import { send } from "./send.ts";
import { settings } from "./settings.ts";
import { AwsRefused, McpError } from "./shapes.ts";
import type { Ran } from "./shapes.ts";

/** The protocol version this client speaks; the server says which it accepts. */
export const PROTOCOL_VERSION = "2025-06-18";

const ACCEPT = "application/json, text/event-stream";

const Message = Schema.Struct({
  error: Schema.optionalKey(
    Schema.Struct({ code: Schema.Int, message: Schema.String })
  ),
  id: Schema.optionalKey(
    Schema.NullOr(Schema.Union([Schema.String, Schema.Finite]))
  ),
  result: Schema.optionalKey(Schema.Unknown),
});

const ToolResult = Schema.Struct({
  content: Schema.Array(
    Schema.Struct({
      text: Schema.optionalKey(Schema.String),
      type: Schema.String,
    })
  ),
  isError: Schema.optionalKey(Schema.Boolean),
  structuredContent: Schema.optionalKey(Schema.Json),
});
export type ToolResult = typeof ToolResult.Type;

/**
 * An answer not in the shape AWS documents. Its content is not repeated: a schema's message quotes
 * the input, which is a script's output or the person's details.
 */
const UNREADABLE =
  "not in the shape AWS documents (its content is not repeated here)";

const unreadable = (reason: string) =>
  new AwsRefused({
    reason: `AWS's MCP server answered: ${reason}`,
    status: 200,
  });

/** One event's data, read as JSON: an event that is not JSON is not a message of ours. */
const eventData = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Json)
);

/** The JSON-RPC messages in an answer: one JSON body, or the data lines of an event stream. */
export const messagesOf = (body: Json): readonly Json[] => {
  if (isFields(body)) {
    return [body];
  }
  if (isList(body)) {
    return body;
  }
  if (!Predicate.isString(body)) {
    return [];
  }
  return body.split(/\r?\n\r?\n/u).flatMap((event) => {
    const data = event
      .split(/\r?\n/u)
      .flatMap((line) =>
        line.startsWith("data:") ? [line.slice(5).trimStart()] : []
      )
      .join("\n");
    return data === "" ? [] : Option.toArray(eventData(data));
  });
};

/** The answer to request `id` among an answer's messages. */
const answerTo = (reply: Reply, id: number) =>
  Effect.gen(function* answer() {
    const messages = messagesOf(reply.body).flatMap((raw) =>
      Option.toArray(Schema.decodeUnknownOption(Message)(raw))
    );
    // The answer to this request, else an error the server could not tie to one (id null).
    const found =
      messages.find((message) => message.id === id) ??
      messages.find(
        (message) =>
          (message.id === undefined || message.id === null) &&
          message.error !== undefined
      );
    if (found === undefined) {
      return yield* unreadable(`no answer to request ${id}`);
    }
    if (found.error !== undefined) {
      return yield* new McpError({
        code: found.error.code,
        reason: withholdText(found.error.message),
      });
    }
    return found.result;
  });

/** The tools of AWS's managed MCP server this worker calls. */
// As AWS names them: https://docs.aws.amazon.com/agent-toolkit/latest/userguide/understanding-mcp-server-tools.html
export const TOOLS = {
  script: "aws___run_script",
  tasks: "aws___get_tasks",
} as const;
export type Tool = (typeof TOOLS)[keyof typeof TOOLS];

/** Open an MCP session as the account and role `ran` names: initialize, then initialized. */
const openSession = (ran: Ran) =>
  Effect.gen(function* opening() {
    const { tool_call_minutes: minutes } = yield* settings.get;
    // Only a tools/call request runs anything (`mayRun`).
    // The protocol headers: none with initialize; then the version, and the session id once the
    // server gave one.
    const post = (
      body: JsonObject,
      headers: Readonly<Record<string, string>>,
      mayRun = false
    ) =>
      send(
        {
          accept: ACCEPT,
          account: ran.sign_in,
          body,
          headers,
          method: "POST",
          path: MCP.path,
          sign: {
            account_id: ran.account_id,
            origin: MCP.name,
            role: ran.role,
            wait_seconds: minutes * 60,
          },
        },
        mayRun
      );
    const opened = yield* post(
      {
        id: 1,
        jsonrpc: "2.0",
        method: "initialize",
        params: {
          capabilities: {},
          clientInfo: { name: "iii-aws", version: "0.0.1" },
          protocolVersion: PROTOCOL_VERSION,
        },
      },
      {}
    );
    const init = yield* answerTo(opened, 1);
    const version = Option.match(
      Schema.decodeUnknownOption(
        Schema.Struct({ protocolVersion: Schema.String })
      )(init),
      {
        onNone: () => PROTOCOL_VERSION,
        onSome: (answer) => answer.protocolVersion,
      }
    );
    const session = opened.headers?.[MCP.sessionHeader];
    const headers =
      session === undefined
        ? { [MCP.versionHeader]: version }
        : { [MCP.versionHeader]: version, [MCP.sessionHeader]: session };
    yield* post(
      { jsonrpc: "2.0", method: "notifications/initialized" },
      headers
    );
    return { headers, post };
  });

/** Call `tool` with `args` as the account and role `ran` names, through its sign-in. */
export const callTool = (
  ran: Ran,
  tool: Tool,
  args: JsonObject,
  region?: string
) =>
  Effect.gen(function* toolCall() {
    const { headers, post } = yield* openSession(ran);
    const call = { arguments: args, name: tool };
    // AWS's MCP server reads the default Region for a call's AWS operations from AWS_REGION in
    // the request's _meta (us-east-1 without it), as AWS's own proxy sends it.
    const params =
      region === undefined ? call : { ...call, _meta: { AWS_REGION: region } };
    const called = yield* post(
      { id: 2, jsonrpc: "2.0", method: "tools/call", params },
      headers,
      true
    );
    const result = yield* answerTo(called, 2);
    return yield* Schema.decodeUnknownEffect(ToolResult)(result).pipe(
      Effect.mapError(() => unreadable(UNREADABLE))
    );
  });

const ToolList = Schema.Struct({
  tools: Schema.Array(Schema.Struct({ name: Schema.String })),
});

/**
 * The tools AWS's MCP server offers to the account and role `ran` names: a session signed as that
 * role, which AWS refuses when the role cannot be used. Runs nothing.
 */
export const listTools = (ran: Ran) =>
  Effect.gen(function* toolList() {
    const { headers, post } = yield* openSession(ran);
    const listed = yield* post(
      { id: 2, jsonrpc: "2.0", method: "tools/list", params: {} },
      headers
    );
    const result = yield* answerTo(listed, 2);
    const decoded = yield* Schema.decodeUnknownEffect(ToolList)(result).pipe(
      Effect.mapError(() => unreadable(UNREADABLE))
    );
    return decoded.tools.map((each) => each.name);
  });
