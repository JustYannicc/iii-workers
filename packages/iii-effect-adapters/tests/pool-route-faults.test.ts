// What goes wrong around the route proof: lost and unreadable answers, a slow
// lease, a line that flickers or swallows everything.
import assert from "node:assert/strict";

import { Deferred, Effect, Fiber } from "effect";
import { test } from "vitest";

import { during, pass, seen, withOffice } from "./support/office-route.ts";
import type { Address } from "./support/office-route.ts";
import { until } from "./support/wait.ts";

const silent = { ...seen, ok: false, address_seen: null, direct_address: null };

test("a lease check that takes long opens nothing on a proof that ended meanwhile", async () => {
  await withOffice(({ answer, count, ready, connect }) =>
    Effect.gen(function* waitForLease() {
      assert.equal(yield* ready, true);
      answer.verify = Effect.never;
      yield* pass(14);
      let checks = 0;
      answer.lease = Effect.suspend(() => {
        checks += 1;
        return checks === 2 ? Effect.sleep("10 seconds") : Effect.void;
      });
      const waiting = yield* Effect.forkChild(connect);
      yield* until("the second look at the lease", () => checks === 2);
      yield* pass(10);
      assert.equal(yield* Fiber.join(waiting), false);
      assert.equal(count.through, 0);
    })
  );
});

test("an answer that is no address neither ends a proof nor extends it", async () => {
  const parts: readonly Partial<Address>[] = [
    { address_seen: "" },
    { address_seen: "<html>" },
    { direct_address: "<html>" },
  ];
  await Promise.all(
    parts.map(async (part) => {
      await withOffice(({ answer, ready, connect, told }) =>
        Effect.gen(function* breakOff() {
          assert.equal(yield* ready, true);
          answer.verify = Effect.succeed({ ...seen, ok: false, ...part });
          yield* pass(14);
          assert.equal(yield* connect, true);
          assert.equal(yield* ready, true);
          yield* pass(1);
          assert.equal(yield* connect, false);
          assert.equal(yield* ready, false);
          assert.equal(told.at(-1), undefined);
        })
      );
    })
  );
});

test("an answer about another exit, or an address with a port, ends the proof", async () => {
  const none = { ok: false, address_seen: null, direct_address: null };
  const port = ":443";
  const parts: readonly Partial<Address>[] = [
    { ...none, exit_node: "second" },
    { ...none, exit_node: null },
    { ...none, route: "other" },
    { ok: false, address_seen: "<html>", exit_node: "second" },
    { ok: false, expected_by: "tailnet", direct_address: null },
    { ok: false, address_seen: `192.0.2.77${port}` },
    { ok: false, address_seen: `[2001:db8::7]${port}` },
    { ok: false, direct_address: `192.0.2.1${port}` },
  ];
  await Promise.all(
    parts.map(async (part) => {
      await withOffice(({ answer, ready, connect, told }) =>
        Effect.gen(function* answerWrong() {
          assert.equal(yield* ready, true);
          answer.verify = Effect.succeed({ ...seen, ...part });
          yield* pass(5);
          assert.equal(yield* connect, false, JSON.stringify(part));
          assert.equal(yield* ready, false);
          assert.equal(told.at(-1), undefined);
        })
      );
    })
  );
});

test("one status question without an answer refuses only the one who asked", async () => {
  await withOffice(({ answer, count, ready, connect, up }) =>
    Effect.gen(function* loseOne() {
      assert.equal(yield* ready, true);
      const lost = count.status + 60;
      answer.status = Effect.suspend(() =>
        count.status === lost ? Effect.fail("lost") : Effect.succeed(up)
      );
      const answers = yield* Effect.all(
        Array.from({ length: 56 }, () => connect),
        { concurrency: "unbounded" }
      );
      assert.equal(answers.filter((open) => !open).length, 1);
      assert.equal(count.through, 55);
      assert.equal(yield* ready, true);
      assert.equal(count.verify, 1);
    })
  );
});

test("while the worker is silent nothing opens, and a restarted one needs a new proof", async () => {
  await withOffice(({ answer, count, ready, restart, connect }) =>
    Effect.gen(function* silence() {
      assert.equal(yield* ready, true);
      answer.status = Effect.fail("away");
      assert.equal(yield* connect, false);
      assert.equal(yield* ready, false);
      yield* pass(3);
      assert.equal(count.verify, 1);
      restart();
      answer.verify = Effect.never;
      yield* pass(1);
      assert.equal(count.verify, 2);
      assert.equal(yield* during(4, ready), false);
      assert.equal(count.through, 0);
    })
  );
});

test("a line that flickers every second is asked about no more often", async () => {
  await withOffice(({ answer, count, ready, up }) =>
    Effect.gen(function* flap() {
      assert.equal(yield* ready, true);
      answer.verify = Effect.as(Effect.sleep("30 seconds"), silent);
      for (let second = 0; second < 60; second += 1) {
        answer.status = Effect.succeed({ ...up, up: false });
        assert.equal(yield* ready, false);
        answer.status = Effect.succeed(up);
        yield* pass(1);
      }
      // One every three seconds, the first one and one ahead of its time.
      assert.ok(count.verify <= 22, `${count.verify} fetches`);
    })
  );
});

test("a line that swallows everything unnoticed serves again within ten seconds of its return", async () => {
  await Promise.all(
    Array.from({ length: 15 }, (_, index) => index + 20).map(async (back) => {
      await withOffice(({ answer, ready, connect }) =>
        Effect.gen(function* comeBack() {
          assert.equal(yield* ready, true);
          answer.verify = Effect.as(Effect.sleep("15 seconds"), silent);
          yield* pass(back);
          assert.equal(yield* during(1, ready), false);
          answer.verify = Effect.succeed(seen);
          yield* pass(9);
          assert.equal(yield* connect, true, `back at ${back}`);
        })
      );
    })
  );
});

test("what hangs on a dead line does not hold up the next exit", async () => {
  await withOffice(({ answer, ready, connect, up }) =>
    Effect.gen(function* switchOver() {
      assert.equal(yield* ready, true);
      answer.verify = Effect.never;
      yield* pass(14);
      answer.status = Effect.succeed({
        ...up,
        since: 2,
        exit_node: { name: "second", online: true, in_use: true },
      });
      answer.verify = Effect.succeed({
        ...seen,
        exit_node: "second",
        address_seen: "192.0.2.3",
      });
      yield* pass(3);
      assert.equal(yield* connect, true);
    })
  );
});

test("a quick page is not called slow because the line has just come back", async () => {
  await withOffice(({ ready, restart, told }) =>
    Effect.gen(function* comeBack() {
      yield* pass(1);
      restart();
      assert.equal(yield* during(3, ready), true);
      assert.deepEqual(told, [undefined]);
    })
  );
});

test("a late answer is told for the newest check that waited for it", async () => {
  await withOffice(({ answer, ready, restart, told, up }) =>
    Effect.gen(function* waitTwice() {
      yield* pass(3);
      restart();
      answer.verify = Effect.never;
      assert.equal(yield* during(4, ready), false);
      const { status } = answer;
      answer.status = Effect.succeed({ ...up, up: false });
      assert.equal(yield* ready, false);
      const release = yield* Deferred.make<Address>();
      answer.verify = Deferred.await(release);
      answer.status = status;
      assert.equal(yield* during(4, ready), false);
      assert.deepEqual(told, ["checking", "office_route", "checking"]);
      yield* Deferred.succeed(release, silent);
      yield* pass(1);
      assert.equal(told.at(-1), "address_check");
    })
  );
});
