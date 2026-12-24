import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer, request } from "node:http";

import { test } from "vitest";

import { PEEK_LIMIT, peekModel } from "../src/cleanup-peek.ts";
import { listen, responseOf } from "./relay-fixtures.ts";

const digest = (body: Buffer) =>
  createHash("sha256").update(body).digest("hex");

/** What `peekModel` says of `chunks`, and what is left to read of the request after it. */
const peeked = async (chunks: readonly Buffer[], chunked = false) => {
  let ours: boolean | undefined;
  let held: Buffer | undefined;
  const server = createServer((req, res) => {
    peekModel(req, (named, body) => {
      ours = named;
      held = body;
      const hash = createHash("sha256");
      req.pipe(hash);
      hash.once("finish", () => {
        res.end(hash.digest("hex"));
      });
    });
  });
  const port = await listen(server);
  try {
    const whole = Buffer.concat(chunks);
    const req = request({
      headers: chunked ? {} : { "content-length": whole.length },
      host: "127.0.0.1",
      method: "POST",
      port,
    });
    req.setNoDelay(true);
    for (const chunk of chunks) {
      // Each on its own, so that names and escapes are cut anywhere.
      if (!req.write(chunk)) {
        // oxlint-disable-next-line no-await-in-loop -- one chunk after another is what is tested.
        await once(req, "drain");
      }
    }
    req.end();
    const res = await responseOf(req);
    let left = "";
    for await (const part of res) {
      left += String(part);
    }
    assert.equal(left, digest(whole), "the bytes after the peek");
    return { held, ours, whole };
  } finally {
    server.closeAllConnections();
    server.close();
  }
};

const bytes = (text: string) => [...Buffer.from(text)].map((b) => Buffer.of(b));

test.each([
  ['{"model":"voice-cleanup","messages":[]}', true],
  [
    '{ "messages" : [ {"content":"\\"model\\":"} ] , "model" : "voice-cleanup" }',
    true,
  ],
  ['{"mod\\u0065l":"voice\\u002dcleanup"}', true],
  ['{"model":"voice-cleanup","model":"gpt-6"}', true],
  ['{"model":"gpt-6","messages":[{"content":"voice-cleanup"}]}', false],
  ['{"metadata":{"model":"voice-cleanup"},"model":"gpt-6"}', false],
  ['{"tools":[{"model":"voice-cleanup"}]}', false],
  ['{"messages":"{\\"model\\":\\"voice-cleanup\\"}","model":"gpt-6"}', false],
  ['{"user":"model","note":"voice-cleanup"}', false],
  ['{"model":"voice-cleanup2"}', false],
  ['{"model":"Voice-Cleanup"}', true],
  ['{"model":" voice-cleanup "}', true],
  ['{"model":"voice-cleanup(high)"}', true],
  ['{"model":"my-voice-cleanup"}', false],
  ['{"model":null}', false],
  ["not json", false],
  ["", false],
] as const)(
  "whose request it is, and all of it still there: %s",
  async (text, ours) => {
    for (const [chunks, chunked] of [
      [[Buffer.from(text)], false],
      [bytes(text), false],
      [bytes(text), true],
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- the ways to send it, one at a time.
      const answer = await peeked(chunks, chunked);
      assert.equal(answer.ours, ours);
      if (ours) {
        assert.deepEqual(answer.held, answer.whole);
      }
    }
  }
);

test("a large request passes on whole, whether its model is first, last or past the limit", async () => {
  const half = randomBytes(PEEK_LIMIT / 4).toString("hex");
  const fits = await peeked([
    Buffer.from(`{"image":"${half}","model":"gpt-6"}`),
  ]);
  assert.equal(fits.ours, false);
  const over = await peeked(
    [
      Buffer.from(`{"image":"${half}`),
      Buffer.from(half),
      Buffer.from(`${half}","model":"gpt-6"}`),
    ],
    true
  );
  assert.equal(over.ours, false);
  const first = await peeked([
    Buffer.from(`{"model":"voice-cleanup","image":"${half}${half}${half}"}`),
  ]);
  assert.equal(first.ours, true);
  assert.equal(first.held, undefined);
});
