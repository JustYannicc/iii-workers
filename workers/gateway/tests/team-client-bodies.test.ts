import assert from "node:assert/strict";
import { once } from "node:events";

import { test } from "vitest";
import { WebSocket } from "ws";

import { clientFields } from "./team-client-fields.ts";
import { inbox, listen } from "./team-door-fixture.ts";

const codex = {
  model: "alias",
  stream: true,
  input: [{ role: "user", content: "café" }],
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
  client_metadata: { trace: "local" },
};

const codexBody = Buffer.from(
  '{"stream":true,"input":[{"role":"user","content":"café"}],"tools":[' +
    '{"type":"function","name":"read","parameters":{"type":"object"}},' +
    '{"type":"custom","name":"edit"},' +
    '{"type":"namespace","name":"files","tools":[{"type":"function","name":"list","parameters":{"type":"object"}}]}],' +
    '"tool_choice":"auto","parallel_tool_calls":true,"reasoning":{"effort":"high"},' +
    '"include":["reasoning.encrypted_content"],"text":{"verbosity":"low"},"store":false,"model":"canonical"}'
);

test.each([
  { websocket: false, priority: false },
  { websocket: false, priority: true },
  { websocket: true, priority: false },
  { websocket: true, priority: true },
])(
  "Codex generation bytes (WebSocket $websocket, priority $priority)",
  async ({ websocket, priority }) => {
    const d = await listen();
    try {
      const request = {
        ...(websocket && { type: "response.create" }),
        ...(priority && { service_tier: "priority" }),
        ...codex,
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
          body: codexBody,
        },
      ]);
    } finally {
      d.close();
    }
  }
);

const claude = {
  model: "alias",
  messages: [{ role: "user", content: "hello" }],
  system: [{ type: "text", text: "Help" }],
  tools: [
    { name: "read", input_schema: { type: "object" }, defer_loading: true },
  ],
  metadata: { user_id: "local" },
  max_tokens: 1024,
  thinking: { type: "adaptive" },
  output_config: { effort: "medium" },
  stream: true,
};
const keepAll = { edits: [{ type: "clear_thinking_20251015", keep: "all" }] };
const claudeBody = Buffer.from(
  '{"messages":[{"role":"user","content":"hello"}],"system":[{"type":"text","text":"Help"}],' +
    '"tools":[{"name":"read","input_schema":{"type":"object"},"defer_loading":true}],' +
    '"max_tokens":1024,"thinking":{"type":"adaptive"},"output_config":{"effort":"medium"},' +
    '"stream":true,"model":"canonical"}'
);

test.each([
  { name: "keep all", extra: { context_management: keepAll } },
  { name: "no edits", extra: {} },
  {
    name: "other edits",
    extra: {
      context_management: { edits: [{ type: "clear_tool_uses_20250919" }] },
    },
  },
  { name: "fast", extra: { context_management: keepAll, speed: "fast" } },
])("Claude Code generation bytes ($name)", async ({ extra }) => {
  const d = await listen();
  try {
    const request = { ...claude, ...extra };
    assert.deepEqual(
      Object.keys(request).filter((key) => !clientFields.claude.includes(key)),
      []
    );
    const body = JSON.stringify(request);
    const response = await fetch(`${d.http}/v1/messages`, {
      method: "POST",
      headers: d.headers,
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

test("beta query and client tool search still fail before dispatch", async () => {
  const d = await listen();
  try {
    const response = await fetch(`${d.http}/v1/messages?beta=true`, {
      method: "POST",
      headers: d.headers,
      body: JSON.stringify({ ...claude, context_management: keepAll }),
    });
    assert.equal(response.status, 404);
    const ws = new WebSocket(d.ws, { headers: d.headers });
    const frames = inbox(ws);
    await once(ws, "open");
    ws.send(
      JSON.stringify({
        type: "response.create",
        ...codex,
        tools: [...codex.tools, { type: "tool_search", execution: "client" }],
      })
    );
    assert.equal(
      await frames.next(),
      '{"error":{"code":"invalid_request","message":"invalid_request"}}'
    );
    assert.deepEqual(d.turns, []);
  } finally {
    d.close();
  }
});
