import assert from "node:assert/strict";

import { Schema } from "effect";
import { memoryState } from "iii-effect";
import { onTestFinished, test, vi } from "vitest";

import { CheckState, Disruption, WarningEvent } from "../src/contracts.ts";
import { linesOf } from "../src/disruptions.ts";
import { settings } from "../src/settings.ts";
import { watchDisruptions, watchOnce, watchWarnings } from "../src/watch.ts";
import { run, success } from "./stand-in.ts";
import type { Answer, Answers, Sent, SETTINGS } from "./stand-in.ts";

const notice = (id: string, lines: string) => ({
  author: "SBB",
  description: `Interrupted train service. ${lines} affected.`,
  enddatetime: "2099-12-11T17:17:00+00:00",
  link: `https://www.sbb.ch/en/notice/${id}`,
  published: "2099-12-11T13:25:33+00:00",
  startdatetime: "2099-12-11T14:17:00+00:00",
  title: `Interrupted service ${id}`,
});

test("a new notice is raised once, with its lines; the first check only remembers", async () => {
  const state = memoryState();
  let notices = [notice("1", "Line S9 is")];
  const answers = () => ({
    json: { results: notices, total_count: notices.length },
  });

  const first = await run(watchDisruptions, answers, {}, { state });
  assert.equal(success(first.result), 0);
  assert.equal(first.raised.length, 0);

  notices = [notice("2", "Lines S12, S24 and S33 are"), ...notices];
  const second = await run(watchDisruptions, answers, {}, { state });
  assert.equal(success(second.result), 1);
  assert.equal(second.raised[0]?.id, "swiss-open-data::on-disruption");
  const disruption = Schema.decodeUnknownSync(Disruption)(
    second.raised[0]?.payload
  );
  assert.deepEqual(disruption.lines, ["S12", "S24", "S33"]);

  const third = await run(watchDisruptions, answers, {}, { state });
  assert.equal(third.raised.length, 0);
});

const POINTS = [
  "point_id;point_type_id;station_abbr;postal_code;point_name;point_type_de;point_type_fr;point_type_it;point_type_en;point_height_masl;point_coordinates_lv95_east;point_coordinates_lv95_north;point_coordinates_wgs84_lat;point_coordinates_wgs84_lon",
  "725000;2;;7250;Klosters;PLZ;NPA;NPA;Postal code;1191.0;0;0;46.87;9.88",
  "300300;2;;3003;Bern;PLZ;NPA;NPA;Postal code;540.0;0;0;46.9467;7.4442",
].join("\n");

const alert = (identifier: string) => ({
  alert: {
    identifier,
    info: [
      {
        area: [
          {
            areaDesc: "Prättigau",
            polygon: ["46.8,9.8 46.9,9.8 46.9,9.95 46.8,9.95 46.8,9.8"],
          },
        ],
        event: "Heavy snowfall",
        expires: "2099-12-31T23:00:00+00:00",
        language: "en",
        parameter: [
          { value: "3; orange; Severe", valueName: "awareness_level" },
        ],
      },
    ],
    msgType: "Alert",
  },
});

test("a new warning is raised with the postcodes whose centre lies in its area", async () => {
  const state = memoryState();
  let feed = [alert("a")];
  const answers = (sent: Sent) =>
    sent.url.pathname.endsWith("meta_point.csv")
      ? { latin1: true, text: POINTS }
      : { json: { warnings: feed } };

  const first = await run(watchWarnings, answers, {}, { state });
  assert.equal(first.raised.length, 0);

  feed = [alert("b"), ...feed];
  const second = await run(watchWarnings, answers, {}, { state });
  assert.equal(second.raised.length, 1);
  const event = Schema.decodeUnknownSync(WarningEvent)(
    second.raised[0]?.payload
  );
  assert.equal(event.id, "b");
  assert.equal(event.level, 3);
  assert.deepEqual(event.postcodes, ["7250"]);
});

test("lines are read the way SBB writes them", () => {
  assert.deepEqual(
    linesOf("x. Lines TGV, IC1, IC5, R1 and S41 are affected. Allow"),
    ["TGV", "IC1", "IC5", "R1", "S41"]
  );
  assert.deepEqual(linesOf("Line S9 is affected."), ["S9"]);
  assert.deepEqual(linesOf("Betroffen ist niemand."), []);
});

/** A check whose raise fails succeeds, remembers nothing it could not raise, and raises it next time. */
const raisedAfterFailing = async (code: "TIMEOUT" | "FORBIDDEN") => {
  const state = memoryState();
  let notices = [notice("1", "Line S9 is")];
  const answers = () => ({
    json: { results: notices, total_count: notices.length },
  });
  await run(watchDisruptions, answers, {}, { state });
  notices = [notice("2", "Line S5 is"), ...notices];

  const failed = await run(
    watchDisruptions,
    answers,
    {},
    { failRaises: code, state }
  );
  assert.equal(success(failed.result), 0);
  assert.deepEqual(failed.tried, ["swiss-open-data::on-disruption"]);

  const retried = await run(watchDisruptions, answers, {}, { state });
  assert.equal(success(retried.result), 1);
  assert.equal(retried.raised.length, 1);
};

test("a notice whose event timed out is raised at the next check", async () => {
  await raisedAfterFailing("TIMEOUT");
});

test("a notice whose event the engine refused is raised at the next check", async () => {
  await raisedAfterFailing("FORBIDDEN");
});

test("a watch turned off forgets, so turning it on again only remembers", async () => {
  const state = memoryState();
  let notices = [notice("1", "Line S9 is")];
  const answers = () => ({
    json: { results: notices, total_count: notices.length },
  });
  await run(watchDisruptions, answers, {}, { state });

  await run(
    watchOnce(true),
    answers,
    { watch_disruptions_minutes: 0 },
    { state }
  );
  notices = [notice("2", "Line S5 is"), ...notices];
  const again = await run(
    watchOnce(true),
    answers,
    { watch_disruptions_minutes: 5 },
    { state }
  );
  success(again.result);
  assert.equal(again.raised.length, 0);
});

/** SBB's list with nothing in effect, its newest notice from today. */
const quiet = ({ url }: Sent): Answer =>
  url.searchParams.get("select") === "published"
    ? {
        json: {
          results: [{ published: new Date().toISOString() }],
          total_count: 1,
        },
      }
    : { json: { results: [], total_count: 0 } };

const minutes = (count: number) => {
  vi.setSystemTime(Date.now() + count * 60_000);
};

test("nothing is asked while nobody listens: a short silence loses no notice, a long one starts afresh", async () => {
  vi.useFakeTimers({ now: Date.now(), toFake: ["Date"] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const state = memoryState();
  let notices = [notice("1", "Line S9 is")];
  const answers = () => ({
    json: { results: notices, total_count: notices.length },
  });
  const tick = async (observed: boolean) => {
    minutes(5);
    const { raised, sent } = await run(
      watchOnce(false),
      answers,
      { watch_disruptions_minutes: 5 },
      { observed, state }
    );
    return { asked: sent.length > 0, raised: raised.length };
  };
  assert.deepEqual(await tick(true), { asked: true, raised: 0 });

  notices = [notice("2", "Line S5 is"), ...notices];
  assert.deepEqual(await tick(false), { asked: false, raised: 0 });
  minutes(30);
  assert.deepEqual(await tick(false), { asked: false, raised: 0 });
  assert.deepEqual(await tick(true), { asked: true, raised: 1 });

  notices = [notice("3", "Line S8 is"), ...notices];
  assert.deepEqual(await tick(false), { asked: false, raised: 0 });
  minutes(60);
  assert.deepEqual(await tick(false), { asked: false, raised: 0 });
  assert.deepEqual(await tick(true), { asked: true, raised: 0 });
  notices = [notice("4", "Line S7 is"), ...notices];
  assert.deepEqual(await tick(true), { asked: true, raised: 1 });
});

test("a new warning reaches whoever observes it on the settings the worker ships with", async () => {
  vi.useFakeTimers({ now: Date.now(), toFake: ["Date"] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const state = memoryState();
  const { watch_warnings_minutes } = Schema.decodeUnknownSync(settings.schema)(
    {}
  );
  let feed = [alert("a")];
  const answers = (sent: Sent) => {
    if (sent.url.pathname.endsWith("meta_point.csv")) {
      return { latin1: true, text: POINTS };
    }
    return sent.url.hostname === "feeds.meteoalarm.org"
      ? { json: { warnings: feed } }
      : quiet(sent);
  };
  const tick = async (observed: boolean) => {
    minutes(30);
    const { raised, sent } = await run(
      watchOnce(false),
      answers,
      { watch_warnings_minutes },
      { observed, state }
    );
    return {
      asked: sent.some(({ url }) => url.hostname === "feeds.meteoalarm.org"),
      raised: raised.map(({ id }) => id),
    };
  };
  assert.deepEqual(await tick(false), { asked: false, raised: [] });
  assert.deepEqual(await tick(true), { asked: true, raised: [] });

  feed = [alert("b"), ...feed];
  assert.deepEqual(await tick(true), {
    asked: true,
    raised: ["swiss-open-data::on-warning"],
  });
});

test("a watch turned off forgets once, not at every tick", async () => {
  const state = memoryState();
  // Watching on first, so this test starts from a watch that has not been forgotten.
  await run(
    watchOnce(true),
    quiet,
    { watch_disruptions_minutes: 5 },
    { state }
  );
  const off = { watch_disruptions_minutes: 0 };
  const first = await run(watchOnce(false), quiet, off, { state });
  const second = await run(watchOnce(false), quiet, off, { state });
  assert.equal(first.stateDeletes.length, 1);
  assert.equal(second.stateDeletes.length, 0);
});

test("forgetting that fails is tried again at the next tick, until it works", async () => {
  const state = memoryState();
  await run(
    watchOnce(true),
    quiet,
    { watch_disruptions_minutes: 5 },
    { state }
  );
  const off = { watch_disruptions_minutes: 0 };
  const failing = { failStateDeletes: true, state };
  const first = await run(watchOnce(false), quiet, off, failing);
  const second = await run(watchOnce(false), quiet, off, failing);
  const third = await run(watchOnce(false), quiet, off, { state });
  const fourth = await run(watchOnce(false), quiet, off, { state });
  assert.deepEqual(
    [first, second, third, fourth].map((each) => each.stateDeletes.length),
    [1, 1, 1, 0]
  );
  for (const each of [first, second, third, fourth]) {
    success(each.result);
  }
});

// The worker remembers in memory when it last checked, so each of these tests starts a week after the
// one before it.
let weeks = 0;

/** An observed worker whose clock moves five minutes with each tick, and the check states it told. */
const observedWorker = (only: Partial<typeof SETTINGS>) => {
  vi.useFakeTimers({ now: Date.now(), toFake: ["Date"] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  weeks += 1;
  minutes(weeks * 7 * 24 * 60);
  const state = memoryState();
  const ticks = async (
    count: number,
    answers: Answers,
    options: { readonly failRaises?: "TIMEOUT" } = {}
  ): Promise<CheckState[]> => {
    if (count === 0) {
      return [];
    }
    minutes(5);
    const { raised, result } = await run(watchOnce(false), answers, only, {
      ...options,
      state,
    });
    success(result);
    const told = raised
      .filter(({ id }) => id === "swiss-open-data::on-check-state")
      .map(({ payload }) => Schema.decodeUnknownSync(CheckState)(payload));
    return [...told, ...(await ticks(count - 1, answers, options))];
  };
  return ticks;
};

const WARNINGS_ONLY = {
  watch_disruptions_minutes: 0,
  watch_warnings_minutes: 30,
};
const feedOf = (sent: Sent): Answer =>
  sent.url.pathname.endsWith("meta_point.csv")
    ? { latin1: true, text: POINTS }
    : { json: { warnings: [alert("a")] } };
const down = (): Answer => ({ status: 503, text: "busy" });

test("warnings nobody can read for an hour are said once, and once that they can be read again", async () => {
  const ticks = observedWorker(WARNINGS_ONLY);
  assert.deepEqual(await ticks(1, feedOf), []);
  // The next look is due half an hour later, and fails; an hour after the one that worked, it is said.
  assert.deepEqual(await ticks(11, down), []);
  const [told, ...others] = await ticks(36, down);
  assert.deepEqual(others, []);
  assert.equal(told?.working, false);
  assert.equal(told.watches, "swiss-open-data::on-warning");
  assert.equal(Date.now() - Date.parse(told.last_read ?? ""), 47 * 5 * 60_000);
  assert.match(told.text, /can't tell .* the public service doesn't answer/u);
  assert.match(told.text, /nothing about whether there are any/u);

  const [again, ...more] = await ticks(12, feedOf);
  assert.deepEqual(more, []);
  assert.equal(again?.working, true);
  assert.equal(again.failing_since, told.failing_since);
  assert.notEqual(again.event_id, told.event_id);
});

const noPostcodes = (sent: Sent): Answer =>
  sent.url.pathname.endsWith("meta_point.csv")
    ? { status: 503, text: "busy" }
    : { json: { warnings: [alert("a")] } };

test("a check that reads the warnings and then fails is an outage too", async () => {
  const ticks = observedWorker(WARNINGS_ONLY);
  await ticks(1, feedOf);
  const told = await ticks(24, noPostcodes);
  assert.deepEqual(
    told.map(({ working }) => working),
    [false]
  );
});

test("an outage shorter than that is no news", async () => {
  const ticks = observedWorker(WARNINGS_ONLY);
  await ticks(1, feedOf);
  assert.deepEqual(await ticks(10, down), []);
  assert.deepEqual(await ticks(12, feedOf), []);
});

test("what couldn't be said for want of the engine is said at the next tick, once", async () => {
  const ticks = observedWorker(WARNINGS_ONLY);
  await ticks(1, feedOf);
  await ticks(20, down, { failRaises: "TIMEOUT" });
  const told = await ticks(6, down);
  assert.deepEqual(
    told.map(({ working }) => working),
    [false]
  );
});

const huge = (): Answer => ({ text: "x".repeat(6 * 1_048_576) });

test("an answer over the size limit is such an outage too", async () => {
  const ticks = observedWorker(WARNINGS_ONLY);
  await ticks(1, feedOf);
  const told = await ticks(14, huge);
  assert.equal(told.length, 1);
  assert.match(told[0]?.text ?? "", /too large/u);
});

const still = ({ url }: Sent): Answer =>
  url.searchParams.get("select") === "published"
    ? {
        json: {
          results: [{ published: "2026-11-17T15:44:46+00:00" }],
          total_count: 1,
        },
      }
    : { json: { results: [], total_count: 0 } };

test("whoever observes disruptions hears at once that SBB's list stands still, and that it goes on", async () => {
  const ticks = observedWorker({
    watch_disruptions_minutes: 5,
    watch_warnings_minutes: 0,
  });
  const told = await ticks(12, still);
  assert.deepEqual(
    told.map(({ watches, working }) => [watches, working]),
    [["swiss-open-data::on-disruption", false]]
  );
  assert.match(told[0]?.text ?? "", /nothing new for days/u);
  const again = await ticks(3, quiet);
  assert.deepEqual(
    again.map(({ working }) => working),
    [true]
  );
});
