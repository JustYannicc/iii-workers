import assert from "node:assert/strict";

import { Effect, Schema } from "effect";
import { CallFailed } from "iii-effect";
import { test } from "vitest";

import { settings } from "../src/settings.ts";
import {
  answer,
  envelope,
  inbound,
  offer,
  outbound,
  returns,
  trip,
} from "./fixtures.ts";
import {
  advance,
  begin,
  instant,
  pass,
  prices,
  status,
  stop,
} from "./price-worker.ts";

test("the cheapest total must cross strictly below, and a rise arms the next alert", async () => {
  const { priced, run, told, world } = prices();
  await run(
    Effect.gen(function* crossing() {
      const started = yield* begin();
      assert.deepEqual(started.thing, {
        ...trip,
        adults: 1,
        cabin: "economy",
        currency: "CHF",
        under: 150,
      });
      yield* priced(150);
      assert.deepEqual(told, []);
      advance(12, 1);
      world.reply = envelope([{ ...offer, price: 180 }, offer]);
      yield* pass;
      const low = (yield* status()).snapshot;
      assert.deepEqual(low, {
        ...trip,
        under: 150,
        currency: "CHF",
        askedAt: instant(),
        travelDay: false,
        hasPrice: true,
        last: {
          askedAt: instant(),
          price: 100,
          isUnder: true,
          bookingUrl: offer.bookingUrl,
          outbound: {
            departureTime: outbound.departureTime,
            arrivalTime: outbound.arrivalTime,
            airlines: [{ carrier: "XY", carrierName: "Example Air" }],
          },
        },
      });
      yield* priced(90);
      const { last } = (yield* status()).snapshot;
      advance(12, 1);
      world.reply = envelope([{ ...offer, price: -1 }]);
      yield* pass;
      assert.partialDeepStrictEqual((yield* status()).snapshot, {
        hasPrice: false,
        askedAt: instant(),
        last,
      });
      yield* priced(110);
      assert.deepEqual(told, [["under_the_limit"]]);
      yield* priced(150);
      assert.deepEqual(told, [["under_the_limit"]]);
      yield* priced(149);
      assert.deepEqual(told, [["under_the_limit"], ["under_the_limit"]]);
    })
  );
});

test("already under at the start is answered without an alert, with both legs", async () => {
  const { run, sent, told, world } = prices();
  world.reply = envelope([{ ...offer, inbound }]);
  await run(
    Effect.gen(function* alreadyLow() {
      const { snapshot } = yield* begin("one", {
        returns,
        adults: 2,
        maxStops: 0,
        cabin: "first",
      });
      assert.equal(snapshot.last?.isUnder, true);
      assert.deepEqual(snapshot.last.inbound, {
        departureTime: inbound.departureTime,
        arrivalTime: inbound.arrivalTime,
        airlines: [{ carrier: "AB", carrierName: "Air Example" }],
      });
      assert.doesNotMatch(
        JSON.stringify(snapshot),
        /flightNumber|hidden|stops|segments/u
      );
      advance(12, 1);
      yield* pass;
      assert.deepEqual(told, []);
      assert.equal(sent.length, 2);
      assert.partialDeepStrictEqual(sent[0], {
        adults: 2,
        max_sector_stopovers: 0,
        cabinClass: "F",
        returnDate: "02/03/2096",
      });
    })
  );
});

test("limits share a search on concurrent starts, refresh, manual passes, observer return and restart", async () => {
  const { run, sent, told, world } = prices();
  await run(
    Effect.gen(function* shared() {
      const [one, two] = yield* Effect.all(
        [
          begin(),
          begin("two", {
            under: 200,
            currency: "CHF",
            adults: 1,
            cabin: "economy",
          }),
        ],
        { concurrency: 2 }
      );
      assert.equal(one.snapshot.last?.isUnder, false);
      assert.equal(two.snapshot.last?.isUnder, true);
      assert.equal(sent.length, 1);
      advance(1);
      yield* begin();
      yield* pass;
      world.observed = false;
      yield* pass;
      world.observed = true;
      assert.equal((yield* pass).looked, 2);
      assert.equal(sent.length, 1);
    })
  );
  await run(
    Effect.gen(function* restart() {
      assert.equal((yield* pass).looked, 2);
      advance(10);
      yield* begin();
      assert.equal(sent.length, 1);
      world.reply = envelope([offer]);
      advance(1);
      yield* begin("three", { under: 125 });
      assert.equal(sent.length, 2);
      advance(11, 1);
      yield* pass;
      yield* begin("two", { under: 200 });
      assert.equal(sent.length, 2);
      assert.deepEqual(told, [["under_the_limit"]]);
      yield* stop();
      yield* begin();
      assert.equal(sent.length, 2);
    })
  );
});

test("a change of default currency never reinterprets a limit", async () => {
  const { current, run, sent, world } = prices();
  await run(
    Effect.gen(function* currency() {
      yield* begin();
      current.currency = "EUR";
      assert.equal((yield* begin()).thing.currency, "CHF");
      advance(12, 1);
      yield* pass;
      assert.equal((yield* status()).snapshot.currency, "CHF");
      world.reply = { content: [], structuredContent: answer([], "EUR") };
      assert.equal((yield* begin("two")).thing.currency, "EUR");
      assert.equal(sent.length, 3);
      assert.partialDeepStrictEqual(sent[1], { currency: "CHF" });
      assert.partialDeepStrictEqual(sent[2], { currency: "EUR" });
    })
  );
});

const failure = (code: string) =>
  new CallFailed({
    code,
    functionId: "mcp::kiwi::search-flight",
    message: "hidden",
  });

test("timeouts never count toward giving up", async () => {
  const { run, sent, told, world } = prices();
  await run(
    Effect.gen(function* outages() {
      const { snapshot } = yield* begin();
      for (const code of ["TIMEOUT", "TIMEOUT"]) {
        advance(12, 1);
        world.reply = failure(code);
        yield* pass;
        const result = yield* status();
        assert.match(result.health.last_error ?? "", /No answer/u);
        assert.equal(result.health.failures, 0);
        assert.deepEqual(result.snapshot, snapshot);
        assert.equal((yield* Effect.flip(begin()))._tag, "WatchUnreadable");
      }
      assert.deepEqual(told, []);
    })
  );
  const late = await run(Effect.flip(begin("two")));
  assert.equal(late._tag, "WatchUnreadable");
  assert.equal(sent.length, 3);
});

test("eight refusals end with an unreadable event, with no vendor text or fare", async () => {
  const { events, run, world } = prices();
  await run(
    Effect.gen(function* refusals() {
      const { snapshot } = yield* begin();
      const refusal = { content: [], isError: true };
      const replies = [
        [failure("function_not_found"), /approve/u],
        [failure("FORBIDDEN"), /approve/u],
        [{ content: [], structuredContent: { error: "hidden" } }, /refused/u],
        [
          { content: [], structuredContent: answer([offer], "EUR") },
          /currency/u,
        ],
        [failure("invocation_failed"), /refused/u],
        [failure("invocation_failed"), /refused/u],
        [refusal, /refused/u],
        [refusal, /refused/u],
      ] as const;
      for (const [index, [reply, reason]] of replies.entries()) {
        assert.deepEqual(events, []);
        advance(12, 1);
        world.reply = reply;
        yield* pass;
        const result = yield* status();
        assert.match(result.health.last_error ?? "", reason);
        assert.equal(result.health.failures, index + 1);
        assert.deepEqual(result.snapshot, snapshot);
      }
      assert.equal((yield* status()).stopped_because, "unreadable");
      assert.equal(events.length, 1);
      assert.partialDeepStrictEqual(events[0], {
        final_event: true,
        stopped_because: "unreadable",
        items: [],
      });
    })
  );
});

test("one failed search counts once for each watch, also when its chat comes back", async () => {
  const { run, sent, world } = prices();
  await run(
    Effect.gen(function* once() {
      yield* begin();
      yield* begin("two", { under: 200 });
      advance(12, 1);
      world.reply = failure("invocation_failed");
      yield* pass;
      for (let back = 0; back < 9; back += 1) {
        world.observed = false;
        yield* pass;
        world.observed = true;
        advance(0, 31);
        yield* pass;
      }
      for (const id of ["one", "two"]) {
        const { health, status: state } = yield* status(id);
        assert.equal(state, "active");
        assert.equal(health.failures, 1);
        assert.match(health.last_error ?? "", /refused/u);
      }
      assert.equal(sent.length, 2);
    })
  );
});

test("looks by the clock alone ask Kiwi again each time, however late an answer was saved", async () => {
  const { run, sent } = prices();
  await run(
    Effect.gen(function* byTheClock() {
      yield* begin();
      for (let half = 0; half < 4; half += 1) {
        advance(12);
        yield* pass;
        assert.equal(sent.length, half + 1);
        advance(0, 1);
        yield* pass;
        assert.equal(sent.length, half + 2);
      }
    })
  );
});

test("losing the answer before saving it leaves the reservation across a restart", async () => {
  const { run, sent, world } = prices();
  world.loseAnswer = true;
  const lost = await run(Effect.flip(begin()));
  assert.equal(lost._tag, "WatchUnreadable");
  world.loseAnswer = false;
  advance(11);
  const early = await run(Effect.flip(begin("two")));
  assert.equal(early._tag, "WatchUnreadable");
  assert.equal(sent.length, 1);
  advance(2);
  const started = await run(begin());
  assert.equal(started.status, "active");
  assert.equal(sent.length, 2);
});

test("ten trips fit, another limit fits, and stopping the only watch frees a place", async () => {
  const { run, sent } = prices();
  await run(
    Effect.gen(function* capacity() {
      for (let adults = 1; adults <= 9; adults += 1) {
        yield* begin(`party-${adults}`, { adults });
      }
      const attempts = yield* Effect.all(
        [
          Effect.result(begin("ten", { maxStops: 1 })),
          Effect.result(begin("eleven", { maxStops: 2 })),
        ],
        { concurrency: 2 }
      );
      const refused = attempts.filter((result) => result._tag === "Failure");
      assert.equal(refused.length, 1);
      const error = refused[0]?.failure;
      assert.ok(error?._tag === "WatchUnreadable");
      assert.match(error.reason, /unwatch/u);
      yield* begin("another", { under: 125 });
      assert.equal(sent.length, 10);
      yield* stop("party-9");
      yield* begin("new", { maxStops: 3 });
      assert.equal(sent.length, 11);
    })
  );
});

test("no text, bad dates or nonpositive limits reach Kiwi", async () => {
  const { run, sent } = prices();
  await run(
    Effect.gen(function* invalid() {
      for (const fields of [
        { from: "Paris" },
        { to: "lis" },
        { under: 0 },
        { under: -1 },
        { under: 149.5 },
        { departs: "2096-02-30" },
        { returns: "2096-02-28" },
        { currency: "€" },
      ]) {
        assert.equal(
          (yield* Effect.result(begin("one", fields)))._tag,
          "Failure"
        );
      }
      assert.deepEqual(sent, []);
    })
  );
});

test("longer intervals apply to starts and 0 also stops checks on observer return", async () => {
  const { run, sent, current, world } = prices();
  assert.equal(current.checkEveryHours, 12);
  assert.equal(
    Schema.is(settings.schema)({ ...current, checkEveryHours: 11 }),
    false
  );
  current.checkEveryHours = 24;
  await run(
    Effect.gen(function* interval() {
      yield* begin();
      advance(13);
      yield* begin();
      assert.equal(sent.length, 1);
      current.checkEveryHours = 0;
      advance(24);
      world.observed = false;
      yield* pass;
      world.observed = true;
      yield* pass;
      assert.match((yield* status()).health.last_error ?? "", /off/u);
      assert.equal((yield* Effect.flip(begin("two")))._tag, "WatchUnreadable");
      assert.equal(sent.length, 1);
    })
  );
});

test("a last search before midnight UTC and no search from the travel day on", async () => {
  const { run, sent, told, world } = prices();
  const midnight = Date.parse(instant().slice(0, 10)) + 48 * 3_600_000;
  const day = new Date(midnight).toISOString().slice(0, 10);
  advance((midnight - Date.parse(instant())) / 3_600_000 - 13);
  await run(
    Effect.gen(function* departure() {
      yield* begin("one", { departs: day });
      advance(12, 1);
      yield* pass;
      assert.equal((yield* status()).status, "active");
      assert.equal(sent.length, 2);
      world.observed = false;
      yield* pass;
      advance(1);
      world.observed = true;
      yield* pass;
      assert.deepEqual(told, [["travel_day"]]);
      assert.partialDeepStrictEqual(yield* status(), {
        status: "completed",
        stopped_because: "done",
        snapshot: { travelDay: true },
      });
      assert.equal((yield* begin("two", { departs: day })).status, "completed");
      assert.equal(sent.length, 2);
    })
  );
});
