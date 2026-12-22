// Contract v3.3 rows 1–8, 13, 14 and the others still closed, at the managed
// worker's socket.
import assert from "node:assert/strict";
import { connect } from "node:net";
import pathsNode from "node:path";

import { AccessExchangeError } from "access/client";
import type { AccessExchange } from "access/client";
import { Effect, Logger, References } from "effect";
import type * as Schema from "effect/Schema";
import { handoverRoutes } from "managed-contract/routes";
import { test } from "vitest";

import { observeAccess } from "../src/team/managed-control.ts";
import { managedRoutes } from "../src/team/managed-http.ts";
import type { AdminRoute, Observed } from "../src/team/managed-http.ts";
import { deviceStartBackstop } from "../src/team/managed-relay.ts";
import { closedControl } from "../src/team/runtime.ts";
import type { DoorOptions } from "../src/team/transport.ts";
import { accepting, directory, open } from "./team-socket-fixture.ts";

const MARKER = "planted-marker-7f3a";
const SESSION = "S".repeat(43);

interface Call {
  readonly path: string;
  readonly body: string;
  readonly session: string | undefined;
}

type Reply = () => Promise<Response>;

type JsonValue = typeof Schema.Json.Type;
const json = (status: number, body: JsonValue) => async () =>
  await Promise.resolve(Response.json(body, { status }));

const door = async (
  reply: Reply = json(200, { ok: true }),
  serving: () => boolean = () => true,
  admin?: ReadonlyMap<string, AdminRoute>
) => {
  const calls: Call[] = [];
  const events: Observed[] = [];
  const exchange: AccessExchange = async (path, body, session) => {
    calls.push({ path, body: Buffer.from(body).toString(), session });
    return await reply();
  };
  const routes = managedRoutes({
    exchange,
    serving,
    ...(admin && { admin }),
    observe: (event) => {
      events.push(event);
    },
  });
  const options: DoorOptions = {
    authorize: async () => await Promise.reject(new Error("not in this test")),
    access: routes.access,
    console: routes.console,
    health: async () => await Promise.resolve(true),
    totalMs: 60_000,
  };
  const path = pathsNode.join(directory(), "worker.sock");
  await open(path, accepting, options);
  return { path, calls, events };
};

interface Raw {
  readonly status: number;
  readonly headers: readonly string[];
  readonly body: string;
  readonly text: string;
}

// Sends bytes exactly as given and reads until the worker closes.
const raw = async (path: string, text: string): Promise<Raw> => {
  const { promise, resolve, reject } = Promise.withResolvers<Raw>();
  const socket = connect({ path });
  const chunks: Buffer[] = [];
  socket.on("data", (chunk: Buffer) => {
    chunks.push(chunk);
  });
  socket.on("error", reject);
  socket.on("close", () => {
    const all = Buffer.concat(chunks).toString();
    const [head = "", body = ""] = all.split("\r\n\r\n", 2);
    const [line = "", ...headers] = head.split("\r\n");
    resolve({
      status: Number(line.split(" ")[1] ?? 0),
      headers: headers.map((header) => header.toLowerCase()),
      body,
      text: all,
    });
  });
  socket.end(text);
  return await promise;
};

const request = (
  target: string,
  body = "{}",
  headers: readonly string[] = [],
  method = "POST"
) =>
  [
    `${method} ${target} HTTP/1.1`,
    "Host: pools",
    "Content-Type: application/json",
    `Content-Length: ${Buffer.byteLength(body)}`,
    ...headers,
    "",
    body,
  ].join("\r\n");

const bearer = `Authorization: Bearer ${SESSION}`;
const rowOf = (number: number) => {
  const row = handoverRoutes[number - 1];
  assert.ok(row);
  return row;
};
const call = async (
  path: string,
  number: number,
  body = "{}",
  headers?: readonly string[]
) => {
  const row = rowOf(number);
  return await raw(
    path,
    request(row.path, body, headers ?? (row.bearer === "none" ? [] : [bearer]))
  );
};

const served = [1, 2, 3, 4, 5, 13, 14];

// Runs independent cases side by side; each opens its own socket connection.
const each = async <T>(
  items: readonly T[],
  run: (item: T) => Promise<void>
) => {
  await Promise.all(items.map(run));
};

const emptyNotFound = async () =>
  await Promise.resolve(
    new Response(null, {
      status: 404,
      headers: { "content-type": "application/json" },
    })
  );

test("rows 1–5, 13 and 14 relay the body once through the bound exchange and pass Access's answer", async () => {
  await each(served, async (number) => {
    const { path, calls, events } = await door(json(200, { value: number }));
    const row = rowOf(number);
    const body = JSON.stringify({ probe: number });
    const answer = await call(path, number, body);
    assert.equal(answer.status, 200, `row ${number}`);
    assert.deepEqual(JSON.parse(answer.body), { value: number });
    assert.ok(answer.headers.includes("connection: close"));
    assert.deepEqual(calls, [
      {
        path: row.path,
        body,
        session: row.bearer === "none" ? undefined : SESSION,
      },
    ]);
    assert.deepEqual(
      events.map(({ row: n, phase }) => [n, phase]),
      [[number, "relayed"]]
    );
  });
});

test("disabled tool uploads return 404 without reaching Access or logging the request", async () => {
  const { path, calls, events } = await door();
  const answer = await call(path, 6, "{}", [bearer]);
  assert.equal(answer.status, 404);
  assert.equal(answer.body, "");
  // Not served whatever its framing: no bearer is still the same 404.
  const unframed = await call(path, 6, "{}", []);
  assert.equal(unframed.status, 404);
  assert.deepEqual(calls, []);
  assert.deepEqual(events, []);
});

test("rows 7–12 and 15 stay closed in this change", async () => {
  const { path, calls } = await door();
  await each([7, 8, 9, 10, 11, 12, 15], async (number) => {
    const answer = await call(path, number);
    assert.equal(answer.status, 404, `row ${number}`);
  });
  assert.deepEqual(calls, []);
});

test("a request target that is not byte for byte a table path is 404 and never relayed", async () => {
  const { path, calls } = await door();
  const targets = [
    "http://localhost/access/v1/device/start",
    "/access/v1/device/start?",
    "/access/v1/device/start?x=1",
    "/access/v1/device/start#x",
    "/access/v1/device/%73tart",
    "//access/v1/device/start",
    "/access/v1/./device/start",
    "/access/v1/device/../device/start",
    "/access/v1/device/start/",
    "/ACCESS/v1/device/start",
  ];
  await each(targets, async (target) => {
    const answer = await raw(path, request(target));
    assert.equal(answer.status, 404, target);
  });
  await each(["GET", "PUT", "OPTIONS", "DELETE", "PATCH"], async (method) => {
    const answer = await raw(
      path,
      request("/access/v1/device/start", "{}", [], method)
    );
    assert.equal(answer.status, 404, method);
    assert.equal(answer.body, "", method);
  });
  const upgrades = ["GET", "POST"].map((method) =>
    [
      `${method} /access/v1/device/start HTTP/1.1`,
      "Host: pools",
      "Connection: Upgrade",
      "Upgrade: websocket",
      "Sec-WebSocket-Version: 13",
      "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==",
      "",
      "",
    ].join("\r\n")
  );
  await each(upgrades, async (text) => {
    const answer = await raw(path, text);
    assert.equal(answer.status, 404);
    assert.equal(answer.body, "");
  });
  assert.deepEqual(calls, []);
});

test("framing refusals are fixed 400s before anything is relayed", async () => {
  const { path, calls } = await door();
  const start = rowOf(1).path;
  const issue = rowOf(3).path;
  const cases: [string, string][] = [
    ["second Authorization", request(issue, "{}", [bearer, bearer])],
    [
      "second Content-Type",
      request(issue, "{}", [bearer, "Content-Type: application/json"]),
    ],
    ["Upgrade", request(start, "{}", ["Upgrade: websocket"])],
    ["Cookie", request(start, "{}", ["Cookie: a=b"])],
    ["Origin", request(start, "{}", ["Origin: https://example.com"])],
    ["Sec-Fetch-Site", request(start, "{}", ["Sec-Fetch-Site: same-origin"])],
    ["X-Api-Key", request(start, "{}", ["X-Api-Key: k"])],
    ["Authorization on row 1", request(start, "{}", [bearer])],
    ["Authorization on row 2", request(rowOf(2).path, "{}", [bearer])],
    ["Authorization on row 13", request(rowOf(13).path, "{}", [bearer])],
    ["Authorization on row 14", request(rowOf(14).path, "{}", [bearer])],
    ["no bearer on row 3", request(issue)],
    [
      "a bearer that is not 43 base64url",
      request(issue, "{}", [`Authorization: Bearer ${SESSION}=`]),
    ],
    ["Basic scheme", request(issue, "{}", [`Authorization: Basic ${SESSION}`])],
    ["a body that is not a JSON object", request(start, "[]")],
    ["a body that is not JSON", request(start, "nope")],
    ["a body with a byte-order mark", request(start, "\uFEFF{}")],
    [
      "Content-Type with a parameter",
      request(start, "{}").replace(
        "Content-Type: application/json",
        "Content-Type: application/json; charset=utf-8"
      ),
    ],
    [
      "chunked",
      [
        `POST ${start} HTTP/1.1`,
        "Host: pools",
        "Content-Type: application/json",
        "Transfer-Encoding: chunked",
        "",
        "2\r\n{}\r\n0\r\n\r\n",
      ].join("\r\n"),
    ],
  ];
  await each(cases, async ([name, text]) => {
    const answer = await raw(path, text);
    assert.equal(answer.status, 400, name);
    assert.ok(
      answer.body === "" || answer.body === '{"error":"invalid_request"}',
      name
    );
  });
  assert.deepEqual(calls, []);
});

test("Node fetch's Sec-Fetch-Mode passes; only Sec-Fetch-Site marks a browser", async () => {
  const { path, calls } = await door();
  const answer = await call(path, 1, "{}", ["Sec-Fetch-Mode: cors"]);
  assert.equal(answer.status, 200);
  assert.equal(calls.length, 1);
});

test("a declared body over the row's limit is 413 before relaying", async () => {
  const { path, calls } = await door();
  await each(served, async (number) => {
    const row = rowOf(number);
    const body = `{"a":"${"x".repeat(row.maxBodyBytes)}"}`;
    const answer = await call(path, number, body);
    assert.equal(answer.status, 413, `row ${number}`);
    assert.equal(answer.body, '{"error":"request_too_large"}');
  });
  assert.deepEqual(calls, []);
});

test("Access's refusals pass only as the row's fixed codes", async () => {
  const expected: [number, number, string][] = [
    [2, 400, "authorization_pending"],
    [2, 400, "slow_down"],
    [2, 400, "expired_token"],
    [3, 401, "access_denied"],
    [4, 429, "too_many_keys"],
    [5, 401, "access_denied"],
    [13, 429, "rate_limited"],
    [14, 400, "access_denied"],
    [14, 400, "expired_token"],
  ];
  await each(expected, async ([number, status, error]) => {
    const { path } = await door(json(status, { error }));
    const answer = await call(path, number);
    assert.equal(answer.status, status, `row ${number} ${error}`);
    assert.equal(answer.body, JSON.stringify({ error }));
  });
});

test("rows 13 and 14 answer 404 when Access has no administrator sign-in", async () => {
  await each([13, 14], async (number) => {
    const { path } = await door(emptyNotFound);
    const answer = await call(path, number);
    assert.equal(answer.status, 404);
    assert.equal(answer.body, "");
  });
});

test("no message from Access or an exception reaches the caller or the record", async () => {
  const replies: [string, Reply, number][] = [
    ["unknown code", json(400, { error: MARKER }), 502],
    ["extra field", json(401, { error: "access_denied", why: MARKER }), 502],
    [
      "code on a row that does not take it",
      json(429, { error: "too_many_keys" }),
      502,
    ],
    ["500 outcome_unknown", json(500, { error: "outcome_unknown" }), 502],
    ["503 with a message", json(503, { error: MARKER }), 502],
    [
      "503 with extra fields",
      json(503, { error: "unavailable", detail: MARKER }),
      502,
    ],
    ["503 with the wrong code", json(503, { error: "access_denied" }), 502],
    ["200 that is not an object", json(200, [MARKER]), 502],
    ["200 over the reply cap", json(200, { pad: MARKER.repeat(2000) }), 502],
    [
      "exchange wrote nothing",
      async () => await Promise.reject(new AccessExchangeError("unavailable")),
      503,
    ],
    [
      "exchange may have written",
      async () =>
        await Promise.reject(new AccessExchangeError("outcome_unknown")),
      502,
    ],
    ["thrown error", async () => await Promise.reject(new Error(MARKER)), 502],
  ];
  await each(replies, async ([name, reply, status]) => {
    const { path, events } = await door(reply);
    const answer = await call(path, 1);
    assert.equal(answer.status, status, name);
    assert.equal(
      answer.body,
      status === 503
        ? '{"error":"managed_unavailable"}'
        : '{"error":"outcome_unknown"}',
      name
    );
    assert.ok(!answer.text.includes(MARKER), name);
    assert.ok(!JSON.stringify(events).includes(MARKER), name);
    assert.deepEqual(Object.keys(events[0] ?? {}).toSorted(), [
      "ms",
      "phase",
      "row",
      "status",
    ]);
  });
});

test("only the exact Access refusal can rule out a relayed write", async () => {
  const refusal = '{"error":"unavailable"}';
  await each(
    [
      [null, "application/json"],
      [refusal, "text/plain"],
      [refusal.slice(0, -1), "application/json"],
      [`${refusal}\n`, "application/json"],
      ['{"error":"outcome_unknown","error":"unavailable"}', "application/json"],
    ] as const,
    async ([body, type]) => {
      const { path, calls } = await door(
        async () =>
          await Promise.resolve(
            new Response(body, {
              status: 503,
              headers: { "content-type": type },
            })
          )
      );
      const answer = await call(path, 4);
      assert.equal(answer.status, 502);
      assert.equal(answer.body, '{"error":"outcome_unknown"}');
      assert.equal(calls.length, 1);
    }
  );
});

test("an exception escaping an administrator write cannot prove a refusal", async () => {
  const reached: string[] = [];
  const fail: AdminRoute = async (req) => {
    reached.push(req.url ?? "");
    return await Promise.reject(new Error(MARKER));
  };
  const cases = [8, 11, 16];
  const reads = [7, 12, 15];
  const { path, events } = await door(
    undefined,
    undefined,
    new Map([...cases, ...reads].map((n) => [rowOf(n).path, fail]))
  );
  await each(cases, async (n) => {
    const answer = await call(path, n);
    assert.equal(answer.status, 502);
    assert.equal(answer.body, '{"error":"outcome_unknown"}');
    assert.ok(!answer.text.includes(MARKER));
  });
  assert.deepEqual(
    reached.toSorted(),
    cases.map((n) => rowOf(n).path).toSorted()
  );
  assert.equal(events.length, cases.length);
  assert.ok(events.every((event) => event.phase === "unknown"));
  assert.ok(!JSON.stringify(events).includes(MARKER));
  await each(reads, async (n) => {
    const answer = await call(path, n);
    assert.equal(answer.status, 503);
    assert.equal(answer.body, '{"error":"managed_unavailable"}');
  });
});

test("the worker answers one request per socket; a pipelined second is never handled", async () => {
  const { path, calls } = await door();
  const first = request(rowOf(1).path);
  const second = request(rowOf(3).path, "{}", [bearer]);
  const answer = await raw(path, first + second);
  assert.equal(answer.status, 200);
  assert.equal(answer.text.split("HTTP/1.1 ").length - 1, 1);
  assert.deepEqual(
    calls.map((item) => item.path),
    [rowOf(1).path]
  );
  // A 404 closes the connection too.
  const missing = await raw(path, request("/access/v1/nope") + first);
  assert.equal(missing.status, 404);
  assert.equal(missing.text.split("HTTP/1.1 ").length - 1, 1);
  assert.equal(calls.length, 1);
});

test("row 1's backstop admits 120 starts a minute across all peers", () => {
  let now = 0;
  const admit = deviceStartBackstop(() => now);
  for (let index = 0; index < 120; index += 1) {
    assert.equal(admit(), true);
  }
  assert.equal(admit(), false);
  now = 60_001;
  assert.equal(admit(), true);
});

test("row 1 over the backstop answers 429 without reaching Access", async () => {
  const calls: string[] = [];
  const { access: handler } = managedRoutes({
    exchange: async (path) => {
      calls.push(path);
      return await json(200, {})();
    },
    serving: () => true,
    now: () => 0,
  });
  const options: DoorOptions = {
    authorize: async () => await Promise.reject(new Error("not in this test")),
    access: handler,
    console: closedControl,
    health: async () => await Promise.resolve(true),
    totalMs: 60_000,
  };
  const path = pathsNode.join(directory(), "worker.sock");
  await open(path, accepting, options);
  const answers = await Promise.all(
    Array.from({ length: 121 }, async () => await call(path, 1))
  );
  const limited = answers.filter((answer) => answer.status === 429);
  assert.equal(limited.length, 1);
  assert.equal(limited[0]?.body, '{"error":"rate_limited"}');
  assert.equal(calls.length, 120);
});

test("the worker's record of a request is its row, status, duration and phase, and nothing of the caller's", async () => {
  const logs: string[] = [];
  await Effect.runPromise(
    Effect.gen(function* record() {
      const observe = observeAccess(yield* References.CurrentLoggers);
      observe({ row: 3, status: 401, ms: 12, phase: "refused" });
    }).pipe(
      Effect.annotateLogs({ caller: MARKER }),
      Effect.withLogSpan(MARKER),
      Effect.provide(
        Logger.layer([
          Logger.make(({ message, fiber }) => {
            logs.push(
              JSON.stringify([
                message,
                fiber.getRef(References.CurrentLogAnnotations),
                fiber.getRef(References.CurrentLogSpans),
              ])
            );
          }),
        ])
      )
    )
  );
  assert.deepEqual(logs, [
    JSON.stringify([
      ["managed_access"],
      { row: 3, status: 401, ms: 12, phase: "refused" },
      [],
    ]),
  ]);
});

test("Access's bare 429 at its pending-grant cap reaches the caller as row 1's rate limit", async () => {
  const { path } = await door(json(429, { error: "access_denied" }));
  const answer = await call(path, 1);
  assert.equal(answer.status, 429);
  assert.equal(answer.body, '{"error":"rate_limited"}');
  assert.ok(answer.headers.includes("retry-after: 1"));
});

test("Access's own 503 on row 14 is 503, and a 404 on a row that does not take it is 502", async () => {
  const unavailableNow = await door(json(503, { error: "unavailable" }));
  const complete = await call(unavailableNow.path, 14);
  assert.equal(complete.status, 503);
  assert.equal(complete.body, '{"error":"managed_unavailable"}');
  const missing = await door(emptyNotFound);
  const issue = await call(missing.path, 3);
  assert.equal(issue.status, 502);
  assert.equal(issue.body, '{"error":"outcome_unknown"}');
});

test("a draining or stopped worker relays no identity request", async () => {
  const { path, calls, events } = await door(json(200, {}), () => false);
  const answers = await Promise.all(
    served.map(async (number) => await call(path, number))
  );
  for (const answer of answers) {
    assert.equal(answer.status, 503);
    assert.equal(answer.body, '{"error":"managed_unavailable"}');
  }
  assert.deepEqual(calls, []);
  assert.ok(events.every((event) => event.phase === "unavailable"));
});
