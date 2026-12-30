// What the Gateway counts of a key's requests, and when it lets go of it.
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";

import { onTestFinished, test, vi } from "vitest";
import { WebSocket, WebSocketServer } from "ws";

import { begin, fixture, init } from "./managed-fixture.ts";

const alone = 75;

/** A writer that opens every WebSocket, and answers requests as `answer` says. */
const writer = async (
  answer: (res: ServerResponse, number: number) => void = () => {}
) => {
  const seen: { req: IncomingMessage; res: ServerResponse }[] = [];
  const server = createServer((req, res) => {
    req.resume();
    seen.push({ req, res });
    answer(res, seen.length);
  });
  const sockets = new WebSocketServer({ noServer: true });
  server.on("upgrade", (req, socket, head) => {
    sockets.handleUpgrade(req, socket, head, () => {});
  });
  const gate = await fixture(server);
  const open = async (key: string) => {
    const ws = new WebSocket(`ws://127.0.0.1:${gate.port}/v1/responses`, {
      headers: { authorization: `Bearer ${key}` },
    });
    onTestFinished(() => {
      ws.terminate();
    });
    await once(ws, "open");
  };
  const ask = async (key: string) => await gate.get("/v1/responses", init(key));
  return { ask, gate, open, seen };
};
/** The person has too many answers running. */
const tooMany = (res: ServerResponse) => {
  res.writeHead(429, {
    "content-type": "application/json",
    "retry-after": "1",
    "x-pool-own-limit": "1",
  });
  res.end('{"error":{"code":"rate_limited"}}');
};
/** Lets it through, and the answer goes on. */
const run = (res: ServerResponse) => {
  res.writeProcessing();
  res.write("{");
};

test("open WebSockets take no place in the queue from their key", async () => {
  const { open } = await writer();
  // Both together are more than may wait at once.
  const forty = async () =>
    await Promise.all(
      Array.from({ length: 40 }, async () => {
        await open("a");
      })
    );
  await forty();
  await forty();
});

test("an open WebSocket takes no place from the key's answers", async () => {
  const { ask, open, seen } = await writer((res, number) => {
    if (number === 3) {
      tooMany(res);
    } else {
      run(res);
    }
  });
  const [first] = [await ask("a"), await ask("a")];
  const over = await ask("a");
  assert.equal(over.status, 429);
  await open("a");
  seen[0]?.res.end("}");
  await first.text();
  // Sooner than the one request a second that gets through anyway.
  await vi.waitFor(
    async () => {
      const next = await ask("a");
      assert.equal(next.status, 200);
    },
    { timeout: 900 }
  );
});

test("a WebSocket is opened although its key has all the answers it may", async () => {
  const { ask, open, seen } = await writer(tooMany);
  await ask("a");
  const here = await ask("a");
  assert.equal(here.status, 429);
  assert.equal(seen.length, 1);
  await open("a");
});

test("once the writer lets one through again, the next ones follow at once", async () => {
  const { ask } = await writer((res, number) => {
    if (number === 1) {
      tooMany(res);
    } else {
      run(res);
    }
  });
  await ask("a");
  // One a second gets through to ask.
  await vi.waitFor(
    async () => {
      const asks = await ask("a");
      assert.equal(asks.status, 200);
    },
    { interval: 100, timeout: 5000 }
  );
  const next = [await ask("a"), await ask("a")];
  assert.deepEqual(
    next.map(({ status }) => status),
    [200, 200]
  );
});

test("content that arrived slowly waits for an account like any other", async () => {
  const { gate, seen } = await writer();
  const slow = Array.from({ length: alone }, () => {
    const { sending } = begin(gate.port, "a");
    sending.write("{");
    return sending;
  });
  await vi.waitFor(() => {
    assert.equal(seen.length, alone);
  });
  // While it arrives it holds no place, so more get in.
  await vi.waitFor(
    () => {
      begin(gate.port, "a").sending.write("{");
      assert.ok(gate.attempts > alone);
    },
    { interval: 100, timeout: 5000 }
  );
  for (const sending of slow) {
    sending.end("}");
  }
  const answers: ReturnType<typeof begin>["answer"][] = [];
  await vi.waitFor(
    () => {
      const { answer, sending } = begin(gate.port, "a");
      sending.end("{}");
      answers.push(answer);
      assert.ok(answers.some(({ status }) => status === 429));
    },
    { interval: 100, timeout: 3000 }
  );
});

test("a refusal comes only once the whole content has arrived", async () => {
  const { ask, gate, seen } = await writer();
  for (let n = 0; n < alone; n += 1) {
    begin(gate.port, "a").sending.end("{}");
  }
  await vi.waitFor(() => {
    assert.equal(seen.length, alone);
  });
  const { answer, sending } = begin(gate.port, "a");
  sending.write("{");
  // Another one is refused meanwhile.
  const other = await ask("a");
  assert.equal(other.status, 429);
  assert.equal(answer.status, undefined);
  sending.end("}");
  await vi.waitFor(() => {
    assert.equal(answer.status, 429);
  });
});
