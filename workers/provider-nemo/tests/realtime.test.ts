import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";

import { Effect, Predicate, Schema, Stream } from "effect";
import { Base64 } from "effect/encoding";
import { runSession } from "iii-effect-adapters/transcription-session";
import { test } from "vitest";
import type { TestContext } from "vitest";
import { WebSocketServer } from "ws";

import { openRecognizer } from "../src/session.ts";

const request = {
  format: "pcm16",
  language: "de",
  sample_rate: 16_000,
} as const;
const read = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Struct({ type: Schema.String }))
);
const socket = async (
  ctx: TestContext,
  reply: "confirmed" | "drop" | "wrong-model" | "tentative" | "empty"
) => {
  const server = new WebSocketServer({
    host: "127.0.0.1",
    port: 0,
    path: "/v1/audio/transcriptions/realtime",
  });
  await once(server, "listening");
  ctx.onTestFinished(() => {
    for (const connection of server.clients) {
      connection.terminate();
    }
    server.close();
  });
  const address = server.address();
  assert.ok(address !== null && !Predicate.isString(address));
  const received = { bytes: 0, config: "", commits: 0 };
  server.on("connection", (client) => {
    client.send(
      JSON.stringify({
        type: "session.created",
        session: { model: reply === "wrong-model" ? "other" : "local" },
      })
    );
    client.on("message", (data, binary) => {
      assert.ok(Buffer.isBuffer(data));
      if (binary) {
        received.bytes += data.length;
        return;
      }
      const payload = data.toString("utf-8");
      if (read(payload).type === "session.update") {
        received.config = payload;
        client.send(JSON.stringify({ type: "session.updated" }));
        return;
      }
      assert.equal(read(payload).type, "input_audio_buffer.commit");
      received.commits += 1;
      if (reply === "empty") {
        client.send(JSON.stringify({ type: "input_audio_buffer.committed" }));
        return;
      }
      client.send(
        JSON.stringify({
          type: "conversation.item.input_audio_transcription.delta",
          delta: "draft",
        })
      );
      if (reply !== "tentative") {
        client.send(
          JSON.stringify({
            type: "conversation.item.input_audio_transcription.completed",
            transcript: "eins",
            audio_processed: 2,
          })
        );
      }
      if (reply === "drop") {
        client.close();
      } else {
        client.send(JSON.stringify({ type: "input_audio_buffer.committed" }));
      }
    });
  });
  const endpoint = { port: address.port, model: "local" };
  return {
    endpoint,
    received,
    open: openRecognizer(endpoint, endpoint, ["Nordlicht"]),
  };
};

const packet = Base64.encode(new Uint8Array(6400));
const packets = (n: number) =>
  Stream.fromIterable(
    Array.from({ length: n + 1 }, (_, seq) => ({
      type: "text" as const,
      value: JSON.stringify(
        seq === n
          ? { kind: "stop", seq }
          : { kind: "audio", audio_base64: packet, seq }
      ),
    }))
  );

test("only the commit acknowledgement retires a window, irrespective of audio_processed", async (ctx) => {
  const { open, received } = await socket(ctx, "confirmed");
  const updates: string[] = [];
  const counts = await Effect.runPromise(
    runSession(
      request,
      {
        open,
        clean: Effect.succeed,
      },
      packets(125),
      (update) =>
        Effect.sync(() => {
          updates.push(update.text);
        })
    )
  );
  assert.deepEqual(counts, { samples: 400_000, segments: 1 });
  assert.equal(received.bytes, 800_000);
  assert.equal(received.commits, 1);
  assert.deepEqual(JSON.parse(received.config), {
    type: "session.update",
    session: {
      language: "de",
      sample_rate: 16_000,
      speech_contexts: [{ boost: 3, phrases: ["Nordlicht"] }],
    },
  });
  assert.deepEqual(updates, ["eins", "eins"]);
});

test.for(["drop", "wrong-model", "tentative", "empty"] as const)(
  "reject an unconfirmed segment (%s)",
  async (reply, ctx) => {
    const { open, received } = await socket(ctx, reply);
    const error = await Effect.runPromise(
      Effect.flip(
        runSession(
          request,
          {
            open,
            clean: Effect.succeed,
          },
          packets(125),
          () => Effect.die(new Error("unexpected text"))
        )
      )
    );
    assert.equal(error.reason, "provider");
    if (reply === "wrong-model") {
      assert.equal(received.config, "");
      assert.equal(received.bytes, 0);
    }
  }
);

test("the file pass receives only the tail and joins it to the committed text", async (ctx) => {
  const { endpoint } = await socket(ctx, "confirmed");
  const body: Buffer[] = [];
  const final = createServer((req, res) => {
    req.on("data", (data: Buffer) => {
      body.push(data);
    });
    req.on("end", () => {
      res.end(JSON.stringify({ text: "zwei" }));
    });
  });
  final.listen(0, "127.0.0.1");
  await once(final, "listening");
  ctx.onTestFinished(() => {
    final.close();
    final.closeAllConnections();
  });
  const address = final.address();
  assert.ok(address !== null && !Predicate.isString(address));
  const open = openRecognizer(
    { port: address.port, model: "file-asr" },
    endpoint,
    ["Nordlicht"]
  );
  const updates: string[] = [];
  const result = await Effect.runPromise(
    runSession(
      request,
      { open, clean: Effect.succeed },
      packets(126),
      (update) =>
        Effect.sync(() => {
          updates.push(update.text);
        })
    )
  );
  const uploaded = Buffer.concat(body);
  const header = uploaded.indexOf("RIFF");
  assert.ok(header !== -1);
  assert.equal(uploaded.readUInt32LE(header + 40), 6400);
  assert.equal(uploaded.includes("Nordlicht"), true);
  assert.equal(uploaded.includes("file-asr"), true);
  assert.equal(result.segments, 2);
  assert.deepEqual(updates, ["eins", " zwei", "eins zwei"]);
});
