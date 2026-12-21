import assert from "node:assert/strict";

import { Option } from "effect";
import type { Schema } from "effect";
import { test } from "vitest";

import { classify } from "../src/request-budget-input.ts";

const parameters = {
  type: "object",
  properties: { query: { type: "string" } },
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
const create = {
  type: "response.create",
  model: "example",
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
