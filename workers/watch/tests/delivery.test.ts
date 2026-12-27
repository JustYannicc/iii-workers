import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { Clock, Effect, Schema } from "effect";
import { TestClock } from "effect/testing";
import type { WideEvent } from "evlog";
import { CallFailed, testLayer } from "iii-effect";
import type { TestLayerOptions } from "iii-effect";
import { test } from "vitest";

import { deliver } from "../src/delivery.ts";
import { guidanceExpiry } from "../src/notice.ts";
import type { Target } from "../src/notice.ts";
import type { Delivery } from "../src/outbox.ts";
import { parseWatchConfig } from "../src/policy-config.ts";

const config: Target = {
  functionId: "slack::chat::post-message",
  channel: "C01234567",
  owner: "Operations",
  signInUrl: "https://example.org/sign-in",
  runbookUrl: "https://example.org/runbook",
  providers: ["example"],
};
const response = { ok: true, channel: config.channel, ts: "1710000000.000200" };
const notice = {
  action: "opened",
  kind: "disconnected",
  severity: "critical",
  provider: "example",
  additional: null,
  guidanceUntil: null,
  reset: null,
};
const item = (payload: Schema.JsonObject = notice): Delivery => ({
  attempt: 1,
  eventId: randomUUID(),
  incidentId: randomUUID(),
  kind: "incident",
  leaseUntil: 1_800_000_000_000,
  owner: "task-a",
  payload: JSON.stringify(payload),
  threadTs: null,
});
const run = async (
  input: Delivery,
  intercept: NonNullable<TestLayerOptions["intercept"]>,
  slot?: string
) => {
  const events: WideEvent[] = [];
  const result = await Effect.runPromise(
    deliver(input, config, { slot }).pipe(
      Effect.provide(
        testLayer({
          name: "watch",
          intercept,
          onEvent: (event) => {
            events.push(event);
          },
        })
      )
    )
  );
  assert.doesNotMatch(JSON.stringify(events), /slot-a|private-marker/u);
  return result;
};
const sent = Schema.decodeUnknownSync(
  Schema.Struct({
    channel: Schema.String,
    text: Schema.String,
    thread_ts: Schema.optionalKey(Schema.String),
  }),
  { onExcessProperty: "error" }
);

test("uses only the stock fields, stable ids, a configured slot and a static sign-in link", async () => {
  const input = item();
  const calls: unknown[] = [];
  const result = await run(
    input,
    ({ functionId, payload }) => {
      assert.equal(functionId, config.functionId);
      calls.push(payload);
      return Effect.succeed(response);
    },
    "slot-a"
  );
  assert.deepEqual(result, { kind: "sent", threadTs: response.ts });
  assert.equal(calls.length, 1);
  const message = sent(calls[0]);
  assert.deepEqual(Object.keys(message).toSorted(), ["channel", "text"]);
  assert.equal(message.channel, config.channel);
  for (const value of [
    input.incidentId,
    input.eventId,
    "slot-a",
    config.signInUrl,
    config.runbookUrl,
    config.owner,
  ]) {
    assert.ok(value !== null && message.text.includes(value));
  }
});

test("replies to the original thread without repeating the configured slot", async () => {
  const input = {
    ...item({ ...notice, action: "recovered" }),
    kind: "recovery" as const,
    threadTs: "1710000000.000001",
  };
  const calls: unknown[] = [];
  const result = await run(
    input,
    ({ payload }) => {
      calls.push(payload);
      return Effect.succeed(response);
    },
    "slot-a"
  );
  assert.equal(result.kind, "sent");
  const message = sent(calls[0]);
  assert.equal(message.thread_ts, input.threadTs);
  assert.match(message.text, /Slot reconnected/u);
  assert.doesNotMatch(message.text, /slot-a|sign-in/u);
});

test("capacity has no invented calendar return or purchase suggestion", async () => {
  const calls: unknown[] = [];
  const post: NonNullable<TestLayerOptions["intercept"]> = ({ payload }) => {
    calls.push(payload);
    return Effect.succeed(response);
  };
  await run(item({ ...notice, kind: "capacity" }), post);
  await run(
    item({
      ...notice,
      kind: "capacity",
      severity: "warning",
      additional: 2,
      reset: Date.now() + 180_000,
      guidanceUntil: Date.now() + 120_000,
    }),
    post
  );
  await run(
    item({
      ...notice,
      kind: "capacity",
      additional: 2,
      reset: 1,
      guidanceUntil: 2,
    }),
    post
  );
  assert.doesNotMatch(sent(calls[2]).text, /additional|reset/u);
  assert.match(sent(calls[0]).text, /exhausted or near exhaustion/u);
  assert.doesNotMatch(sent(calls[0]).text, /reset|additional|cooldown/u);
  assert.match(
    sent(calls[1]).text,
    /low.*additional accounts: 2.*calendar reset/u
  );
});

test("never relays free text, legacy payloads or unconfigured providers", async () => {
  let calls = 0;
  const post = () => {
    calls += 1;
    return Effect.succeed(response);
  };
  const invalid = [
    item({ ...notice, details: "private-marker" }),
    item({ ...notice, provider: "private-marker" }),
    item({ ...notice, kind: "failures" }),
    item({ ...notice, kind: "budget" }),
    {
      ...item({ kind: "digest", text: "private-marker" }),
      kind: "digest" as const,
      incidentId: null,
    },
  ];
  const results = await Promise.all(
    invalid.map(async (input) => await run(input, post))
  );
  assert.ok(results.every((r) => r.kind === "failed"));
  assert.equal(calls, 0);
});

test("wrong channel, unreadable replies and errors all retry", async () => {
  const retry = { kind: "failed", failure: "transient" };
  const answers = [
    { ok: true },
    { ...response, ok: false },
    { ...response, channel: "COTHER" },
    { ...response, ts: "invalid" },
  ];
  const results = await Promise.all(
    answers.map(
      async (answer) => await run(item(), () => Effect.succeed(answer))
    )
  );
  for (const result of results) {
    assert.deepEqual(result, retry);
  }
  assert.deepEqual(
    await run(item(), ({ functionId }) =>
      Effect.fail(
        new CallFailed({
          functionId,
          code: "invocation_failed",
          message: "private-marker channel_not_found",
        })
      )
    ),
    retry
  );
});

test("requires the stock function, a channel id and static links", () => {
  const policy = {
    annualLimit: null,
    otherMonthlyUsd: 0,
    prices: [],
    zone: "UTC",
    weekStartsOn: 1,
  };
  const parse = (change: Readonly<Record<string, Schema.Json>>) =>
    parseWatchConfig(
      JSON.stringify({ delivery: { ...config, ...change }, policy })
    );
  assert.deepEqual(parse({})?.delivery, config);
  for (const change of [
    { functionId: "another::send" },
    { channel: "D12345" },
    { providers: ["pool"] },
    { providers: ["example", "example"] },
    { signInUrl: "https://example.org/?token=private" },
    { owner: "<@user>" },
    { token: "invalid" },
  ]) {
    assert.equal(parse(change), null);
  }
});

test("capacity advice expires with the oldest reading or an earlier reset", async () => {
  const at = 1_800_000_000_000;
  const route = {
    provider: "example",
    model: "test",
    account: "slot",
    observedAt: at - 60_000,
    connected: true,
    healthy: true,
    streams: 0,
    maxStreams: 1,
    billing: "quota" as const,
    windows: [],
  };
  const window = {
    bucket: "week",
    unit: "tokens",
    remaining: 100,
    limit: 100,
    periodMs: null,
    observedAt: at - 90_000,
    resetAt: null,
    reserved: 0,
    shared: false,
  };
  assert.equal(guidanceExpiry(at, [route]), at + 60_000);
  assert.equal(
    guidanceExpiry(at, [{ ...route, windows: [window] }]),
    at + 30_000
  );
  assert.equal(
    guidanceExpiry(at, [
      { ...route, windows: [{ ...window, resetAt: at + 20_000 }] },
    ]),
    at + 20_000
  );

  const calls: unknown[] = [];
  const message = item({
    ...notice,
    kind: "capacity",
    additional: 2,
    guidanceUntil: guidanceExpiry(at, [{ ...route, windows: [window] }]),
  });
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* retry() {
        const clock = yield* TestClock.make();
        const send = deliver(message, config).pipe(
          Effect.provideService(Clock.Clock, clock),
          Effect.provide(
            testLayer({
              name: "watch",
              intercept: ({ payload }) => {
                calls.push(payload);
                return Effect.succeed(
                  calls.length === 1 ? { ok: false } : response
                );
              },
            })
          )
        );
        yield* clock.setTime(at + 15_000);
        assert.equal((yield* send).kind, "failed");
        yield* clock.setTime(at + 45_000);
        assert.equal((yield* send).kind, "sent");
      })
    )
  );
  assert.match(sent(calls[0]).text, /additional accounts: 2/u);
  assert.doesNotMatch(sent(calls[1]).text, /additional accounts/u);
  assert.ok(sent(calls[1]).text.includes(message.eventId));
});

test("seal warnings give a UTC boundary and no slot or capacity advice", async () => {
  const warning = {
    action: "opened",
    kind: "usage_seals",
    severity: "warning",
    provider: "pool",
    since: Date.UTC(2025, 0, 1, 12, 15),
  };
  const calls: unknown[] = [];
  const post: NonNullable<TestLayerOptions["intercept"]> = ({ payload }) => {
    calls.push(payload);
    return Effect.succeed(response);
  };
  await run(item(warning), post, "slot-a");
  await run(
    {
      ...item({ ...warning, action: "recovered", since: null }),
      kind: "recovery",
      threadTs: response.ts,
    },
    post
  );
  await run(item({ ...warning, provider: "example" }), post);
  await run(item({ ...warning, since: null }), post);
  await run(item({ ...warning, since: warning.since + 1 }), post);
  await run(item({ ...warning, details: "private-marker" }), post);
  assert.equal(calls.length, 2);
  assert.match(
    sent(calls[0]).text,
    /No usage quarters sealed since 2025-01-01T12:15:00.000Z/u
  );
  assert.match(sent(calls[1]).text, /Usage sealing resumed/u);
  assert.equal(sent(calls[1]).thread_ts, response.ts);
  assert.doesNotMatch(
    JSON.stringify(calls),
    /slot-a|private-marker|sign-in|additional/u
  );
});

test("a stop after claiming a notice prevents a new receiver call", async () => {
  const stopping = new AbortController();
  const send = deliver(item(), config, undefined, undefined, stopping.signal);
  let called = false;
  stopping.abort();
  await Effect.runPromiseExit(
    send.pipe(
      Effect.provide(
        testLayer({
          name: "watch",
          intercept: () => {
            called = true;
            return Effect.succeed(response);
          },
        })
      )
    )
  );
  assert.equal(called, false);
});
