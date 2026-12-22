import assert from "node:assert/strict";
import { once } from "node:events";

import type { Schema } from "effect";
import { test } from "vitest";
import { WebSocket } from "ws";

import { parseInference } from "../src/team/request.ts";
import type { Operation } from "../src/team/request.ts";
import { clientFields } from "./team-client-fields.ts";
import { inbox, listen } from "./team-door-fixture.ts";

const parameters = {
  type: "object",
  properties: {
    session_id: { type: "integer" },
    thread_id: { type: "string" },
  },
};
const local = { type: "function", name: "read", parameters };
const space = (tool: Schema.Json) => ({
  type: "namespace",
  name: "files",
  tools: [tool],
});
const additional = (tool: Schema.Json) => ({
  type: "additional_tools",
  role: "developer",
  id: "set",
  tools: [tool],
});
const search = { type: "tool_search", execution: "client", parameters };
const call = {
  type: "tool_search_call",
  execution: "client",
  call_id: "find",
  arguments: { session_id: 1 },
};
const output = (tool: Schema.Json) => ({
  type: "tool_search_output",
  execution: "client",
  call_id: "find",
  tools: [tool],
});
const user = { role: "user", content: "café" };
const grammar = {
  type: "custom",
  name: "edit",
  format: { type: "grammar", syntax: "lark", definition: 'start: "x"' },
};
const first = [additional({ ...space(local), tools: [local, grammar] }), user];
const follow = [
  ...first,
  call,
  output(space(local)),
  {
    type: "function_call",
    name: "read",
    call_id: "read",
    arguments: '{"session_id":1}',
  },
  { type: "function_call_output", call_id: "read", output: "ok" },
];

const codex = {
  model: "alias",
  stream: true,
  input: first,
  tools: [
    { type: "function", name: "read", parameters: { type: "object" } },
    { type: "custom", name: "edit" },
    {
      type: "namespace",
      name: "files",
      tools: [
        { type: "function", name: "list", parameters: { type: "object" } },
      ],
    },
  ],
  tool_choice: "auto",
  parallel_tool_calls: true,
  reasoning: { effort: "high" },
  store: false,
  include: ["reasoning.encrypted_content"],
  prompt_cache_key: "session",
  text: { verbosity: "low" },
  client_metadata: { session_id: "local", thread_id: "trace" },
};

const codexBody = (later: boolean) =>
  Buffer.from(
    `{"stream":true,"input":${JSON.stringify(later ? follow : first)},"tools":[` +
      `{"type":"function","name":"read","parameters":{"type":"object"}},` +
      `{"type":"custom","name":"edit"},` +
      `{"type":"namespace","name":"files","tools":[{"type":"function","name":"list","parameters":{"type":"object"}}]}${later ? `,${JSON.stringify(search)}` : ""}],` +
      `"tool_choice":"auto","parallel_tool_calls":true,"reasoning":{"effort":"high"},` +
      `"include":["reasoning.encrypted_content"],"text":{"verbosity":"low"},"store":false,"model":"canonical"}`
  );

test.each([
  { websocket: false, priority: false, later: false },
  { websocket: false, priority: true, later: true },
  { websocket: true, priority: false, later: true },
  { websocket: true, priority: true, later: false },
])(
  "Codex generation bytes (WebSocket $websocket, priority $priority, follow-up $later)",
  async ({ websocket, priority, later }) => {
    const d = await listen();
    try {
      const request = {
        ...(websocket && { type: "response.create" }),
        ...(priority && { service_tier: "priority" }),
        ...codex,
        ...(later && { input: follow, tools: [...codex.tools, search] }),
      };
      const known = websocket ? clientFields.codexSocket : clientFields.codex;
      assert.deepEqual(
        Object.keys(request).filter((key) => !known.includes(key)),
        []
      );
      const body = JSON.stringify(request);
      if (websocket) {
        const ws = new WebSocket(d.ws, { headers: d.headers });
        const frames = inbox(ws);
        await once(ws, "open");
        ws.send(body);
        assert.equal(await frames.next(), '{"type":"response.created"}');
        assert.equal(await frames.next(), '{"type":"response.completed"}');
      } else {
        const response = await fetch(`${d.http}/v1/responses`, {
          method: "POST",
          headers: d.headers,
          body,
        });
        assert.equal(response.status, 200);
        assert.equal(await response.text(), "data: ok\n\n");
      }
      assert.deepEqual(d.turns, [
        {
          path: "/v1/responses",
          bytes: Buffer.byteLength(body),
          affinity: "session",
          body: codexBody(later),
        },
      ]);
    } finally {
      d.close();
    }
  }
);

const use = (input: Schema.Json) => ({
  type: "tool_use",
  id: "read",
  name: "read",
  input,
});
const assistant = (block: Schema.Json) => ({
  role: "assistant",
  content: [block],
});
const messages = [
  { role: "user", content: "hello" },
  assistant(use({ session_id: 1 })),
  {
    role: "user",
    content: [{ type: "tool_result", tool_use_id: "read", content: "ok" }],
  },
];
const claude = {
  model: "alias",
  messages,
  system: [{ type: "text", text: "Help" }],
  tools: [{ name: "read", input_schema: parameters, defer_loading: true }],
  metadata: { user_id: "local" },
  max_tokens: 1024,
  thinking: { type: "adaptive" },
  output_config: { effort: "medium" },
  stream: true,
};
const keepAll = { edits: [{ type: "clear_thinking_20251015", keep: "all" }] };
const claudeBody = Buffer.from(
  `{"messages":${JSON.stringify(messages)},"system":[{"type":"text","text":"Help"}],` +
    `"tools":[{"name":"read","input_schema":${JSON.stringify(parameters)},"defer_loading":true}],` +
    `"max_tokens":1024,"thinking":{"type":"adaptive"},"output_config":{"effort":"medium"},` +
    `"stream":true,"model":"canonical"}`
);

test.each([
  { name: "beta", extra: {}, query: "?beta=true" },
  { name: "keep all", extra: { context_management: keepAll } },
  { name: "no edits", extra: {} },
  {
    name: "other edits",
    extra: {
      context_management: { edits: [{ type: "clear_tool_uses_20250919" }] },
    },
  },
  { name: "fast", extra: { context_management: keepAll, speed: "fast" } },
])("Claude Code generation bytes ($name)", async ({ extra, query = "" }) => {
  const d = await listen();
  try {
    const request = { ...claude, ...extra };
    assert.deepEqual(
      Object.keys(request).filter((key) => !clientFields.claude.includes(key)),
      []
    );
    const body = JSON.stringify(request);
    const response = await fetch(`${d.http}/v1/messages${query}`, {
      method: "POST",
      headers: { ...d.headers, "anthropic-beta": "client-only" },
      body,
    });
    assert.equal(response.status, 200);
    assert.equal(await response.text(), "data: ok\n\n");
    assert.deepEqual(d.turns, [
      {
        path: "/v1/messages",
        bytes: Buffer.byteLength(body),
        affinity: undefined,
        body: claudeBody,
      },
    ]);
  } finally {
    d.close();
  }
});

test("other queries and hosted tool search still fail before dispatch", async () => {
  const d = await listen();
  try {
    await Promise.all(
      [
        "?beta=false",
        "?beta=True",
        "?beta=true&extra=1",
        "?beta=true&beta=true",
        "?%62eta=true",
        "?beta=true&",
      ].map(async (query) => {
        const response = await fetch(`${d.http}/v1/messages${query}`, {
          method: "POST",
          headers: d.headers,
          body: JSON.stringify(claude),
        });
        assert.equal(response.status, 404);
      })
    );
    const ws = new WebSocket(d.ws, { headers: d.headers });
    const frames = inbox(ws);
    await once(ws, "open");
    ws.send(
      JSON.stringify({
        type: "response.create",
        ...codex,
        tools: [...codex.tools, { type: "tool_search", execution: "server" }],
      })
    );
    assert.equal(
      await frames.next(),
      '{"type":"error","status":400,"error":{"code":"invalid_request","message":"invalid_request"}}'
    );
    assert.deepEqual(d.turns, []);
  } finally {
    d.close();
  }
});

const parse = (
  fields: Record<string, Schema.Json>,
  path: Operation = "/v1/responses"
) =>
  parseInference(
    path,
    Buffer.from(JSON.stringify({ model: "alias", ...fields })),
    false
  );
const hosted = [
  "web_search",
  "file_search",
  "mcp",
  "code_interpreter",
  "computer_use",
  "image_generation",
  "future_tool",
];
test.each(hosted)("refuses %s at every tool position", (type) => {
  const tool = { type };
  for (const entry of [tool, space(space(tool))]) {
    for (const fields of [
      { tools: [entry] },
      { input: [additional(entry)] },
      { input: [output(entry)] },
      { tool_choice: type },
      { tool_choice: entry },
      { tool_choice: { type: "allowed_tools", tools: [entry] } },
      { input: [{ type: "future", tools: [entry] }] },
    ]) {
      assert.equal(parse(fields), undefined);
    }
    assert.equal(parse({ tools: [entry] }, "/v1/messages"), undefined);
    assert.equal(parse({ tools: [entry] }, "/v1/chat/completions"), undefined);
    assert.equal(
      parse(
        {
          messages: [
            {
              role: "system",
              content: [
                {
                  type: "tool_addition",
                  tool: { type: "tool_definition", definition: entry },
                },
              ],
            },
          ],
        },
        "/v1/messages"
      ),
      undefined
    );
  }
});

test("only explicit client search and full history are allowed", () => {
  assert.ok(parse({ tools: [search], input: follow }));
  for (const execution of [undefined, "server", "CLIENT", null, false]) {
    const mode: Record<string, Schema.Json> =
      execution === undefined ? {} : { execution };
    for (const type of [
      "tool_search",
      "tool_search_call",
      "tool_search_output",
    ]) {
      const item = {
        type,
        ...mode,
        ...(type === "tool_search_output" && { tools: [local] }),
      };
      assert.equal(
        parse(type === "tool_search" ? { tools: [item] } : { input: [item] }),
        undefined
      );
    }
  }
  for (const item of [
    { ...call, tools: [local] },
    { type: "tool_search_output", execution: "client" },
    { type: " web_search_call " },
    { type: "\u0085web_search_call" },
    { type: "web_search_call\u0085" },
    { type: "\u0085item_reference", id: "prior" },
    { type: "message", container: "prior" },
    { type: "message", web_search_options: {} },
    { type: "mcp_call" },
    { type: "code_interpreter_call" },
    { type: "file", id: "prior" },
    { type: "item_reference", id: "prior" },
  ]) {
    assert.equal(parse({ input: [item] }), undefined);
  }
});

test.each([
  "previous_response_id",
  "conversation",
  "file_id",
  "vector_store_ids",
  "container_id",
  "assistant_id",
  "thread_id",
  "mcp_servers",
  "session_id",
  "prompt_id",
  "prompt",
])("distinguishes %s in client data from protocol fields", (key) => {
  const ref = { [key]: "prior" };
  const schema = {
    type: "object",
    examples: [
      [ref, { type: "item_reference" }, { tools: [{ type: "web_search" }] }],
    ],
    properties: { [key]: { type: "string" }, tools: { type: "array" } },
  };
  const fn = { ...local, parameters: schema };
  assert.ok(
    parse({
      tools: [fn],
      input: [additional(space(fn)), output(fn)],
      text: { format: { type: "json_schema", schema } },
    })
  );
  assert.ok(
    parse(
      {
        tools: [
          { type: "function", function: { name: "read", parameters: schema } },
        ],
        response_format: {
          type: "json_schema",
          json_schema: { name: "report", schema },
        },
      },
      "/v1/chat/completions"
    )
  );
  assert.ok(
    parse(
      {
        messages: [assistant(use(ref))],
        tools: [{ name: "read", input_schema: schema }],
        output_config: { format: { type: "json_schema", schema } },
      },
      "/v1/messages"
    )
  );
  for (const fields of [
    ref,
    { input: [{ type: "future", tools: [fn] }] },
    { input: [{ type: "message", metadata: ref }] },
    {
      input: [{ type: "message", content: [{ type: "tool_use", input: ref }] }],
    },
    {
      input: [
        { type: "future", text: { format: { type: "json_schema", schema } } },
      ],
    },
    { tools: [{ type: "custom", parameters: ref }] },
    { tools: [{ ...local, ...ref }] },
    { input: [additional(space({ ...local, ...ref }))] },
    { input: [output(space({ ...local, ...ref }))] },
    { input: [{ ...call, ...ref }] },
    { input: [{ type: "future", parameters: ref, input: ref }] },
    { input: [{ type: "message", content: [{ type: "input_file", ...ref }] }] },
    { text: { format: { type: "json_schema", schema, ...ref } } },
    { tool_choice: { type: "function", ...ref } },
  ]) {
    assert.equal(parse(fields), undefined);
  }
  for (const block of [
    { ...use({}), ...ref },
    { type: "future", input: ref },
    { type: "tool_result", content: [ref] },
    { type: "text", parameters: ref },
  ]) {
    assert.equal(
      parse({ messages: [assistant(block)] }, "/v1/messages"),
      undefined
    );
  }
});
test("client data still counts towards the nesting limit", () => {
  let deep: Schema.Json = "x";
  for (let i = 0; i < 65; i += 1) {
    deep = [deep];
  }
  for (const fields of [
    { metadata: deep },
    { tools: [{ ...local, parameters: { items: deep } }] },
  ]) {
    assert.equal(parse(fields), undefined);
  }
});
