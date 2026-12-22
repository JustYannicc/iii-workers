import assert from "node:assert/strict";

import { Option } from "effect";
import type { Schema } from "effect";
import { test } from "vitest";

import { classify } from "../src/request-budget-input.ts";
import { allowance, first, fixture } from "./request-budget-fixture.ts";
import { loopback } from "./request-budget-socket.ts";

const parameters = {
  type: "object",
  properties: {
    query: { type: "string" },
    session_id: { type: "string" },
    thread_id: { type: "string" },
  },
};
const fn = {
  type: "function",
  name: "lookup",
  description: "Find an item",
  parameters,
  strict: false,
};
const custom = {
  type: "custom",
  name: "format",
  description: "Format an item",
  format: { type: "grammar", syntax: "lark", definition: 'start: "item"' },
};
const namespace = {
  type: "namespace",
  name: "inventory",
  description: "Local inventory",
  tools: [fn],
};
const search = {
  type: "tool_search",
  execution: "client",
  description: "Find tools",
  parameters,
};
const tools = [fn, custom, namespace, search];
const additional = {
  type: "additional_tools",
  id: "definitions",
  role: "developer",
  tools: [
    { ...namespace, tools: [fn, custom] },
    { ...namespace, name: "catalog" },
  ],
};
const prompt = { type: "message", role: "user", content: "Find an item" };
const response = { type: "response.create", model: "example" };
const create = {
  ...response,
  input: [],
  tools,
  client_metadata: { version: "1" },
  include: [],
  prompt_cache_key: "example",
  reasoning: { effort: "low" },
  store: false,
  stream: true,
  text: {},
  tool_choice: "auto",
  parallel_tool_calls: true,
};
const local = {
  name: "lookup",
  description: "Find an item",
  input_schema: parameters,
};
const edit = { type: "clear_thinking_20251015", keep: "all" };
const messages = {
  model: "example",
  max_tokens: 32,
  messages: [],
  system: [],
  metadata: {},
  output_config: {},
  stream: true,
  thinking: {},
  context_management: { edits: [edit] },
  tools: [local, { ...local, name: "another", defer_loading: true }],
};
const read = (fields: typeof Schema.JsonObject.Type, http = false) =>
  Option.getOrUndefined(
    classify({
      transport: http ? "http" : "text",
      method: http ? "POST" : "GET",
      target: http ? "/v1/messages?beta=true" : "/v1/responses",
      body: Buffer.from(JSON.stringify(fields)),
    })
  );

test("preparation, generation and deferred local tools preserve their declarations", () => {
  const preparation = { ...create, generate: false };
  const loaded = {
    ...create,
    input: [
      { type: "tool_search_call", execution: "client" },
      {
        type: "tool_search_output",
        execution: "client",
        tools: [
          { ...namespace, tools: [custom, { ...fn, defer_loading: true }] },
        ],
      },
    ],
  };
  for (const fields of [preparation, create, loaded]) {
    const request = read(fields);
    assert.equal(
      request?.kind,
      fields === preparation ? "prepare" : "generate"
    );
    assert.equal(request.body, JSON.stringify(fields));
  }
  const message = read(messages, true);
  assert.equal(message?.kind, "messages");
  assert.equal(message.body, JSON.stringify(messages));
});

test("developer input can supply the same local namespaces as top-level tools", () => {
  for (const fields of [
    { ...response, tools: additional.tools, input: [prompt] },
    { ...response, input: [additional, prompt] },
  ]) {
    const request = read(fields);
    assert.equal(request?.kind, "generate");
    assert.equal(request.body, JSON.stringify(fields));
  }
});

test("local declarations, a tool result and a full transcript each spend one request", async ({
  onTestFinished,
}) => {
  const a = allowance(3);
  onTestFinished(a.close);
  const f = fixture(a.store);
  const server = await loopback(f);
  onTestFinished(server.close);
  const client = await server.connect();
  const fields = { ...response, model: first.model };
  const call = {
    type: "custom_tool_call",
    name: custom.name,
    call_id: "one",
    input: "item",
  };
  const result = {
    type: "custom_tool_call_output",
    call_id: "one",
    output: "done",
  };
  const initial = { ...fields, input: [additional, prompt] };
  const continuation = {
    ...fields,
    previous_response_id: "prior",
    input: [result],
  };
  const transcript = {
    ...fields,
    input: [additional, prompt, call, result, prompt],
  };
  const send = async (request: typeof Schema.JsonObject.Type) =>
    await client.exchange(Buffer.from(JSON.stringify(request, null, 2)));
  const remote = { ...namespace, tools: [{ type: "web_search" }] };
  const hosted = {
    ...fields,
    input: [{ ...additional, tools: [remote] }, prompt],
  };
  assert.equal(await send(hosted), "denied");
  assert.deepEqual(a.debits(), []);
  assert.equal(await send(initial), "forwarded");
  assert.equal(await send(continuation), "forwarded");
  assert.equal(await send(transcript), "forwarded");
  assert.equal(await send(initial), "exhausted");
  assert.deepEqual(
    f.sent.map(({ request }) => request.body),
    [initial, continuation, transcript].map((request) =>
      JSON.stringify(request)
    )
  );
  assert.deepEqual(
    a.debits().map(({ kind }) => kind),
    ["generate", "generate", "generate"]
  );
});

test("only a leading developer item can supply additional local namespaces", () => {
  for (const item of [
    { type: additional.type, role: additional.role, tools: additional.tools },
    { type: additional.type, id: additional.id, tools: additional.tools },
    { ...additional, role: "user" },
    { ...additional, id: "" },
    { ...additional, id: 1 },
    { ...additional, extra: true },
    { type: additional.type, role: additional.role, id: additional.id },
    { ...additional, tools: [] },
    { ...additional, tools: [fn] },
    { ...additional, tools: [custom] },
    { ...additional, tools: [search] },
    { ...additional, tools: [{ ...namespace, execution: "server" }] },
    { ...additional, tools: [{ ...namespace, tools: [] }] },
  ]) {
    assert.equal(read({ ...response, input: [item, prompt] }), undefined);
  }
  for (const tool of [
    { type: "web_search" },
    { type: "mcp" },
    { type: "code_interpreter" },
    { ...fn, type: "unknown" },
    { ...fn, extra: true },
    { ...custom, format: { ...custom.format, extra: true } },
    namespace,
    search,
  ]) {
    const invalid = { ...namespace, tools: [fn, tool] };
    const item = { ...additional, tools: [namespace, invalid] };
    assert.equal(read({ ...response, input: [item, prompt] }), undefined);
  }
  for (const fields of [
    { ...create, input: [additional] },
    { ...response, input: [prompt, additional] },
    { ...response, input: [additional, additional] },
    { ...response, input: [additional, { type: "other", tools: [fn] }] },
  ]) {
    assert.equal(read(fields), undefined);
  }
});

test("client metadata is accepted without tool declarations", () => {
  const request = read({
    type: create.type,
    model: create.model,
    generate: false,
    client_metadata: { version: "1" },
  });
  assert.equal(request?.kind, "prepare");
});

test("search must run on the client and namespaces contain only local definitions", () => {
  const hosted = { type: "web_search", name: "remote" };
  const server = { ...search, execution: "server" };
  for (const tool of [
    hosted,
    server,
    { type: "tool_search", name: "search" },
    { ...search, name: "extra" },
    { ...fn, execution: "server" },
    { ...fn, type: "unknown" },
    local,
    { ...custom, format: { ...custom.format, extra: true } },
    { ...namespace, tools: [] },
    { ...namespace, tools: [fn, hosted] },
    { ...namespace, tools: [namespace] },
    { ...namespace, tools: [search] },
    { ...namespace, tools: [{ ...fn, extra: true }] },
  ]) {
    assert.equal(read({ ...create, tools: [fn, tool] }), undefined);
  }
  for (const item of [
    { type: "tool_search_call", execution: "server" },
    { type: "tool_search_call", execution: "client", tools: [fn] },
    { type: "mcp_list_tools", tools: [fn] },
    { type: "tool_search_output", execution: "server", tools: [fn] },
    { type: "tool_search_output", execution: "client", tools: [hosted] },
    { type: "additional_tools", tools: [hosted] },
  ]) {
    assert.equal(read({ ...create, input: [item] }), undefined);
  }
});

test("rejects unknown fields, metered options and cross-protocol declarations", () => {
  for (const fields of [
    { client_metadata: { version: 1 } },
    { store: true },
    { service_tier: "priority" },
    { context_management: messages.context_management },
    { tool_choice: { type: "web_search" } },
  ]) {
    assert.equal(read({ ...create, ...fields }), undefined);
  }
  for (const fields of [
    { context_management: { edits: [{ ...edit, type: "other" }] } },
    { context_management: { edits: [{ ...edit, extra: true }] } },
    { context_management: { edits: [edit, edit] } },
    { speed: "fast" },
    { container: "remote" },
    { mcp_servers: [] },
    { client_metadata: {} },
    { tools: [fn] },
    { tools: [search] },
    { tools: [{ ...local, type: "web_search" }] },
    { tools: [{ ...local, defer_loading: "true" }] },
  ]) {
    assert.equal(read({ ...messages, ...fields }, true), undefined);
  }
});
