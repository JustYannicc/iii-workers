// media::on-job goes through the engine, and a raise that fails never fails the job that raised it.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect, Layer } from "effect";
import { CallFailed, testLayer } from "iii-effect";

import { announceLive } from "../src/announce.ts";
import { onJob } from "../src/contracts.ts";
import type { JobEvent } from "../src/contracts.ts";
import { Announce } from "../src/jobs.ts";

const event: JobEvent = {
  function: "media::transcript",
  id: "job-1",
  message: null,
  reason: null,
  stage: "download",
  status: "working",
  subject: "https://example.com/video",
};

// Sends one event with the engine answering the raise with `code`; what the raise was sent as.
const sendWith = async (code: string) => {
  const sent: (string | undefined)[] = [];
  const worker = testLayer({
    intercept: (made, proceed) => {
      if (made.functionId !== onJob.id) {
        return proceed;
      }
      sent.push(made.dispatch);
      return Effect.fail(
        new CallFailed({ code, functionId: made.functionId, message: code })
      );
    },
    name: "media",
  });
  await Effect.runPromise(
    Announce.pipe(
      Effect.flatMap((announce) => announce.send(event)),
      Effect.provide(announceLive.pipe(Layer.provide(worker)))
    )
  );
  return sent;
};

await test("a media::on-job that times out on the way to the engine fails no job", async () => {
  assert.deepEqual(await sendWith("TIMEOUT"), ["remote"]);
});

await test("a media::on-job the engine refuses fails no job", async () => {
  assert.deepEqual(await sendWith("FORBIDDEN"), ["remote"]);
});
