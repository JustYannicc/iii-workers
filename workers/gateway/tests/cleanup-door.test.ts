import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { Agent, request } from "node:http";

import { Effect, Schema } from "effect";
import type { WideEvent } from "evlog";
import { CallFailed } from "iii-effect";
import { test } from "vitest";

import {
  CONTEXT,
  PROBE,
  RAW,
  REFUSED,
  APPS,
  voiceInk,
} from "./cleanup-apps.ts";
import {
  CLEANED,
  LIST,
  PATH,
  post,
  withCleanup,
} from "./cleanup-door-fixture.ts";
import { bearer, KEYS, raw } from "./limits-door-fixture.ts";
import { responseOf, until } from "./relay-fixtures.ts";

const Completion = Schema.fromJsonString(
  Schema.Struct({
    choices: Schema.Tuple([
      Schema.Struct({
        finish_reason: Schema.Literal("stop"),
        index: Schema.Literal(0),
        message: Schema.Struct({
          content: Schema.String,
          role: Schema.Literal("assistant"),
        }),
      }),
    ]),
    created: Schema.Int,
    id: Schema.NonEmptyString,
    model: Schema.Literal("voice-cleanup"),
    object: Schema.Literal("chat.completion"),
  })
);
const contentOf = (text: string) =>
  Schema.decodeUnknownSync(Completion)(text).choices[0].message.content;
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
  for (const secret of [RAW, CLEANED, CONTEXT, KEYS.narrow, KEYS.bad]) {
    assert.ok(!text.includes(secret));
  }
};

test("every app's request gets its dictation cleaned, and none of it reaches the proxy", async () => {
  const events = await withCleanup({}, async ({ asked, port, reached }) => {
    for (const [app, body, hints] of APPS) {
      // oxlint-disable-next-line no-await-in-loop -- one app after another, to match what Voice was asked.
      const answer = await post(port, body);
      assert.equal(answer.status, 200, app);
      assert.equal(answer.type, "application/json");
      assert.equal(contentOf(answer.text), CLEANED);
      assert.deepEqual(
        asked.at(-1),
        hints.length === 0
          ? { cleanup: true, text: RAW }
          : { cleanup: true, hints, text: RAW },
        app
      );
    }
    onlyKeyChecks(reached());
    assert.equal(reached().length, APPS.length);
  });
  const turns = turnsOf(events);
  assert.equal(turns.length, APPS.length);
  assert.match(
    JSON.stringify(turns[0]),
    new RegExp(
      `"cleanup":\\{"answerCharacters":${CLEANED.length},"characters":${RAW.length},"model":"example::small","result":"cleaned"\\}`,
      "u"
    )
  );
  saysNothing(events);
});

test("a stream is the same answer in chunks", async () => {
  await withCleanup({}, async ({ port }) => {
    const answer = await post(port, { ...voiceInk(""), stream: true });
    assert.equal(answer.type, "text/event-stream");
    const data = answer.text
      .split("\n\n")
      .filter(Boolean)
      .map((event) => event.replace(/^data: /u, ""));
    assert.equal(data.pop(), "[DONE]");
    const Chunk = Schema.fromJsonString(
      Schema.Struct({
        choices: Schema.Tuple([
          Schema.Struct({
            delta: Schema.Struct({
              content: Schema.optionalKey(Schema.String),
            }),
            finish_reason: Schema.NullOr(Schema.String),
          }),
        ]),
        object: Schema.Literal("chat.completion.chunk"),
      })
    );
    const [first, last] = data.map(
      (chunk) => Schema.decodeUnknownSync(Chunk)(chunk).choices[0]
    );
    assert.deepEqual(first, {
      delta: { content: CLEANED },
      finish_reason: null,
    });
    assert.deepEqual(last, { delta: {}, finish_reason: "stop" });
  });
});

test("a text Voice hands back as it was is an answer too", async () => {
  const events = await withCleanup(
    {
      voice: ({ text }) =>
        Effect.succeed({ cleanup_error: `${RAW} timed out`, text }),
    },
    async ({ port }) => {
      const answer = await post(port, voiceInk(""));
      assert.equal(contentOf(answer.text), RAW);
      const probe = await post(port, PROBE);
      assert.equal(contentOf(probe.text), "test");
    }
  );
  assert.match(JSON.stringify(turnsOf(events)), /"result":"skipped"/u);
  saysNothing(events);
});

test.each([
  ["no voice worker", { voice: null }],
  [
    "a failure that repeats the text",
    {
      failure: new CallFailed({
        code: "invocation_failed",
        functionId: "voice::cleanup",
        message: `cannot clean up: ${RAW}`,
      }),
    },
  ],
  ["an empty answer", { voice: () => Effect.succeed({ text: " " }) }],
] as const)(
  "%s: 503, so that the app keeps its own text",
  async (_why, options) => {
    const events = await withCleanup(options, async ({ port, reached }) => {
      const answer = await post(port, voiceInk(""));
      assert.equal(answer.status, 503);
      assert.equal(answer.retryAfter, "10");
      assert.equal(codeOf(answer.text), "cleanup_unavailable");
      saysNothing(answer.text);
      onlyKeyChecks(reached());
    });
    assert.equal(turnsOf(events).length, 1);
    saysNothing(events);
  }
);

test("what cannot be told apart is refused before Voice hears of it", async () => {
  const events = await withCleanup({}, async ({ asked, port, reached }) => {
    for (const [what, body, code] of REFUSED) {
      // oxlint-disable-next-line no-await-in-loop -- one after another on one door.
      const answer = await post(port, body);
      assert.equal(answer.status, 400, what);
      assert.equal(codeOf(answer.text), code, what);
      saysNothing(answer.text);
    }
    assert.deepEqual(asked, []);
    onlyKeyChecks(reached());
  });
  saysNothing(events);
});

test("the key is checked by the proxy, and a refused one is remembered", async () => {
  await withCleanup({}, async ({ asked, port, reached }) => {
    const none = await post(port, voiceInk(""), null);
    assert.equal(none.status, 401);
    assert.equal(codeOf(none.text), "missing_client_key");
    assert.equal(reached().length, 0);
    for (let round = 0; round < 2; round += 1) {
      // oxlint-disable-next-line no-await-in-loop -- the second try is after the first refusal.
      const bad = await post(port, voiceInk(""), KEYS.bad);
      assert.equal(bad.status, 401);
      assert.equal(codeOf(bad.text), "invalid_client_key");
    }
    assert.equal(reached().length, 1);
    assert.deepEqual(asked, []);
  });
});

test("a key the proxy cannot check gets no clean-up", async () => {
  await withCleanup({ proxyBroken: true }, async ({ asked, port }) => {
    const answer = await post(port, voiceInk(""));
    assert.equal(answer.status, 503);
    assert.equal(codeOf(answer.text), "key_unchecked");
    assert.equal(answer.retryAfter, "10");
    assert.deepEqual(asked, []);
  });
});

test("a key gets 60 clean-ups a minute, then is told when to come back", async () => {
  await withCleanup({}, async ({ asked, port }) => {
    for (let round = 0; round < 60; round += 1) {
      // oxlint-disable-next-line no-await-in-loop -- counted one after another.
      const answer = await post(port, voiceInk(""));
      assert.equal(answer.status, 200);
    }
    const answer = await post(port, voiceInk(""));
    assert.equal(answer.status, 429);
    assert.equal(codeOf(answer.text), "rate_limited");
    assert.ok(Number(answer.retryAfter) > 0);
    assert.equal(asked.length, 60);
  });
});

test("a clean-up that is too large hears so, and reaches nobody", async () => {
  await withCleanup({}, async ({ asked, port, reached }) => {
    for (const megabytes of [2, 20]) {
      const context = "x".repeat(megabytes * 1024 * 1024);
      // oxlint-disable-next-line no-await-in-loop -- one after another on one door.
      const answer = await post(port, {
        model: "voice-cleanup",
        messages: [{ content: `${context}${RAW}`, role: "user" }],
      });
      assert.equal(answer.status, 413);
      assert.equal(codeOf(answer.text), "request_too_large");
    }
    assert.deepEqual(asked, []);
    assert.deepEqual(reached(), []);
  });
});

test("after a clean-up that is too large, the same connection takes the next request", async () => {
  await withCleanup({}, async ({ port }) => {
    const agent = new Agent({ keepAlive: true, maxSockets: 1 });
    // Everything is sent before the answer is read, as many clients do.
    const send = async (body: string) => {
      const req = request({
        agent,
        headers: {
          authorization: `Bearer ${KEYS.narrow}`,
          "content-length": Buffer.byteLength(body),
          "content-type": "application/json",
        },
        host: "127.0.0.1",
        method: "POST",
        path: PATH,
        port,
      });
      const sent = once(req, "finish");
      const answered = responseOf(req);
      req.end(body);
      await sent;
      const res = await answered;
      res.resume();
      await once(res, "end");
      return { socket: req.socket, status: res.statusCode };
    };
    try {
      const large = await send(
        JSON.stringify({
          model: "voice-cleanup",
          messages: "x".repeat(20 * 1024 * 1024),
        })
      );
      assert.equal(large.status, 413);
      const next = await send(JSON.stringify(voiceInk("")));
      assert.equal(next.status, 200);
      assert.equal(next.socket, large.socket);
    } finally {
      agent.destroy();
    }
  });
});

test("a caller that hangs up ends the wait, and its turn says so", async () => {
  const events = await withCleanup(
    { voice: () => Effect.never },
    async (door) => {
      const stop = new AbortController();
      const waiting = post(door.port, voiceInk(""), KEYS.narrow, stop.signal);
      await until("Voice to be asked", () => door.asked.length === 1);
      stop.abort();
      await assert.rejects(waiting);
      await until("the turn", () => turnsOf(door.events).length === 1);
    }
  );
  assert.match(JSON.stringify(turnsOf(events)), /"outcome":"client-gone"/u);
});

const OTHERS = [
  '{"model":"gpt-6","messages":[{"role":"user","content":"voice-cleanup"}]}',
  '{ "messages":[ {"role":"user","content":"ü €"} ],\n "stream":true, "model" : "gpt-6" }',
  '{"messages":[]}',
  "not json",
] as const;
const others = async (port: number) => {
  const headers = [
    ...bearer(KEYS.narrow),
    "Content-Type: application/json",
    "X-Session-ID: made-up",
    "Accept: */*",
  ];
  const answers = [];
  for (const body of OTHERS) {
    for (const path of [PATH, `${PATH}?x=1`, "/v1/responses"]) {
      // oxlint-disable-next-line no-await-in-loop -- in order, to compare request by request.
      const answer = await raw(port, path, headers, "POST", body);
      // The time of the answer is the one thing that may differ.
      answers.push({ ...answer, headers: { ...answer.headers, date: "" } });
    }
  }
  return answers;
};

test("every other request reaches the proxy byte for byte as with the setting off", async () => {
  const seen: { answers: unknown; sent: readonly string[] }[] = [];
  for (const on of [false, true]) {
    // oxlint-disable-next-line no-await-in-loop -- one door at a time.
    await withCleanup({ on }, async ({ asked, port, reached }) => {
      const answers = await others(port);
      seen.push({ answers, sent: reached() });
      assert.deepEqual(asked, []);
    });
  }
  const [off, on] = seen;
  assert.ok(off !== undefined);
  assert.equal(off.sent.length, OTHERS.length * 3);
  assert.deepEqual(on, off);
  const text = Buffer.from(OTHERS[1]).toString("latin1");
  assert.ok(off.sent[3]?.endsWith(`\r\n\r\n${text}`) === true);
});

test("with the setting off the name is a model like any other", async () => {
  await withCleanup({ on: false }, async ({ asked, port, reached }) => {
    const answer = await post(port, voiceInk(""));
    assert.equal(answer.text, '{"id":"from-the-proxy"}');
    assert.equal(reached().length, 1);
    assert.deepEqual(asked, []);
    const list = await raw(port, "/v1/models", bearer(KEYS.narrow));
    assert.equal(list.text, LIST);
  });
});

test("the model is listed while it can be used, packed list or not, and only in OpenAI's format", async () => {
  await withCleanup({}, async ({ port }) => {
    const listed = LIST.replace(
      '"object":"model"}',
      '"object":"model"},{"id":"voice-cleanup","object":"model","created":0,"owned_by":"iii"}'
    );
    for (const more of [[], ["Accept-Encoding: gzip"]]) {
      // oxlint-disable-next-line no-await-in-loop -- one list after another.
      const list = await raw(port, "/v1/models", [
        ...bearer(KEYS.narrow),
        ...more,
      ]);
      assert.equal(list.text, listed);
      assert.equal(list.headers["content-encoding"], undefined);
      assert.equal(
        list.headers["content-length"],
        String(Buffer.byteLength(listed))
      );
    }
    const anthropic = await raw(port, "/v1/models", [
      ...bearer(KEYS.narrow),
      "Anthropic-Version: 2023-06-01",
    ]);
    assert.equal(anthropic.text, LIST);
    const codex = await raw(
      port,
      "/v1/models?client_version=1",
      bearer(KEYS.narrow)
    );
    assert.equal(codex.text, LIST);
  });
});

const cap = {
  endpoints: [PATH],
  label: "Dictation",
  models: ["voice-cleanup"],
  period: "day",
  sha256: createHash("sha256").update(KEYS.narrow).digest("hex"),
  timeZone: "UTC",
} as const;

test.each([
  [true, ["voice-cleanup"]],
  [false, ["example"]],
] as const)(
  "the door's own model follows the same list when allowed is %s",
  async (_allowed, models) => {
    await withCleanup(
      { caps: [{ ...cap, models, requests: 0 }] },
      async ({ port }) => {
        const response = await raw(port, "/v1/models", bearer(KEYS.narrow));
        assert.equal(response.status, 200);
        const read = Schema.decodeUnknownSync(
          Schema.fromJsonString(
            Schema.Struct({
              data: Schema.Array(Schema.Struct({ id: Schema.String })),
            })
          )
        );
        assert.deepEqual(
          read(response.text).data.map(({ id }) => id),
          models
        );
      }
    );
  }
);

test("a key capped by requests spends one per clean-up, then waits for the next day", async () => {
  await withCleanup(
    { caps: [{ ...cap, requests: 2 }] },
    async ({ asked, port, reached }) => {
      const statuses: number[] = [];
      for (let round = 0; round < 3; round += 1) {
        // oxlint-disable-next-line no-await-in-loop -- each spends one of the day's.
        const answer = await post(port, voiceInk(""));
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
  ["another model", { ...cap, models: ["example"], requests: 5 }],
  ["another path", { ...cap, endpoints: ["/v1/responses"], requests: 5 }],
] as const)(
  "a key capped to %s gets no clean-up and spends nothing",
  async (_what, entry) => {
    await withCleanup(
      { caps: [{ ...entry, showPoolLimits: true }] },
      async ({ asked, port, reached }) => {
        const answer = await post(port, voiceInk(""));
        assert.equal(answer.status, 403);
        assert.partialDeepStrictEqual(JSON.parse(answer.text), {
          type: "error",
          error: { type: "permission_error", code: "cap_not_allowed" },
        });
        assert.deepEqual(asked, []);
        assert.deepEqual(reached(), []);
        const limits = await raw(port, "/v1/iii/limits", bearer(KEYS.narrow));
        assert.ok(limits.status === 503 || /"requests":0/u.test(limits.text));
      }
    );
  }
);

test("a capped key's other models are relayed and counted as before", async () => {
  await withCleanup(
    { caps: [{ ...cap, models: ["voice-cleanup", "example"], requests: 1 }] },
    async ({ port, reached }) => {
      const body = { messages: [], model: "example" };
      const other = await post(port, body);
      assert.equal(other.status, 200);
      assert.ok(reached()[0]?.endsWith(JSON.stringify(body)) === true);
      const spent = await post(port, voiceInk(""));
      assert.equal(spent.status, 429);
    }
  );
});
