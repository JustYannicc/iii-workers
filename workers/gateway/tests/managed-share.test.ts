// The Gateway's own share of the queue: what is beyond it never reaches the
// writer, and the writer hears how many that were.
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, request } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";

import { onTestFinished, test, vi } from "vitest";
import { WebSocket } from "ws";

import { queueShare } from "../src/queue-share.ts";
import { teamDoor } from "../src/team/transport.ts";
import { fixture } from "./managed-fixture.ts";

const alone = 75;
const init = (key: string, headers = {}) => ({
  method: "POST",
  headers: {
    authorization: `Bearer ${key}`,
    "content-type": "application/json",
    ...headers,
  },
  body: '{"model":"alias"}',
});

const unused = async () => {
  await Promise.reject(new Error("not used here"));
};

// A writer that answers when the test says so.
const holding = async (decides = false) => {
  const seen: { req: IncomingMessage; res: ServerResponse }[] = [];
  const awaited = new Map<number, PromiseWithResolvers<undefined>>();
  const gate = await fixture(
    createServer((req, res) => {
      req.resume();
      if (decides) {
        res.writeProcessing();
      }
      seen.push({ req, res });
      awaited.get(seen.length)?.resolve(undefined);
    })
  );
  // Sends one more, and waits until the writer has it.
  const reach = async (key: string) => {
    const one = Promise.withResolvers<undefined>();
    awaited.set(seen.length + 1, one);
    const answer = gate.get("/v1/responses", init(key));
    await one.promise;
    return { answer };
  };
  const fill = async (key: string, count: number) => {
    const all = Promise.withResolvers<undefined>();
    awaited.set(seen.length + count, all);
    const sent = Array.from(
      { length: count },
      async () => await gate.get("/v1/responses", init(key))
    );
    await all.promise;
    return sent;
  };
  const answerAll = () => {
    for (const { res } of seen) {
      res.end("{}");
    }
  };
  return { answerAll, fill, gate, reach, seen };
};

test("beyond the share nothing connects to the writer", async () => {
  const { answerAll, fill, gate, reach, seen } = await holding();
  const sent = await fill("a", alone);
  const refused = await Promise.all(
    [1, 2, 3].map(async () => await gate.get("/v1/responses", init("a")))
  );
  for (const answer of refused) {
    assert.equal(answer.status, 429);
    assert.equal(answer.headers.get("retry-after"), "5");
  }
  const [first] = refused;
  assert.match((await first?.text()) ?? "", /"code":"rate_limited"/u);
  assert.equal(gate.attempts, alone);
  // Somebody else is let in, and hears nothing of it.
  const other = await reach("b");
  assert.equal(seen[alone]?.req.headers["x-pool-refused"], undefined);
  answerAll();
  await Promise.all([...sent, other.answer]);
});

interface Answered {
  status: number | undefined;
}

/** Begins a request and leaves its content open. Undefined until it is answered. */
const begin = (port: number, key: string, headers = {}) => {
  const answer: Answered = { status: undefined };
  const sending = request({
    port,
    host: "127.0.0.1",
    method: "POST",
    path: "/v1/responses",
    agent: false,
    headers: { ...init(key).headers, ...headers },
  });
  sending.on("response", (res) => {
    answer.status = res.statusCode;
    res.resume();
  });
  sending.on("error", () => {});
  onTestFinished(() => {
    sending.destroy();
  });
  return { answer, sending };
};

test("a caller who asks before sending the content gets no more places for that", async () => {
  const { gate } = await holding();
  const sent = Array.from({ length: 2 * alone }, () => {
    const { answer, sending } = begin(gate.port, "a", {
      expect: "100-continue",
    });
    sending.end('{"model":"alias"}');
    return answer;
  });
  await vi.waitFor(() => {
    assert.equal(sent.filter(({ status }) => status === 429).length, alone);
  });
  assert.equal(gate.attempts, alone);
});

test("content that arrives slowly takes no place from others for long", async () => {
  const { gate, seen } = await holding();
  for (let n = 0; n < alone; n += 1) {
    begin(gate.port, "a").sending.write("{");
  }
  await vi.waitFor(() => {
    assert.equal(seen.length, alone);
  });
  // Nobody of them waits for an account yet, so there is room again.
  await vi.waitFor(
    () => {
      const { answer, sending } = begin(gate.port, "a");
      sending.write("{");
      assert.equal(answer.status, undefined);
      assert.ok(gate.attempts > alone);
    },
    { interval: 100, timeout: 5000 }
  );
});

test("the count of one key goes with its own next request", async () => {
  const { answerAll, fill, gate, reach, seen } = await holding();
  const [first] = await fill("a", alone);
  await gate.get("/v1/responses", init("a"));
  await gate.get("/v1/responses", init("a"));
  seen[0]?.res.end("{}");
  await first;
  const next = await reach("a");
  assert.equal(seen.at(-1)?.req.headers["x-pool-refused"], "2");
  answerAll();
  await next.answer;
});

test("a place is free once the writer has decided, however long the answer takes", async () => {
  const { answerAll, gate, reach, seen } = await holding(true);
  // One after the other, so that at most the last few are still undecided.
  const sent: Promise<Response>[] = [];
  const more = async (left: number): Promise<void> => {
    if (left > 0) {
      const { answer } = await reach("a");
      sent.push(answer);
      await more(left - 1);
    }
  };
  await more(100);
  assert.equal(gate.attempts, 100);
  assert.equal(seen.length, 100);
  answerAll();
  const answers = await Promise.all(sent);
  assert.ok(answers.every(({ status }) => status === 200));
});

test("a caller's own count is dropped, over HTTP and WebSocket", async () => {
  const seen: IncomingMessage[] = [];
  const worker = createServer((req, res) => {
    seen.push(req);
    req.resume();
    res.end("{}");
  });
  worker.on("upgrade", (req, socket) => {
    seen.push(req);
    socket.end("HTTP/1.1 503 Service Unavailable\r\nContent-Length: 0\r\n\r\n");
  });
  const gate = await fixture(worker);
  const forged = { "X-Pool-Refused": "99999" };
  await gate.get("/v1/responses", init("a", forged));
  const ws = new WebSocket(`ws://127.0.0.1:${gate.port}/v1/responses`, {
    headers: { authorization: "Bearer a", ...forged },
  });
  assert.match(String(await once(ws, "error")), /503/u);
  assert.deepEqual(
    seen.map(({ headers }) => headers["x-pool-refused"]),
    [undefined, undefined]
  );
});

test.each([
  ["a checked connection and a confirmed key", true, true, [["of-a", 7]]],
  ["a key Access refuses", true, false, []],
  ["any other door", false, true, []],
] as const)(
  "the writer believes the count over %s: %s, %s",
  async (_what, checked, confirmed, expected) => {
    const told: [string, number][] = [];
    const door = teamDoor(
      {
        access: unused,
        console: unused,
        health: async () => await Promise.resolve(true),
        onRefusedBefore: (credential, count) => {
          told.push([credential, count]);
        },
        share: queueShare(8),
        totalMs: 60_000,
        authorize: async (key) => {
          if (!confirmed) {
            throw new Error("refused");
          }
          return await Promise.resolve({
            holder: { caller: key, credential: `of-${key}` },
            discover: async () => await Promise.resolve([]),
            recheck: async () => {
              await Promise.resolve();
            },
            dispatch: async (_request, output) => {
              output.decided?.();
              // A second choice says it again.
              output.decided?.();
              await output.write?.(Buffer.from("{}"), false);
              await Promise.resolve(undefined);
            },
          });
        },
      },
      checked ? { admit: () => true, requireHostHeader: false } : undefined
    );
    let interim = 0;
    const server = createServer((req, res) => {
      const processing = res.writeProcessing.bind(res);
      res.writeProcessing = () => {
        interim += 1;
        processing();
      };
      // Stands in for what the Gateway adds to the request it hands over.
      req.headers["x-pool-refused"] = "7";
      door.server.emit("request", req, res);
    });
    const gate = await fixture(server);
    const answer = await gate.get("/v1/responses", init("a"));
    assert.equal(answer.status, confirmed ? 200 : 401);
    assert.deepEqual(told, expected);
    assert.equal(interim, checked && confirmed ? 1 : 0);
  }
);
