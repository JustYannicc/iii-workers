import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import type { RequestListener } from "node:http";

import { Effect, Layer, Predicate } from "effect";
import type { WideEvent } from "evlog";
import { call, eventText, serve, testLayer } from "iii-effect";
import { nemoTail } from "iii-effect-adapters/nemo-transcription";
import { test } from "vitest";
import type { TestContext } from "vitest";

import { transcribe } from "../src/contracts.ts";
import { transcribeLive } from "../src/handler.ts";
import { endpoint } from "../src/recognition.ts";
import { recording } from "../src/recording.ts";

const fixture = async (context: TestContext, respond: RequestListener) => {
  const server = createServer(respond);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  context.onTestFinished(() => {
    server.close();
    server.closeAllConnections();
  });
  const address = server.address();
  assert.ok(address !== null && !Predicate.isString(address));
  const events: WideEvent[] = [];
  const handler = transcribeLive({ model: "test-asr", port: address.port });
  return {
    events,
    worker: serve(handler).pipe(
      Layer.provideMerge(
        testLayer({
          name: "provider-nemo",
          onEvent: (event) => {
            events.push(event);
          },
        })
      )
    ),
  };
};

const wave = async () => {
  const body = await Effect.runPromise(
    nemoTail(
      { format: "pcm16", language: "de", sample_rate: 16_000 },
      [],
      new Uint8Array(3200)
    )
  );
  const file = body.get("file");
  assert.ok(file instanceof Blob);
  return Buffer.from(await file.arrayBuffer());
};

test("a stock router request passes only the selected model, language and prompt to the local recognizer", async (context) => {
  let received = "";
  const { worker, events } = await fixture(context, (req, res) => {
    req.on("data", (chunk: Buffer) => {
      received += chunk.toString("latin1");
    });
    req.on("end", () => {
      res.end(JSON.stringify({ text: " synthetic transcript " }));
    });
  });
  const data = await wave();
  const audio = data.toString("base64");
  const answer = await Effect.runPromise(
    call(transcribe, {
      audio_base64: audio,
      model: null,
      language: "de-CH",
      mime: "audio/wav",
      prompt: "synthetic phrase",
    }).pipe(Effect.provide(worker))
  );
  assert.deepEqual(answer, {
    duration_secs: 0.1,
    model: "test-asr",
    text: "synthetic transcript",
  });
  assert.match(received, /name="language"\r\n\r\nde\r\n/u);
  assert.match(received, /name="model"\r\n\r\ntest-asr/u);
  assert.match(received, /synthetic phrase/u);
  assert.match(received, /RIFF/u);
  const logged = eventText(events);
  assert.ok(!logged.includes(audio));
  assert.doesNotMatch(logged, /synthetic (?:phrase|transcript)/u);
});

test("invalid requests never upload audio", async (context) => {
  let sent = 0;
  const { worker } = await fixture(context, (_req, res) => {
    sent += 1;
    res.end();
  });
  const data = await wave();
  const audio = data.toString("base64");
  const errors = await Effect.runPromise(
    Effect.forEach(
      [
        { model: "unknown" },
        { mime: "audio/mpeg" },
        { language: "fr" },
        { audio_base64: "AA==" },
      ],
      (fields) =>
        Effect.flip(call(transcribe, { audio_base64: audio, ...fields }))
    ).pipe(Effect.provide(worker))
  );
  assert.deepEqual(
    errors.map((error) =>
      error._tag === "RecognitionFailed" ? error.reason : error._tag
    ),
    ["unknown_model", "invalid_audio", "unsupported_language", "invalid_audio"]
  );
  assert.equal(sent, 0);
});

test("reject redirects without forwarding and never include a refusal body", async (context) => {
  let requests = 0;
  const { worker } = await fixture(context, (_req, res) => {
    requests += 1;
    if (requests === 1) {
      res.writeHead(307, { Location: "/elsewhere" });
    }
    res.end("private response");
  });
  const data = await wave();
  const audio_base64 = data.toString("base64");
  const failure = await Effect.runPromise(
    Effect.flip(call(transcribe, { audio_base64 })).pipe(Effect.provide(worker))
  );
  assert.equal(failure._tag, "RecognitionFailed");
  assert.equal(failure.reason, "unavailable");
  assert.equal(requests, 1);
  assert.doesNotMatch(JSON.stringify(failure), /private response/u);
});

test("reject truncated data, inconsistent format, stereo, wrong rate and bad padding", async () => {
  const valid = await wave();
  const broken = [valid.subarray(0, 42), valid.subarray(0, -1)];
  for (const [at, value] of [
    [22, 2],
    [24, 8000],
    [28, 2],
    [34, 8],
    [40, 3199],
  ] as const) {
    const wav = Buffer.from(valid);
    wav.writeUInt16LE(value, at);
    broken.push(wav);
  }
  const failures = await Effect.runPromise(
    Effect.all(
      broken.map((wav) => Effect.flip(recording(wav.toString("base64"))))
    )
  );
  assert.ok(failures.every((error) => error.reason === "invalid_audio"));
});

test("a host binding must be a port and model id", () => {
  assert.deepEqual(endpoint("1234", "parakeet-v3"), {
    port: 1234,
    model: "parakeet-v3",
  });
  for (const value of [
    undefined,
    "",
    "0",
    "0001",
    "65536",
    "1234/path",
    "1@example.org",
  ]) {
    assert.equal(endpoint(value, "test"), undefined);
  }
  assert.equal(endpoint("1234", undefined), undefined);
});
