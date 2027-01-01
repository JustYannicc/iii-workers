import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, request } from "node:http";
import type {
  IncomingMessage,
  OutgoingHttpHeaders,
  ServerResponse,
} from "node:http";
import { gzipSync } from "node:zlib";

import { test } from "vitest";

import { modelLists } from "../src/model-list.ts";
import { relayHttp } from "../src/relay.ts";
import type { TurnFacts } from "../src/turn-contract.ts";
import { framingOf } from "../src/upstream-request.ts";
import { listen, responseOf, until } from "./relay-fixtures.ts";

const KEY = "client-key-that-must-not-leak";
const JSON_TYPE = { "content-type": "application/json; charset=utf-8" };
const ANTHROPIC = { "anthropic-version": "2023-06-01", "x-api-key": KEY };

/** Rows as the proxy writes them, and what must survive an edit: spacing, order, a long number. */
const OPUS =
  '{"created_at":"2026-01-01T00:00:00Z","id":"claude-opus-9","max_tokens":128000,"new_field":12345678901234567890,"note":"a } and a \\"]\\" in text","nested":{"data":[{"id":"claude-opus-9"}]},"owned_by":"anthropic"}';
const SONNET =
  '{ "id": "claude-sonnet-9", "owned_by": "anthropic", "type": "model" }';
const HAIKU = '{"id":"claude-haiku-9","owned_by":"anthropic","type":"model"}';
/** Other vendors' models: the proxy gives those of an OpenAI-compatible provider default levels. */
const OTHERS = [
  '{"id":"claude-alias-9","owned_by":"some-provider"}',
  '{"id":"claude-no-owner-9"}',
];
const STATED =
  '{"id":"claude-stated-9","owned_by":"anthropic","capabilities":{"effort":{"supported":false}}}';
const listOf = (...rows: string[]) =>
  `{"data":[${rows.join(", ")}],"first_id":"claude-opus-9","has_more":false,"last_id":"x","meta":[{"id":"claude-opus-9"}]}`;
const LIST = listOf(OPUS, SONNET, HAIKU, STATED, ...OTHERS);

/** The same models in the proxy's Grok format, the one that states each model's levels. */
const LEVELS = JSON.stringify({
  data: [
    {
      id: "claude-opus-9",
      reasoning_efforts: ["low", "medium", "high", "xhigh", "max"].map(
        (value) => ({ value })
      ),
    },
    {
      id: "claude-sonnet-9",
      reasoning_efforts: [
        { value: "none" },
        { value: "low" },
        { value: "high" },
      ],
    },
    { id: "claude-haiku-9" },
    { id: "claude-stated-9", reasoning_efforts: [{ value: "low" }] },
    { id: "claude-alias-9", reasoning_efforts: [{ value: "low" }] },
    { id: "claude-no-owner-9", reasoning_efforts: [{ value: "low" }] },
    { id: "claude-not-in-the-list-9", reasoning_efforts: [{ value: "low" }] },
  ],
  object: "list",
});

const effortsOf = (levels: readonly string[]) => {
  const effort = ["low", "medium", "high", "xhigh", "max"].map(
    (level) => `"${level}":{"supported":${levels.includes(level)}}`
  );
  return `"effort":{"supported":true,${effort.join(",")}},"thinking":{"supported":true,"types":{"adaptive":{"supported":true}}}`;
};
const PICTURES = '"image_input":{"supported":true}';
const withCapabilities = (row: string, ...fields: string[]) =>
  `${row.slice(0, -1)},"capabilities":{${fields.join(",")}}}`;
const withLevels = (row: string, levels: readonly string[]) =>
  withCapabilities(row, effortsOf(levels), PICTURES);
/** What a list says when the proxy tells no levels. */
const WITHOUT_LEVELS = listOf(
  withCapabilities(OPUS, PICTURES),
  withCapabilities(SONNET, PICTURES),
  withCapabilities(HAIKU, PICTURES),
  STATED,
  ...OTHERS
);
const EDITED = listOf(
  withLevels(OPUS, ["low", "medium", "high", "xhigh", "max"]),
  withLevels(SONNET, ["low", "high"]),
  withCapabilities(HAIKU, PICTURES),
  STATED,
  ...OTHERS
);

type Answer = (req: IncomingMessage, res: ServerResponse) => void;
const answerWith =
  (body: string | Buffer, headers: OutgoingHttpHeaders = {}, status = 200) =>
  (_req: IncomingMessage, res: ServerResponse) => {
    res.writeHead(status, {
      ...JSON_TYPE,
      "content-length": Buffer.byteLength(body),
      etag: '"as-sent"',
      "x-kept": "yes",
      ...headers,
    });
    res.end(body);
  };

const asksForLevels = (req: IncomingMessage) =>
  (req.headers["user-agent"] ?? "").includes("grok-shell");

/** A stand-in proxy with a front door before it: `list` answers callers, `levels` the door. */
const setUp = async (list: Answer, levels: Answer = answerWith(LEVELS)) => {
  let clock = 0;
  const facts: TurnFacts[] = [];
  const reads: IncomingMessage[] = [];
  const answers = { levels, list };
  const proxy = createServer((req, res) => {
    if (asksForLevels(req)) {
      reads.push(req);
      answers.levels(req, res);
      return;
    }
    answers.list(req, res);
  });
  const target = {
    connectMs: 2000,
    idleMs: 10_000,
    instance: "main",
    totalMs: 60_000,
    url: new URL(`http://127.0.0.1:${await listen(proxy)}`),
  };
  const lists = modelLists({
    keepMs: 60_000,
    now: () => clock,
    readMs: 500,
    retryMs: 10_000,
  });
  const door = createServer((req, res) => {
    relayHttp(
      req,
      res,
      target,
      framingOf(req),
      (turn) => {
        facts.push(turn);
      },
      undefined,
      lists
    );
  });
  const port = await listen(door);
  const ask = async (
    headers: OutgoingHttpHeaders = ANTHROPIC,
    path = "/v1/models?limit=1000"
  ) => {
    const req = request({ headers, host: "127.0.0.1", path, port });
    req.end();
    const res = await responseOf(req);
    const chunks: Buffer[] = [];
    res.on("data", (chunk: Buffer) => {
      chunks.push(chunk);
    });
    await once(res, "end");
    return {
      body: Buffer.concat(chunks),
      headers: res.headers,
      status: res.statusCode,
    };
  };
  return {
    answers,
    ask,
    close: () => {
      for (const server of [door, proxy]) {
        server.closeAllConnections();
        server.close();
      }
    },
    facts,
    pass: (ms: number) => {
      clock += ms;
    },
    port,
    reads,
  };
};

test("an Anthropic model list states pictures and the effort levels the proxy knows, and nothing else in it changes", async () => {
  const { ask, close, facts, reads } = await setUp(answerWith(LIST));
  try {
    const answer = await ask();
    assert.equal(answer.body.toString(), EDITED);
    assert.equal(answer.status, 200);
    assert.equal(
      answer.headers["content-length"],
      String(Buffer.byteLength(EDITED))
    );
    assert.equal(answer.headers.etag, undefined);
    assert.equal(answer.headers["content-type"], JSON_TYPE["content-type"]);
    assert.equal(answer.headers["x-kept"], "yes");
    // The door asked with the caller's own key, for a list it can read.
    assert.equal(reads.length, 1);
    assert.equal(reads[0]?.url, "/v1/models");
    assert.equal(reads[0]?.headers["x-api-key"], KEY);
    assert.equal(reads[0]?.headers["accept-encoding"], "identity");
    await until("the turn's facts", () => facts.length === 1);
    assert.equal(facts[0]?.outcome, "completed");
    assert.equal(JSON.stringify(facts).includes(KEY), false);
  } finally {
    close();
  }
});

test("Claude Code's user agent alone gets the Anthropic list, with its bearer key", async () => {
  const { ask, close, reads } = await setUp(answerWith(LIST));
  try {
    const answer = await ask({
      authorization: `Bearer ${KEY}`,
      "user-agent": "claude-cli/9.0.0 (external)",
    });
    assert.equal(answer.body.toString(), EDITED);
    assert.equal(reads[0]?.headers.authorization, `Bearer ${KEY}`);
  } finally {
    close();
  }
});

const OPENAI_LIST = '{"object":"list","data":[{"id":"claude-opus-9"}]}';
const BIG = listOf(
  `{"id":"claude-opus-9","owned_by":"anthropic","pad":"${"x".repeat(1_100_000)}"}`
);
test.each<{
  what: string;
  list?: Answer;
  sent: string | Buffer;
  headers?: OutgoingHttpHeaders;
  path?: string;
}>([
  {
    headers: { authorization: `Bearer ${KEY}` },
    sent: LIST,
    what: "a list asked for in OpenAI's format",
  },
  {
    path: "/v1/models?client_version=1.0.0",
    sent: LIST,
    what: "the Codex client's list",
  },
  {
    headers: { ...ANTHROPIC, "user-agent": "xai-grok-shell/1" },
    sent: LEVELS,
    what: "the Grok client's list",
  },
  {
    path: "/v1/models/claude-opus-9",
    sent: LIST,
    what: "a path below the list",
  },
  { path: "/v1beta/models", sent: LIST, what: "another list" },
  { sent: OPENAI_LIST, what: "an answer in OpenAI's format" },
  { sent: "not json", what: "a body that is no JSON" },
  { sent: '{"has_more":false,"data":["a"]}', what: "a list of no objects" },
  {
    sent: `{"data":[${OPUS}],"has_more":false,"data":[${SONNET}]}`,
    what: "a list named twice",
  },
  { sent: listOf(STATED), what: "a list that states everything itself" },
  { sent: listOf(...OTHERS), what: "a list of other vendors' models" },
  { sent: listOf(), what: "an empty list" },
  { sent: BIG, what: "a list larger than the door holds" },
  {
    headers: { "anthropic-version": "2023-06-01" },
    sent: LIST,
    what: "a caller without a key",
  },
  {
    list: answerWith(LIST, { "content-type": "text/plain" }),
    sent: LIST,
    what: "an answer not labelled JSON",
  },
  {
    list: answerWith(gzipSync(LIST), { "content-encoding": "gzip" }),
    sent: gzipSync(LIST),
    what: "a compressed answer",
  },
  {
    list: answerWith('{"error":"no"}', {}, 401),
    sent: '{"error":"no"}',
    what: "a refusal",
  },
])("$what passes through as it is", async ({ headers, list, path, sent }) => {
  const { ask, close, reads } = await setUp(
    list ?? answerWith(sent),
    answerWith(LEVELS)
  );
  try {
    const answer = await ask(headers, path);
    assert.deepEqual(answer.body, Buffer.from(sent));
    assert.equal(answer.headers.etag, '"as-sent"');
    assert.equal(
      answer.headers["content-length"],
      String(Buffer.byteLength(sent))
    );
    // Only the Grok client's own request may look like the door's read.
    assert.equal(reads.length, sent === LEVELS ? 1 : 0);
  } finally {
    close();
  }
});

/** Node's client reports this as neither an answer nor an error. */
const switchProtocols: Answer = (_req, res) => {
  res.socket?.write(
    "HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: other\r\n\r\n"
  );
};

test.each<{ what: string; levels: Answer }>([
  { levels: answerWith(LEVELS, {}, 500), what: "fails" },
  { levels: answerWith(LEVELS, {}, 302), what: "redirects" },
  { levels: answerWith("{"), what: "is no JSON" },
  { levels: answerWith('{"data":{}}'), what: "has another shape" },
  { levels: answerWith(OPENAI_LIST), what: "states no levels" },
  {
    levels: answerWith(`${LEVELS}${" ".repeat(1_100_000)}`),
    what: "is too large",
  },
  {
    levels: (_req, res) => {
      res.destroy();
    },
    what: "is closed without an answer",
  },
  {
    levels: (_req, res) => {
      res.writeHead(200, JSON_TYPE);
      res.write(LEVELS.slice(0, 40), () => {
        res.destroy();
      });
    },
    what: "breaks off",
  },
  { levels: switchProtocols, what: "switches protocols" },
  {
    levels: (_req, res) => {
      res.writeHead(200, JSON_TYPE);
      res.write("{");
    },
    what: "never ends",
  },
])(
  "the list still says that Claude takes pictures when the read of the levels $what",
  async ({ levels }) => {
    const { ask, close, facts } = await setUp(answerWith(LIST), levels);
    try {
      const answer = await ask();
      assert.equal(answer.body.toString(), WITHOUT_LEVELS);
      assert.equal(answer.status, 200);
      assert.equal(answer.headers.etag, undefined);
      await until("the turn's facts", () => facts.length === 1);
      assert.equal(facts[0]?.outcome, "completed");
    } finally {
      close();
    }
  }
);

test.each([
  ["claude-opus-5-6", true],
  ["claude-haiku-4-5-20251001", true],
  ["claude-opus-4-20250514", true],
  ["claude-of-a-new-line-6", true],
  ["claude-30-later", true],
  ["claude-3-7-sonnet-20250219", false],
  ["claude-3-5-haiku-20241022", false],
  ["claude-2.1", false],
  ["claude-v1", false],
  ["claude-instant-1.2", false],
] as const)("%s is said to take pictures: %s", async (id, isSaid) => {
  const row = JSON.stringify({ id, owned_by: "anthropic" });
  const { ask, close } = await setUp(answerWith(listOf(row)));
  try {
    const answer = await ask();
    assert.equal(
      answer.body.toString(),
      listOf(isSaid ? withCapabilities(row, PICTURES) : row)
    );
  } finally {
    close();
  }
});

test("levels are read once for a key and a list, again after a minute or a change, and never for another key", async () => {
  const { answers, ask, close, pass, reads } = await setUp(answerWith(LIST));
  try {
    await Promise.all([ask(), ask()]);
    await ask();
    assert.equal(reads.length, 1);

    // Another key gets nothing the first one's read found.
    answers.levels = answerWith(OPENAI_LIST);
    const other = await ask({ ...ANTHROPIC, "x-api-key": "another-key" });
    assert.equal(other.body.toString(), WITHOUT_LEVELS);
    assert.equal(reads.length, 2);
    assert.equal(reads[1]?.headers["x-api-key"], "another-key");

    // A model that has just appeared is not left without levels for the rest of the minute.
    answers.levels = answerWith(LEVELS);
    answers.list = answerWith(listOf(SONNET));
    const changed = await ask();
    assert.equal(
      changed.body.toString(),
      listOf(withLevels(SONNET, ["low", "high"]))
    );
    assert.equal(reads.length, 3);

    pass(60_000);
    await ask();
    assert.equal(reads.length, 4);
  } finally {
    close();
  }
});

test.each<{ what: string; levels: Answer }>([
  { levels: answerWith("", {}, 503), what: "failed" },
  { levels: switchProtocols, what: "switched protocols" },
])(
  "a read that $what is not tried again at once and holds nobody up, then heals",
  async ({ levels }) => {
    const { answers, ask, close, pass, reads } = await setUp(
      answerWith(LIST),
      levels
    );
    try {
      await ask();
      answers.levels = answerWith(LEVELS);
      const soon = await ask();
      assert.equal(soon.body.toString(), WITHOUT_LEVELS);
      assert.equal(reads.length, 1);
      pass(10_000);
      const later = await ask();
      assert.equal(later.body.toString(), EDITED);
      assert.equal(reads.length, 2);
    } finally {
      close();
    }
  }
);

test("a list the proxy breaks off is broken off for the caller too, with what had arrived", async () => {
  const { close, facts, port, reads } = await setUp((_req, res) => {
    res.writeHead(200, { ...JSON_TYPE, "content-length": LIST.length });
    res.write(LIST.slice(0, 40), () => {
      res.destroy();
    });
  });
  try {
    const req = request({
      headers: ANTHROPIC,
      host: "127.0.0.1",
      path: "/v1/models",
      port,
    });
    req.end();
    const res = await responseOf(req);
    assert.equal(res.statusCode, 200);
    let received = "";
    res.on("data", (chunk: Buffer) => {
      received += chunk.toString();
    });
    await assert.rejects(once(res, "end"));
    assert.equal(received, LIST.slice(0, 40));
    await until("the turn's facts", () => facts.length === 1);
    assert.equal(facts[0]?.outcome, "upstream-failed");
    assert.equal(reads.length, 0);
  } finally {
    close();
  }
});
