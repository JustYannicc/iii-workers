import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { Effect, Schema } from "effect";
import type { WideEvent } from "evlog";
import { CallFailed, testLayer } from "iii-effect";
import type { TestLayerOptions } from "iii-effect";
import { test } from "vitest";

import { deliver } from "../src/delivery.ts";
import type { Delivery } from "../src/outbox.ts";

const SentPayload = Schema.Struct({
  channel: Schema.String,
  client_msg_id: Schema.String,
  link_names: Schema.Boolean,
  mrkdwn: Schema.Boolean,
  parse: Schema.String,
  text: Schema.String,
  thread_ts: Schema.NullOr(Schema.String),
  unfurl_links: Schema.Boolean,
  unfurl_media: Schema.Boolean,
});
const SlackResponse = Schema.Struct({
  ok: Schema.Boolean,
  ts: Schema.optionalKey(Schema.String),
});
const response = Schema.decodeUnknownSync(SlackResponse)({
  ok: true,
  channel: "C01234567",
  ts: "1710000000.000200",
});

const config = {
  channel: "C01234567",
  modelsUrl: "https://example.org/pools",
  owner: "Ops Team",
  runbookUrl: "https://example.org/runbook",
};

const incidentDelivery = (overrides: Partial<Delivery> = {}): Delivery => {
  const eventId = overrides.eventId ?? randomUUID();
  return {
    attempt: 1,
    eventId,
    incidentId: randomUUID(),
    kind: "incident",
    leaseUntil: 1_800_000_000_000,
    owner: "task-a",
    payload: JSON.stringify({
      action: "opened",
      details: "Do not post account 01234567 or a user name",
      eventId,
      incidentId: "opaque-incident",
      key: "private-account-key",
      kind: "capacity",
      openedAt: 1_700_000_000_000,
      provider: "example",
      severity: "warning",
      updatedAt: 1_700_000_060_000,
    }),
    threadTs: null,
    ...overrides,
  };
};

const run = async (
  item: Delivery,
  intercept: NonNullable<TestLayerOptions["intercept"]>
) => {
  const events: WideEvent[] = [];
  const effect = deliver(item, config).pipe(
    Effect.provide(
      testLayer({
        name: "watch",
        intercept,
        onEvent: (event) => {
          events.push(event);
        },
      })
    )
  );
  return { events, result: await Effect.runPromise(effect) };
};

test("posts a plain incident through the stock function with stable retry id", async () => {
  const calls: unknown[] = [];
  const item = incidentDelivery();
  const { events, result } = await run(
    item,
    ({ functionId, payload: sent }) => {
      assert.equal(functionId, "slack::chat::post-message");
      calls.push(sent);
      return Effect.succeed(response);
    }
  );

  assert.deepEqual(result, { kind: "sent", threadTs: "1710000000.000200" });
  assert.equal(calls.length, 1);
  const sent = Schema.decodeUnknownSync(SentPayload)(calls[0]);
  assert.equal(sent.channel, config.channel);
  assert.equal(sent.client_msg_id, item.eventId);
  assert.equal(sent.mrkdwn, false);
  assert.equal(sent.link_names, false);
  assert.equal(sent.unfurl_links, false);
  assert.equal(sent.unfurl_media, false);
  assert.equal(sent.thread_ts, null);
  assert.equal(sent.text.includes("private-account-key"), false);
  assert.equal(sent.text.includes("01234567"), false);
  assert.equal(sent.text.includes("Do not post"), true);
  assert.equal(sent.text.includes("On-call: Ops Team"), true);
  assert.equal(sent.text.includes("<https://"), false);
  assert.equal(JSON.stringify(events).includes("private-account-key"), false);
});

test("replies to the stored root thread and returns the Slack reply timestamp", async () => {
  const calls: unknown[] = [];
  const item = incidentDelivery({
    kind: "recovery",
    payload: JSON.stringify({
      action: "recovered",
      eventId: randomUUID(),
      kind: "capacity",
      provider: "example",
      severity: "warning",
    }),
    threadTs: "1710000000.000001",
  });
  const payload = JSON.stringify({
    action: "recovered",
    eventId: item.eventId,
    kind: "capacity",
    provider: "example",
    severity: "warning",
  });
  const { result } = await run({ ...item, payload }, ({ payload: sent }) => {
    calls.push(sent);
    return Effect.succeed(response);
  });

  const sent = Schema.decodeUnknownSync(SentPayload)(calls[0]);
  assert.equal(sent.thread_ts, item.threadTs);
  assert.deepEqual(result, { kind: "sent", threadTs: "1710000000.000200" });
});

test("sanitizes digest text and suppresses Slack mention and link expansion", async () => {
  const calls: unknown[] = [];
  const item = incidentDelivery({
    kind: "digest",
    payload: JSON.stringify({
      kind: "digest",
      text: "Usage <@U123456789> user@example.com https://example.net/path",
    }),
  });
  const { result } = await run(item, ({ payload: sent }) => {
    calls.push(sent);
    return Effect.succeed(response);
  });

  const sent = Schema.decodeUnknownSync(SentPayload)(calls[0]);
  assert.equal(sent.mrkdwn, false);
  assert.equal(sent.unfurl_links, false);
  assert.equal(sent.link_names, false);
  assert.equal(sent.text.includes("U123456789"), false);
  assert.equal(sent.text.includes("user@example.com"), false);
  assert.equal(sent.text.includes("example.net"), false);
  assert.deepEqual(result, { kind: "sent", threadTs: "1710000000.000200" });
});

test("returns permanent failures for unsafe payloads and configuration", async () => {
  let calls = 0;
  const invalid = incidentDelivery({
    payload: JSON.stringify({ action: "opened" }),
  });
  const intercept: NonNullable<TestLayerOptions["intercept"]> = () => {
    calls += 1;
    return Effect.succeed(response);
  };
  const invalidResult = await Effect.runPromise(
    deliver(invalid, config).pipe(
      Effect.provide(testLayer({ name: "watch", intercept }))
    )
  );
  assert.deepEqual(invalidResult, { failure: "permanent", kind: "failed" });
  assert.equal(calls, 0);
});

test("does not acknowledge a Slack response without ok and a valid message timestamp", async () => {
  const item = incidentDelivery();
  const refused = Schema.decodeUnknownSync(SlackResponse)({
    ok: false,
    error: "channel_not_found",
  });
  const missingTs = Schema.decodeUnknownSync(SlackResponse)({ ok: true });
  const refusedResult = await run(item, () => Effect.succeed(refused));
  const missingTsResult = await run(item, () => Effect.succeed(missingTs));
  assert.deepEqual(refusedResult.result, {
    failure: "permanent",
    kind: "failed",
  });
  assert.deepEqual(missingTsResult.result, {
    failure: "permanent",
    kind: "failed",
  });
});

test("classifies throttling as retryable and channel refusal as permanent", async () => {
  const throttled = incidentDelivery();
  const throttledResult = await run(throttled, ({ functionId }) =>
    Effect.fail(
      new CallFailed({
        code: "invocation_failed",
        functionId,
        message: "slack chat.postMessage failed: ratelimited",
      })
    )
  );
  assert.deepEqual(throttledResult.result, {
    failure: "transient",
    kind: "failed",
  });

  const deniedResult = await run(throttled, ({ functionId }) =>
    Effect.fail(
      new CallFailed({
        code: "invocation_failed",
        functionId,
        message: "slack chat.postMessage failed: channel_not_found",
      })
    )
  );
  assert.deepEqual(deniedResult.result, {
    failure: "permanent",
    kind: "failed",
  });
});
