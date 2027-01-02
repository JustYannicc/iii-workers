import assert from "node:assert/strict";
import type { ServerResponse } from "node:http";
import { brotliCompressSync, gzipSync } from "node:zlib";

import { memoryState } from "iii-effect";
import { test } from "vitest";

import { identity, key, withDoor } from "./cap-door-fixture.ts";
import { bearer, KEYS, raw } from "./limits-door-fixture.ts";
import type { Answer } from "./limits-door-fixture.ts";

const path = "/v1/models";
const headers = bearer(key);
const cap = {
  ...identity,
  requests: 0,
  models: ["example", "claude-example", "absent"],
} as const;
const openRow = {
  id: "example",
  object: "model",
  owned_by: "openai",
  display_name: "Example Model",
  description: "Pairs with other.",
  new_field: { modes: [1, null, "a"] },
};
const list = {
  object: "list",
  data: [
    { id: "EXAMPLE" },
    openRow,
    { id: "example(high)" },
    { id: "other" },
    { id: null },
    {},
    7,
  ],
  default: "other",
};
const proxyHeaders = {
  "content-type": "application/json",
  "x-cpa-trace-id": "account",
  "x-cpa-count": "7",
  "x-ratelimit-remaining": "4",
  "retry-after": "43",
  "set-cookie": "account=7",
  etag: "account",
};
const answer = (
  res: ServerResponse,
  body: string | Buffer,
  encoding = "identity",
  status = 200
) => {
  res.writeHead(status, "account", {
    ...proxyHeaders,
    "content-length": Buffer.byteLength(body),
    "content-encoding": encoding,
  });
  res.end(body);
};

const expectPrivate = (result: Answer, status = 200) => {
  assert.equal(result.status, status);
  assert.equal(result.headers["content-type"], "application/json");
  assert.equal(result.headers["cache-control"], "no-store");
  assert.equal(
    Number(result.headers["content-length"]),
    Buffer.byteLength(result.text)
  );
  assert.deepEqual(Object.keys(result.headers).toSorted(), [
    "cache-control",
    "connection",
    "content-length",
    "content-type",
    "date",
  ]);
  assert.doesNotMatch(result.text, /account|EXAMPLE|absent|example\(high\)/u);
};

test("the list spends no request and stays open after the last turn, with no turn of its own", async () => {
  const events = await withDoor(
    memoryState(),
    async (port, _events, reached) => {
      const read = async () => {
        const result = await raw(port, path, headers);
        expectPrivate(result);
        assert.deepEqual(JSON.parse(result.text), {
          object: "list",
          data: [openRow],
        });
      };
      const post = async () =>
        await raw(port, "/v1/messages", headers, "POST", '{"model":"example"}');
      await read();
      const turn = await post();
      assert.equal(turn.status, 200);
      const refused = await post();
      assert.equal(refused.status, 429);
      await read();
      assert.deepEqual(reached, ["GET", "POST", "GET"]);
    },
    [{ ...cap, requests: 1 }],
    (req, res) => {
      answer(
        res,
        req.method === "POST"
          ? '{"model":"example","usage":{"input_tokens":1,"output_tokens":1}}'
          : JSON.stringify(list)
      );
    }
  );
  assert.equal(events.length, 1);
});

test("Codex keeps the full client configuration and only offers permitted models", async () => {
  const url = `${path}?client_version=1`;
  const kept = {
    slug: "example",
    display_name: "Example",
    visibility: "new-visibility",
    upgrade: { model: "claude-example", migration_markdown: "Try this one." },
    availability_nux: { message: "Try Claude Example." },
    auto_review_model_override: "claude-example",
    description: "A description of other.",
    base_instructions: "Use other for comparison.",
    model_messages: { instructions_template: "Try other." },
    shell_type: "future-shell",
    default_reasoning_level: "future",
    supported_reasoning_levels: [
      { effort: "future", description: "New level" },
    ],
    service_tiers: [{ id: "fast", name: "Fast" }],
    more_settings: { tools: [{ enabled: true }] },
  };
  const image = {
    slug: "claude-example",
    display_name: "Claude Example Image",
    visibility: "list",
    upgrade: { model: "other" },
    availability_nux: { message: "Try Other Model today." },
    auto_review_model_override: "other",
    context_window: 100,
  };
  const sent = JSON.stringify({
    models: [
      { slug: "other", display_name: "Other Model" },
      kept,
      image,
      { slug: 42 },
      { display_name: "example" },
    ],
    extra: ["other"],
  });
  const turns = await withDoor(
    memoryState(),
    async (port) => {
      const result = await raw(port, url, [
        ...headers,
        "Accept-Encoding: gzip",
      ]);
      expectPrivate(result);
      assert.deepEqual(JSON.parse(result.text), {
        models: [
          kept,
          {
            ...image,
            visibility: "hide",
            upgrade: null,
            availability_nux: null,
            auto_review_model_override: null,
          },
        ],
      });
    },
    [cap],
    (req, res) => {
      assert.equal(req.url, url);
      assert.equal(req.headers["accept-encoding"], "gzip");
      answer(res, gzipSync(sent), "gzip");
    }
  );
  assert.deepEqual(turns, []);
});

test("Grok shell keeps its own fields and unknown efforts even with a client version", async () => {
  const kept = {
    id: "example",
    model: "example",
    name: "Example Model",
    api_backend: "new-backend",
    reasoning_efforts: [{ value: "future", hint: "Try this" }],
    new_field: ["one", "two"],
  };
  const url = `${path}?client_version=2`;
  await withDoor(
    memoryState(),
    async (port) => {
      const result = await raw(port, url, [
        ...headers,
        "User-Agent: grok-shell/1",
        "Accept-Encoding: br",
      ]);
      expectPrivate(result);
      assert.deepEqual(JSON.parse(result.text), {
        object: "list",
        data: [kept],
      });
    },
    [cap],
    (req, res) => {
      assert.equal(req.url, url);
      assert.equal(req.headers["user-agent"], "grok-shell/1");
      const data = [kept, { id: "other" }];
      answer(
        res,
        brotliCompressSync(JSON.stringify({ object: "list", data })),
        "br"
      );
    }
  );
});

test("Anthropic uses the real ID behind a reversed alias and rebuilds the page around permitted rows", async () => {
  const url = `${path}?limit=1000`;
  const version = "2023-06-01";
  const native = {
    id: "claude-ready",
    display_name: "Ready",
    owned_by: "anthropic",
    capabilities: { future: { supported: true } },
    future_field: [null, "unknown"],
  };
  const alias = {
    id: "claude-fable-5-dd-elpmaxe",
    display_name: "Another Vendor",
    capabilities: { future: { supported: true } },
    new_field: [1, false],
  };
  await withDoor(
    memoryState(),
    async (port) => {
      const result = await raw(port, url, [
        ...headers,
        `anthropic-version: ${version}`,
      ]);
      expectPrivate(result);
      assert.doesNotMatch(result.text, /claude-fable-5-dd-/u);
      assert.deepEqual(JSON.parse(result.text), {
        first_id: "example",
        last_id: "claude-example",
        has_more: false,
        data: [
          { ...alias, id: "example" },
          native,
          {
            id: "claude-example",
            owned_by: "anthropic",
            capabilities: {
              image_input: { supported: true },
              effort: {
                supported: true,
                low: { supported: false },
                medium: { supported: false },
                high: { supported: true },
                xhigh: { supported: false },
                max: { supported: false },
              },
              thinking: {
                supported: true,
                types: { adaptive: { supported: true } },
              },
            },
          },
        ],
      });
    },
    [{ ...cap, models: [...cap.models, "claude-ready"] }],
    (req, res) => {
      if (req.headers["user-agent"]?.includes("grok-shell") === true) {
        answer(
          res,
          JSON.stringify({
            data: [
              { id: "claude-example", reasoning_efforts: [{ value: "high" }] },
            ],
          })
        );
        return;
      }
      assert.equal(req.url, url);
      assert.equal(req.headers["anthropic-version"], version);
      const data = [
        { id: "claude-fable-5-dd-rehto", display_name: "example" },
        alias,
        native,
        { id: "claude-example", owned_by: "anthropic" },
        { id: "other" },
      ];
      answer(
        res,
        gzipSync(
          JSON.stringify({
            data,
            has_more: true,
            first_id: "other",
            last_id: "other",
          })
        ),
        "gzip"
      );
    }
  );
});

test("an alias alone never grants access and an empty page has no cursor", async () => {
  const alias = "claude-fable-5-dd-rehto";
  await withDoor(
    memoryState(),
    async (port) => {
      const result = await raw(port, path, [
        ...headers,
        "anthropic-version: 2023-06-01",
      ]);
      expectPrivate(result);
      assert.deepEqual(JSON.parse(result.text), {
        data: [],
        first_id: "",
        last_id: "",
        has_more: false,
      });
    },
    [{ ...cap, models: [alias] }],
    (_req, res) => {
      answer(
        res,
        JSON.stringify({
          data: [{ id: alias }],
          first_id: alias,
          last_id: alias,
          has_more: true,
        })
      );
    }
  );
});

test.each([
  ["bad JSON", "{other", "identity", 200],
  ["unknown list", '{"models":[]}', "identity", 200],
  ["wrong collection", '{"data":{}}', "identity", 200],
  ["duplicate ID", '{"data":[{"id":"other","id":"example"}]}', "identity", 200],
  ["unknown encoding", JSON.stringify(list), "unknown", 200],
  ["broken gzip", "other", "gzip", 200],
  ["proxy error", "account", "identity", 429],
  [
    "too large",
    " ".repeat(1024 * 1024) + JSON.stringify(list),
    "identity",
    200,
  ],
  [
    "too large unpacked",
    gzipSync(" ".repeat(1024 * 1024) + JSON.stringify(list)),
    "gzip",
    200,
  ],
] as const)(
  "a %s answer gives no hint of the original list",
  async (_case, body, encoding, status) => {
    await withDoor(
      memoryState(),
      async (port) => {
        const result = await raw(port, path, headers);
        expectPrivate(result, 502);
        assert.deepEqual(JSON.parse(result.text), {
          error: "The gateway could not read the model list.",
        });
      },
      [cap],
      (_req, res) => {
        answer(res, body, encoding, status);
      }
    );
  }
);

test("a proxy that breaks off mid-list leaves no partial rows", async () => {
  await withDoor(
    memoryState(),
    async (port) => {
      expectPrivate(await raw(port, path, headers), 502);
    },
    [cap],
    (_req, res) => {
      res.writeHead(200, proxyHeaders);
      res.write('{"data":[{"id":"other"}', () => {
        res.destroy();
      });
    }
  );
});

test("other model reads stay closed even on the endpoint list, and an uncapped list stays untouched", async () => {
  const endpoints = ["/v1beta/models", "/v1/models/example"] as const;
  const body = JSON.stringify(list);
  await withDoor(
    memoryState(),
    async (port, _events, reached) => {
      const replies = await Promise.all(
        endpoints.map(async (url) => await raw(port, url, headers))
      );
      assert.deepEqual(
        replies.map(({ status }) => status),
        [403, 403]
      );
      assert.deepEqual(reached, []);
      const result = await raw(port, path, bearer(KEYS.wide));
      assert.equal(result.status, 200);
      assert.equal(result.text, body);
      assert.equal(result.headers["x-cpa-trace-id"], "account");
      assert.equal(result.headers["x-ratelimit-remaining"], "4");
    },
    [{ ...cap, endpoints }],
    (_req, res) => {
      answer(res, body);
    }
  );
});
