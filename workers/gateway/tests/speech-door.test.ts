import assert from "node:assert/strict";
import { createHash } from "node:crypto";

import { Effect, Schema } from "effect";
import type { WideEvent } from "evlog";
import { CallFailed } from "iii-effect";
import { test } from "vitest";

import { bearer, KEYS, raw } from "./limits-door-fixture.ts";
import { until } from "./relay-fixtures.ts";
import {
  PATH,
  post,
  postText,
  SOUND,
  SPEECH,
  SPOKEN,
  TEXT,
  withSpeech,
} from "./speech-door-fixture.ts";

const Refused = Schema.fromJsonString(
  Schema.Struct({
    error: Schema.Struct({
      code: Schema.String,
      message: Schema.NonEmptyString,
      type: Schema.String,
    }),
  })
);
const codeOf = (text: string) =>
  Schema.decodeUnknownSync(Refused)(text).error.code;

const failed = (message: string) =>
  new CallFailed({
    code: "invocation_failed",
    functionId: "voice::speak",
    message,
  });

/** The door asks the proxy for the key's models and nothing else. */
const onlyKeyChecks = (reached: readonly string[]) => {
  assert.deepEqual(
    reached.filter((sent) => !sent.startsWith("GET /v1/models HTTP/1.1\r\n")),
    []
  );
};
const turnsOf = (events: readonly WideEvent[]) =>
  events.filter(({ action }) => action === "gateway::turn");
const saysNothing = (said: string | readonly WideEvent[]) => {
  const text = JSON.stringify(said);
  for (const secret of [TEXT, KEYS.narrow, KEYS.bad]) {
    assert.ok(!text.includes(secret));
  }
};

test("an app gets the sound Voice made, byte for byte, and the proxy never sees the text", async () => {
  const events = await withSpeech({}, async ({ asked, port, reached }) => {
    const answer = await post(port, SPEECH);
    assert.equal(answer.status, 200);
    assert.equal(answer.headers.get("content-type"), "audio/wav");
    assert.equal(answer.headers.get("cache-control"), "no-store");
    assert.deepEqual(answer.bytes, SOUND);
    // The app's own voice and model stay behind: Voice's settings say who reads.
    assert.deepEqual(asked, [{ text: TEXT }]);
    onlyKeyChecks(reached());
    assert.equal(reached().length, 1);
  });
  const turns = turnsOf(events);
  assert.equal(turns.length, 1);
  assert.match(
    JSON.stringify(turns[0]),
    new RegExp(
      `"speech":\\{"bytes":${SOUND.length},"characters":${TEXT.length},"durationSecs":2.5,"fellBack":false,"model":"small-voice","provider":"example"\\}`,
      "u"
    )
  );
  saysNothing(events);
});

test("the speed goes along, and what an app leaves empty is as if it were not there", async () => {
  await withSpeech({}, async ({ asked, port }) => {
    for (const more of [
      { speed: 1.25 },
      { response_format: null, speed: null, stream_format: null },
      { instructions: "Whisper.", response_format: "mp3" },
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- one after another, to match what Voice was asked.
      const answer = await post(port, { ...SPEECH, ...more });
      assert.equal(answer.status, 200);
    }
    assert.deepEqual(asked, [
      { speed: 1.25, text: TEXT },
      { text: TEXT },
      { text: TEXT },
    ]);
  });
});

test.each([
  ["no JSON", "not json", "invalid_request"],
  ["no text", JSON.stringify({ model: "tts-1" }), "invalid_request"],
  [
    "a speed nobody can follow",
    JSON.stringify({ ...SPEECH, speed: 40 }),
    "invalid_request",
  ],
  ["a text twice", `{"input":"a","input":"${TEXT}"}`, "invalid_request"],
  ["only spaces", JSON.stringify({ ...SPEECH, input: " \n " }), "no_text"],
  [
    "a text that is too long",
    JSON.stringify({ ...SPEECH, input: "ä".repeat(4001) }),
    "text_too_long",
  ],
  [
    "sound without a header",
    JSON.stringify({ ...SPEECH, response_format: "pcm" }),
    "format_unsupported",
  ],
  [
    "events",
    JSON.stringify({ ...SPEECH, stream_format: "sse" }),
    "stream_unsupported",
  ],
] as const)(
  "%s is refused before Voice hears of it",
  async (_what, payload, code) => {
    const events = await withSpeech({}, async ({ asked, port, reached }) => {
      const answer = await postText(port, payload);
      assert.equal(answer.status, 400);
      assert.equal(codeOf(answer.text), code);
      saysNothing(answer.text);
      assert.deepEqual(asked, []);
      onlyKeyChecks(reached());
    });
    saysNothing(events);
  }
);

test("the longest text is read whole, and an emoji counts as one character", async () => {
  await withSpeech({}, async ({ asked, port }) => {
    const input = "😀".repeat(4000);
    const answer = await post(port, { ...SPEECH, input });
    assert.equal(answer.status, 200);
    assert.equal(asked[0]?.text, input);
  });
});

test("a request that is far too large hears so, and the next one is answered", async () => {
  await withSpeech({}, async ({ asked, port }) => {
    for (const megabytes of [1, 20]) {
      // oxlint-disable-next-line no-await-in-loop -- one after another on one door.
      const answer = await post(port, {
        ...SPEECH,
        input: "x".repeat(megabytes * 1024 * 1024),
      });
      assert.equal(answer.status, 413);
      assert.equal(codeOf(answer.text), "request_too_large");
    }
    assert.deepEqual(asked, []);
    const next = await post(port, SPEECH);
    assert.equal(next.status, 200);
  });
});

const unusable = (voice: Partial<typeof SPOKEN>) => ({
  voice: () => Effect.succeed({ ...SPOKEN, ...voice }),
});
test.each([
  ["no voice worker", { voice: null }],
  [
    "a failure that repeats the text",
    {
      failure: failed(`cannot read: ${TEXT}`),
    },
  ],
  ["no sound", unusable({ audio_base64: "" })],
  ["something that is no sound", unusable({ mime: "text/html" })],
  [
    "a type that would start a header of its own",
    unusable({ mime: "audio/wav\r\nset-cookie: a=b" }),
  ],
] as const)("%s: 503, and nothing of the text in it", async (_why, options) => {
  const events = await withSpeech(options, async ({ port, reached }) => {
    const answer = await post(port, SPEECH);
    assert.equal(answer.status, 503);
    assert.equal(answer.headers.get("retry-after"), "10");
    assert.equal(answer.headers.get("set-cookie"), null);
    assert.equal(codeOf(answer.text), "speech_unavailable");
    saysNothing(answer.text);
    onlyKeyChecks(reached());
  });
  assert.equal(turnsOf(events).length, 1);
  saysNothing(events);
});

test("a service the person has not agreed to gets nothing, and the app hears which one it is", async () => {
  const problem = JSON.stringify({
    code: "not_agreed",
    for: "reading",
    message: "Example Voices reads aloud now, and you have not said yes to it.",
    service: { id: "example", name: "Example Voices" },
    ways_out: ["agree", "choose"],
  });
  for (const message of [problem, `handler error: ${problem}`]) {
    // oxlint-disable-next-line no-await-in-loop -- one door at a time.
    await withSpeech({ failure: failed(message) }, async ({ port }) => {
      const answer = await post(port, { ...SPEECH, agreed: [] });
      assert.equal(answer.status, 403);
      assert.equal(answer.headers.get("retry-after"), null);
      assert.deepEqual(JSON.parse(answer.text), {
        error: {
          code: "not_agreed",
          message:
            "Example Voices reads aloud now, and this app has no yes for it yet.",
          service: { id: "example", name: "Example Voices" },
          type: "invalid_request_error",
        },
      });
    });
  }
  await withSpeech({}, async ({ asked, port }) => {
    for (const agreed of [[], ["example"]]) {
      // oxlint-disable-next-line no-await-in-loop -- one after another, to match what Voice was asked.
      const answer = await post(port, { ...SPEECH, agreed });
      assert.equal(answer.status, 200);
      assert.deepEqual(asked.at(-1), { agreed, text: TEXT });
    }
    const unreadable = await post(port, { ...SPEECH, agreed: "everybody" });
    assert.equal(unreadable.status, 400);
  });
});

test("a key gets 60 texts a minute, then is told when to come back", async () => {
  await withSpeech({}, async ({ asked, port }) => {
    for (let round = 0; round < 60; round += 1) {
      // oxlint-disable-next-line no-await-in-loop -- counted one after another.
      const answer = await post(port, SPEECH);
      assert.equal(answer.status, 200);
    }
    const answer = await post(port, SPEECH);
    assert.equal(answer.status, 429);
    assert.equal(codeOf(answer.text), "rate_limited");
    assert.ok(Number(answer.headers.get("retry-after")) > 0);
    assert.equal(asked.length, 60);
  });
});

test("without a good key nobody gets a text read", async () => {
  await withSpeech({}, async ({ asked, port }) => {
    const none = await post(port, SPEECH, null);
    assert.equal(none.status, 401);
    assert.equal(codeOf(none.text), "missing_client_key");
    const bad = await post(port, SPEECH, KEYS.bad);
    assert.equal(bad.status, 401);
    assert.equal(codeOf(bad.text), "invalid_client_key");
    assert.deepEqual(asked, []);
  });
  await withSpeech({ proxyBroken: true }, async ({ asked, port }) => {
    const unchecked = await post(port, SPEECH);
    assert.equal(unchecked.status, 503);
    assert.equal(codeOf(unchecked.text), "key_unchecked");
    assert.deepEqual(asked, []);
  });
});

test("a caller that hangs up ends the wait, and its turn says so", async () => {
  const events = await withSpeech(
    { voice: () => Effect.never },
    async (door) => {
      const stop = new AbortController();
      const waiting = post(door.port, SPEECH, KEYS.narrow, stop.signal);
      await until("Voice to be asked", () => door.asked.length === 1);
      stop.abort();
      await assert.rejects(waiting);
      await until("the turn", () => turnsOf(door.events).length === 1);
    }
  );
  assert.match(JSON.stringify(turnsOf(events)), /"outcome":"client-gone"/u);
});

test("with the setting off the request goes to the proxy as it came, and so does every other path", async () => {
  await withSpeech({ on: false }, async ({ asked, port, reached }) => {
    const answer = await post(port, SPEECH);
    assert.equal(answer.text, '{"id":"from-the-proxy"}');
    assert.ok(reached()[0]?.endsWith(JSON.stringify(SPEECH)) === true);
    assert.deepEqual(asked, []);
  });
  await withSpeech({}, async ({ asked, port, reached }) => {
    for (const path of ["/v1/audio/transcriptions", "/v1/chat/completions"]) {
      // oxlint-disable-next-line no-await-in-loop -- one path after another.
      const answer = await raw(
        port,
        path,
        [...bearer(KEYS.narrow), "Content-Type: application/json"],
        "POST",
        JSON.stringify(SPEECH)
      );
      assert.equal(answer.text, '{"id":"from-the-proxy"}');
    }
    assert.equal(reached().length, 2);
    assert.deepEqual(asked, []);
  });
});

const cap = {
  endpoints: [PATH],
  label: "Reading aloud",
  models: ["tts-1"],
  period: "day",
  sha256: createHash("sha256").update(KEYS.narrow).digest("hex"),
  timeZone: "UTC",
} as const;

test("a key for this path alone reads texts up to its day's count, and opens nothing else", async () => {
  await withSpeech(
    { caps: [{ ...cap, requests: 2 }] },
    async ({ asked, port, reached }) => {
      for (const path of [
        "/v1/audio/transcriptions",
        "/v1/chat/completions",
        "/v1/images/generations",
        "/v1/messages",
        "/v1/responses",
        "/v1beta/models/tts-1:generateContent",
      ]) {
        // oxlint-disable-next-line no-await-in-loop -- one path after another.
        const other = await raw(
          port,
          path,
          [...bearer(KEYS.narrow), "Content-Type: application/json"],
          "POST",
          '{"model":"tts-1","messages":[]}'
        );
        assert.equal(other.status, 403, path);
      }
      const list = await raw(port, "/v1/models", bearer(KEYS.narrow));
      assert.ok(!list.text.includes("example"), "a model of the proxy's");
      const statuses: number[] = [];
      for (let round = 0; round < 3; round += 1) {
        // oxlint-disable-next-line no-await-in-loop -- each spends one of the day's.
        const answer = await post(port, SPEECH);
        statuses.push(answer.status);
      }
      assert.deepEqual(statuses, [200, 200, 429]);
      assert.equal(asked.length, 2);
      onlyKeyChecks(reached());
    }
  );
});

test.each([
  ["a token limit", { ...cap, requests: 5, tokens: 1000 }],
  ["a cost limit", { ...cap, costUsd: 1 }],
  ["another path", { ...cap, endpoints: ["/v1/responses"], requests: 5 }],
] as const)("a key with %s gets no text read", async (_what, entry) => {
  await withSpeech({ caps: [entry] }, async ({ asked, port, reached }) => {
    const answer = await post(port, SPEECH);
    assert.equal(answer.status, 403);
    assert.match(answer.text, /"cap_not_allowed"/u);
    assert.deepEqual(asked, []);
    assert.deepEqual(reached(), []);
  });
});
