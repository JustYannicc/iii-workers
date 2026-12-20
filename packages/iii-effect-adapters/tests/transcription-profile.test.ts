import assert from "node:assert/strict";

import { Effect, Schema } from "effect";
import { test } from "vitest";

import { cleanTranscript, CleanupInput } from "../src/transcription-profile.ts";
import { TranscriptionFailed } from "../src/transcription-session.ts";

const unexpected = () => Effect.die(new Error("unexpected operation"));
const down = () => Effect.fail(new TranscriptionFailed({ reason: "provider" }));
const input = Schema.decodeUnknownSync(CleanupInput)({
  context: { clipboard: "private", screen: "private", selection: "allowed" },
  language: "en",
  model: "override",
  profile: "brief",
  prompt: "override",
  text: "two words",
});
const host = {
  profiles: new Map([
    [
      "brief",
      {
        context: ["selection"] as const,
        model: "chosen",
        prompt: "instructions",
      },
    ],
  ]),
  replace: (text: string) =>
    Effect.succeed(text.replace("two words", "TwoWords")),
};

test("only the selected profile supplies instructions, model and allowed context", async () => {
  const result = await Effect.runPromise(
    cleanTranscript(input, {
      ...host,
      polish: (request) => {
        assert.deepEqual(request, {
          context: { selection: "allowed" },
          model: "chosen",
          prompt: "instructions",
          text: "TwoWords",
        });
        return Effect.succeed("TwoWords.");
      },
    })
  );
  assert.deepEqual(result, { source: "model", text: "TwoWords." });
  assert.equal(
    Schema.is(CleanupInput)({ ...input, profile: "cleanup/brief" }),
    false
  );
  const missing = await Effect.runPromise(
    Effect.flip(
      cleanTranscript(
        { ...input, profile: "Brief" },
        { ...host, replace: unexpected, polish: unexpected }
      )
    )
  );
  assert.equal(missing.reason, "unknown_profile");
});

test("model failure leaves replacements intact, dictionary failure cannot reach the model", async () => {
  await Promise.all(
    [
      host,
      { ...host, polish: down },
      { ...host, polish: () => Effect.succeed(" ") },
    ].map(async (backend) => {
      assert.deepEqual(
        await Effect.runPromise(cleanTranscript(input, backend)),
        {
          source: "dictionary",
          text: "TwoWords",
        }
      );
    })
  );
  const error = await Effect.runPromise(
    Effect.flip(
      cleanTranscript(input, { ...host, replace: down, polish: unexpected })
    )
  );
  assert.equal(error.reason, "provider");
});
