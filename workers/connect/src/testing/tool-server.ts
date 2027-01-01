// A stand-in for a service's own MCP server: stateless MCP 2026-07-28 over HTTP, held to the
// service's published schemas. It checks what connect sends (address, headers, `_meta`, the tool and
// its arguments) and answers each call as the test says. It can ask a question, as the real one
// does, to a client that said it can show a form, and takes an answer only with the state it gave
// for the very same call. `fetch` is what connect's HTTP client is given;
// a proof serves it on a port.
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { CALL_ID } from "../tool-answer.ts";
import { PROTOCOL } from "../tool-wire.ts";
import { mismatches } from "./tool-schemas.ts";
import type { PublishedTools } from "./tool-schemas.ts";

type Json = typeof Schema.Json.Type;
type Fields = Readonly<Record<string, Json>>;

/** What the server does with one call. */
export type ToolReply =
  | {
      readonly _tag: "result";
      readonly result: Fields;
      /** Sent as an event stream, which stays open behind it when `open`. */
      readonly stream?: "closed" | "open";
    }
  | {
      readonly _tag: "rpc_error";
      readonly code: number;
      readonly status: number;
    }
  | {
      readonly _tag: "http";
      readonly body: string;
      readonly headers: Readonly<Record<string, string>>;
      readonly status: number;
    }
  /** The connection breaks after the call arrived. */
  | { readonly _tag: "breaks" }
  /** No connection is made: the call never arrives, though the stand-in lists it as tried. */
  | { readonly _tag: "unreachable" }
  /** Nothing ever comes back. */
  | { readonly _tag: "silent" };

/** A question as such a server writes it: one form with one choice. */
export interface AskedForm {
  readonly choices: Readonly<Record<string, string>>;
  readonly message: string;
  readonly state: string;
  readonly title: string;
}

const formResult = ({ choices, message, state, title }: AskedForm) => ({
  inputRequests: {
    choice: {
      method: "elicitation/create",
      params: {
        message,
        mode: "form",
        requestedSchema: {
          properties: {
            choice: {
              enum: Object.keys(choices),
              enumNames: Object.values(choices),
              title,
              type: "string",
            },
          },
          required: ["choice"],
          type: "object",
        },
      },
    },
  },
  requestState: state,
  resultType: "input_required",
});

const NEEDS_FORM = -32_021;
const HEADER_MISMATCH = -32_020;
const INVALID = -32_602;

const resultReply = (
  result: Fields,
  stream: "closed" | "open" | undefined
): ToolReply =>
  stream === undefined
    ? { _tag: "result", result }
    : { _tag: "result", result, stream };

/** The answers a test gives, each as such a server writes it. */
export const toolReply = {
  /** The tool's answer as data, with the same as text beside it. */
  answers: (structured: Fields, stream?: "closed" | "open"): ToolReply =>
    resultReply(
      {
        content: [{ text: JSON.stringify(structured), type: "text" }],
        resultType: "complete",
        structuredContent: structured,
      },
      stream
    ),
  /** It wants to ask the person, and connect said it can show no form. */
  asks: { _tag: "rpc_error", code: NEEDS_FORM, status: 400 },
  breaks: { _tag: "breaks" },
  /** The tool failed: a sentence, and what the server puts in the result's `_meta`. */
  fails: (text: string, meta: Fields = {}): ToolReply => ({
    _tag: "result",
    result: {
      _meta: meta,
      content: [{ text, type: "text" }],
      isError: true,
      resultType: "complete",
    },
  }),
  http: (
    status: number,
    body: Json = {},
    headers: Readonly<Record<string, string>> = {}
  ): ToolReply => ({
    _tag: "http",
    body: JSON.stringify(body),
    headers: { "content-type": "application/json", ...headers },
    status,
  }),
  /** It asks the person, with a form. */
  question: (form: AskedForm): ToolReply =>
    resultReply(formResult(form), undefined),
  /** A result as given, for an answer that keeps to no shape. */
  result: (result: Fields, stream?: "closed" | "open"): ToolReply =>
    resultReply(result, stream),
  rpcError: (code: number, status = 200): ToolReply => ({
    _tag: "rpc_error",
    code,
    status,
  }),
  silent: { _tag: "silent" },
  unreachable: { _tag: "unreachable" },
} satisfies Record<string, ToolReply | ((...given: never[]) => ToolReply)>;

/** One tool call as the server got it. */
export interface ToolSeen {
  /** The answer that came with it, by the state it was given for. */
  readonly answered?:
    | { readonly state: string; readonly value: Json }
    | undefined;
  readonly arguments: Fields;
  readonly authorization: string | null;
  /** Whether the client said that it can show a form. */
  readonly forms: boolean;
  /** The body as it was sent, to compare a repeat byte for byte. */
  readonly raw: string;
  readonly tool: string;
}

export interface ToolServerOptions {
  readonly answer: (call: ToolSeen, nth: number) => ToolReply;
  readonly published: PublishedTools;
  /** The tools its list no longer names, though it still answers a call of one. */
  readonly unlisted?: readonly string[];
  /** The tools it no longer has: not listed, and a call of one is refused. */
  readonly withdrawn?: readonly string[];
}

const Message = Schema.Struct({
  id: Schema.Literal(CALL_ID),
  jsonrpc: Schema.Literal("2.0"),
  method: Schema.Literals(["tools/call", "tools/list"]),
  params: Schema.Struct({
    _meta: Schema.Struct({
      "io.modelcontextprotocol/clientCapabilities": Schema.Struct({
        elicitation: Schema.optionalKey(
          Schema.Struct({ form: Schema.Struct({}) })
        ),
      }),
      "io.modelcontextprotocol/clientInfo": Schema.Struct({
        name: Schema.String,
        version: Schema.String,
      }),
      "io.modelcontextprotocol/protocolVersion": Schema.Literal(PROTOCOL),
    }),
    arguments: Schema.optionalKey(Schema.Record(Schema.String, Schema.Json)),
    inputResponses: Schema.optionalKey(
      Schema.Struct({
        choice: Schema.Struct({
          action: Schema.Literal("accept"),
          content: Schema.Struct({ choice: Schema.String }),
        }),
      })
    ),
    name: Schema.optionalKey(Schema.String),
    requestState: Schema.optionalKey(Schema.String),
  }),
});
const readMessage = Schema.decodeUnknownOption(
  Schema.fromJsonString(Message),
  // A field this protocol does not have is a fault.
  { onExcessProperty: "error" }
);

const jsonResponse = (status: number, message: Fields) =>
  Response.json({ id: CALL_ID, jsonrpc: "2.0", ...message }, { status });

const rpcError = (status: number, code: number) =>
  // The words are the server's: connect must not pass them on.
  jsonResponse(status, { error: { code, message: "server words" } });

/** An event stream: a note on the way, then the answer. */
const streamed = (message: Fields, open: boolean) => {
  const note = { jsonrpc: "2.0", method: "notifications/progress", params: {} };
  const events = [
    ": keep-alive\n\n",
    `data: ${JSON.stringify(note)}\n\n`,
    `event: message\ndata: ${JSON.stringify(message)}\n\n`,
  ];
  return new Response(
    new ReadableStream<Uint8Array>({
      start: (controller) => {
        for (const event of events) {
          controller.enqueue(new TextEncoder().encode(event));
        }
        if (!open) {
          controller.close();
        }
      },
    }),
    { headers: { "content-type": "text/event-stream; charset=utf-8" } }
  );
};

const cut = async (signal: AbortSignal) => {
  const { promise, reject } = Promise.withResolvers<never>();
  signal.addEventListener("abort", () => {
    reject(new DOMException("aborted", "AbortError"));
  });
  return await promise;
};

const headerFaults = (request: Request, method: string, tool?: string) => {
  const wanted = {
    accept: "application/json, text/event-stream",
    "content-type": "application/json",
    "mcp-method": method,
    "mcp-name": tool ?? null,
    "mcp-protocol-version": PROTOCOL,
  };
  return Object.entries(wanted).flatMap(([name, value]) =>
    request.headers.get(name) === value
      ? []
      : [`the ${name} header is not ${value ?? "left out"}`]
  );
};

const reply = async (
  given: ToolReply,
  signal: AbortSignal
): Promise<Response> => {
  if (given._tag === "breaks") {
    throw new TypeError("fetch failed", {
      cause: Object.assign(new Error("other side closed"), {
        code: "UND_ERR_SOCKET",
      }),
    });
  }
  if (given._tag === "http") {
    const { body, headers, status } = given;
    return new Response(status === 204 ? null : body, { headers, status });
  }
  if (given._tag === "rpc_error") {
    return rpcError(given.status, given.code);
  }
  if (given._tag === "unreachable") {
    throw new TypeError("fetch failed", {
      cause: Object.assign(new Error("connect ECONNREFUSED"), {
        code: "ECONNREFUSED",
        syscall: "connect",
      }),
    });
  }
  if (given._tag === "silent") {
    return await cut(signal);
  }
  const { result, stream } = given;
  const message = { id: CALL_ID, jsonrpc: "2.0", result };
  return stream === undefined
    ? Response.json(message)
    : streamed(message, stream === "open");
};

/** The answer in a call's params; one without its state, or a state alone, is not one. */
const answeredIn = ({
  inputResponses,
  requestState,
}: (typeof Message.Type)["params"]): ToolSeen["answered"] =>
  inputResponses === undefined && requestState === undefined
    ? undefined
    : {
        state: requestState ?? "",
        value: inputResponses?.choice.content.choice ?? null,
      };

const isState = Schema.is(Schema.NonEmptyString);

const callOf = ({ arguments: args, tool }: ToolSeen) =>
  JSON.stringify([tool, args]);

/** The call each state was given for: it answers nothing else, and nothing twice. */
const stateBook = () => {
  const given = new Map<string, string>();
  return {
    note: (call: ToolSeen, replied: ToolReply) => {
      // A refused sign-in came before anything was read, so its state is still good.
      if (replied._tag !== "http" && call.answered !== undefined) {
        given.delete(call.answered.state);
      }
      const state =
        replied._tag === "result" ? replied.result.requestState : undefined;
      if (isState(state)) {
        given.set(state, callOf(call));
      }
    },
    takes: (call: ToolSeen) =>
      call.answered === undefined ||
      given.get(call.answered.state) === callOf(call),
  };
};

export const toolServer = ({
  answer,
  published,
  unlisted = [],
  withdrawn = [],
}: ToolServerOptions) => {
  const seen: ToolSeen[] = [];
  const faults: string[] = [];
  const states = stateBook();

  const fetch = async (
    input: string | URL | Request,
    init?: RequestInit
  ): Promise<Response> => {
    const request = new Request(input, init);
    const raw = await request.text();
    const read = readMessage(raw);
    if (request.url !== published.url || request.method !== "POST") {
      faults.push("a request went elsewhere than to the server's one address");
      return new Response(null, { status: 404 });
    }
    if (request.redirect !== "manual") {
      faults.push("a redirect would be followed, and the sign-in with it");
    }
    if (Option.isNone(read)) {
      faults.push("a request is not one JSON-RPC message with its _meta");
      return rpcError(400, INVALID);
    }
    const { method, params } = read.value;
    const wrong = headerFaults(request, method, params.name);
    if (wrong.length > 0) {
      faults.push(...wrong);
      return rpcError(400, HEADER_MISMATCH);
    }
    if (method === "tools/list") {
      const tools = Object.keys(published.tools)
        .filter((name) => ![...unlisted, ...withdrawn].includes(name))
        .map((name) => ({ name }));
      return jsonResponse(200, { result: { resultType: "complete", tools } });
    }
    const { arguments: args = {}, name = "" } = params;
    const tool = Object.hasOwn(published.tools, name)
      ? published.tools[name]
      : undefined;
    const call: ToolSeen = {
      answered: answeredIn(params),
      arguments: args,
      authorization: request.headers.get("authorization"),
      forms:
        params._meta["io.modelcontextprotocol/clientCapabilities"]
          .elicitation !== undefined,
      raw,
      tool: name,
    };
    seen.push(call);
    if (withdrawn.includes(name)) {
      return rpcError(400, INVALID);
    }
    const problems =
      tool === undefined
        ? ["is no tool of the published list"]
        : mismatches(tool.input, args);
    if (tool === undefined || problems.length > 0) {
      faults.push(...problems.map((each) => `${name}: arguments ${each}`));
      return rpcError(400, INVALID);
    }
    if (!states.takes(call)) {
      faults.push(`${name}: a state came with another call, or a second time`);
      return rpcError(400, INVALID);
    }
    const given = answer(call, seen.length);
    states.note(call, given);
    // What a test lets the server answer is held to the published shape too.
    if (
      given._tag === "result" &&
      given.result.structuredContent !== undefined &&
      tool.output !== undefined
    ) {
      faults.push(
        ...mismatches(tool.output, given.result.structuredContent).map(
          (each) => `${name}: the test's answer ${each}`
        )
      );
    }
    return await reply(given, request.signal);
  };
  return { faults, fetch, seen };
};
