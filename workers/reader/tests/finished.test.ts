import assert from "node:assert/strict";

import { Deferred, Effect } from "effect";
import { TestClock } from "effect/testing";
import { waitFor } from "iii-effect";
import type { TestLayerOptions } from "iii-effect";
import { test } from "vitest";

import { onReadFinished } from "../src/contracts.ts";
import { readingId } from "../src/link.ts";
import { html, makeWorld, mediaFailed, page, prose } from "./harness.ts";

const link = "https://example.org/private/recording?token=secret";
const video = "https://www.youtube.com/watch?v=jNQXAC9IVRw";

const observe = () => {
  const sent: unknown[] = [];
  const received: unknown[] = [];
  const intercept: NonNullable<TestLayerOptions["intercept"]> = (
    request,
    proceed
  ) => {
    if (request.functionId !== onReadFinished.id) {
      return proceed;
    }
    sent.push({ dispatch: request.dispatch, payload: request.payload });
    return proceed.pipe(
      Effect.tap((answer) =>
        Effect.sync(() => {
          received.push(answer);
        })
      )
    );
  };
  const expectOne = async (
    expected: Omit<typeof onReadFinished.input.Type, "at" | "event_id">
  ) => {
    await Effect.runPromise(
      waitFor("the reader's event", () => received.length > 0)
    );
    const [answer] = received;
    assert.ok(answer && typeof answer === "object" && "at" in answer);
    assert.ok(typeof answer.at === "string");
    assert.equal(new Date(answer.at).toISOString(), answer.at);
    const payload = {
      ...expected,
      at: answer.at,
      event_id: `reader:finished:${expected.id}`,
    };
    assert.deepEqual(sent, [{ dispatch: "remote", payload }]);
    assert.deepEqual(received, [payload]);
  };
  return { expectOne, intercept, sent };
};

test("two callers told working get one event after their text is ready", async (t) => {
  assert.equal(onReadFinished.private, true);
  const events = observe();
  const held = Deferred.makeUnsafe<void>();
  const world = await makeWorld(t, {
    fetch: () => Deferred.await(held).pipe(Effect.as(page(html(prose(300))))),
    intercept: events.intercept,
  });
  const poll = async () => {
    const got = await world.ask({ link, wait_seconds: 0 });
    assert.ok(got._tag === "Success" && got.success.status === "working");
    return got.success;
  };
  const [first, second] = await Promise.all([poll(), poll()]);
  assert.equal(first.id, second.id);
  assert.notEqual(first.id, readingId(link));
  assert.ok(first.hint.includes(first.id));
  assert.ok(first.hint.includes(onReadFinished.id));
  assert.deepEqual(events.sent, []);
  Effect.runSync(Deferred.succeed(held, undefined));
  await events.expectOne({
    id: first.id,
    kind: "page",
    reason: null,
    status: "done",
  });
  assert.equal(world.kept.get(readingId(link))?.readId, first.id);
  const next = await world.ask({ link, wait_seconds: 0 });
  assert.ok(next._tag === "Success" && next.success.status === "done");
  assert.equal(next.success.cached, true);
  assert.equal(next.success.id, first.id);
  assert.equal(world.calls.fetched.length, 1);
  await world.stop();
  assert.equal(events.sent.length, 1);
});

test("a failed read announces only the reason, never the worker's words", async (t) => {
  const events = observe();
  const held = Deferred.makeUnsafe<void>();
  const world = await makeWorld(t, {
    intercept: events.intercept,
    media: () =>
      Deferred.await(held).pipe(
        Effect.andThen(Effect.fail(mediaFailed("no_captions", "private words")))
      ),
  });
  const got = await world.ask({ link: video, wait_seconds: 0 });
  assert.ok(got._tag === "Success" && got.success.status === "working");
  Effect.runSync(Deferred.succeed(held, undefined));
  await events.expectOne({
    id: got.success.id,
    kind: "video",
    reason: "no_text",
    status: "failed",
  });
  const next = await world.ask({ link: video, wait_seconds: 0 });
  assert.ok(next._tag === "Failure" && next.failure.reason === "no_text");
  assert.equal(world.calls.media.length, 1);
});

test("the read's own time limit raises a timeout even if nobody asks again", async (t) => {
  const events = observe();
  const world = await makeWorld(t, {
    fetch: () => Effect.never,
    intercept: events.intercept,
  });
  const got = await Effect.runPromise(
    Effect.gen(function* expireRead() {
      const first = yield* world.askEffect({ link, wait_seconds: 0 });
      yield* waitFor("the site request", () => world.calls.fetched.length > 0);
      yield* TestClock.adjust("3 hours");
      return first;
    }).pipe(Effect.provide(TestClock.layer()))
  );
  assert.ok(got._tag === "Success" && got.success.status === "working");
  await events.expectOne({
    id: got.success.id,
    kind: null,
    reason: "timeout",
    status: "failed",
  });
});

test("an immediate answer and a worker stopped mid-read raise nothing", async (t) => {
  const events = observe();
  const world = await makeWorld(t, {
    fetch: (url) =>
      url === link ? Effect.never : Effect.succeed(page(html(prose(300)))),
    intercept: events.intercept,
  });
  const quick = await world.ask({ link: "https://example.org/quick" });
  assert.ok(quick._tag === "Success" && quick.success.status === "done");
  const slow = await world.ask({ link, wait_seconds: 0 });
  assert.ok(slow._tag === "Success" && slow.success.status === "working");
  await Effect.runPromise(
    waitFor("the slow site request", () => world.calls.fetched.includes(link))
  );
  await world.stop();
  assert.deepEqual(events.sent, []);
});
