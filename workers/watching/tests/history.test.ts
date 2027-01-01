// The watch history on iii's database worker (node:sqlite stand-in): recording plays as they
// move, merging what two routes report about one play, correcting, forgetting, and importing a
// service's own history without doubling or reviving anything.
import assert from "node:assert/strict";

import { Effect } from "effect";
import { call, implement } from "iii-effect";
import { unshownFields } from "person-approval/testing";
import { test } from "vitest";

import {
  correct,
  describeForget,
  forget,
  getPlay,
  importHistory,
  listHistory,
  NoSuchPlay,
  NotThatPlay,
  providerContracts,
  record,
  versionLive,
} from "../src/contracts.ts";
import type { Item, Play } from "../src/contracts.ts";
import { untilSettled, withWatching } from "../src/testing.ts";
import {
  approvedForget,
  fromSession,
  gate,
  withGate,
} from "./approved-forget.ts";

const film: Item = {
  duration_seconds: 6000,
  external_ids: { imdb: "tt0000001" },
  id: "101",
  kind: "movie",
  plays_in: "Plex on a home server",
  service: "plex",
  title: "A Film",
  url: "https://app.plex.tv/desktop#!/server/s/details?key=%2Flibrary%2Fmetadata%2F101",
};

test("a play is kept, moves on under its key, and finishes past nine tenths", async () => {
  const { raised, run } = withGate();
  const result = await run(
    Effect.gen(function* result() {
      const first = yield* call(record, {
        at: "2026-12-11T20:00:00Z",
        item: film,
        key: "session-1",
        position_seconds: 60,
      });
      const moved = yield* call(record, {
        at: "2026-12-11T20:30:00Z",
        item: film,
        key: "session-1",
        position_seconds: 1800,
      });
      const done = yield* call(record, {
        at: "2026-12-11T21:35:00Z",
        item: film,
        key: "session-1",
        position_seconds: 5500,
      });
      const listed = yield* call(listHistory, {});
      return { done, first, listed, moved };
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  const { done, first, listed, moved } = result.success;
  assert.equal(first.change, "started");
  assert.equal(moved.change, "progress");
  assert.equal(done.change, "finished");
  assert.equal(done.event.id, first.event.id);
  assert.equal(done.event.started_at, "2026-12-11T20:00:00Z");
  assert.equal(done.event.position_seconds, 5500);
  assert.ok(Math.abs((done.event.fraction ?? 0) - 5500 / 6000) < 1e-9);
  assert.equal(listed.events.length, 1);
  assert.deepEqual(
    raised.map(({ change }) => change),
    ["started", "progress", "finished"]
  );
});

test("a finished report from the service's history joins the play its session already kept", async () => {
  const { run } = withGate();
  const result = await run(
    Effect.gen(function* result() {
      yield* call(record, {
        at: "2026-12-11T20:10:00Z",
        item: film,
        key: "session-1",
        position_seconds: 600,
      });
      const joined = yield* call(record, {
        at: "2026-12-11T21:40:00Z",
        finished: true,
        item: film,
        key: "history-9",
        source: "import",
      });
      // The next evening is another play.
      const again = yield* call(record, {
        at: "2026-12-12T20:00:00Z",
        item: film,
        position_seconds: 10,
      });
      return { again, joined, listed: yield* call(listHistory, {}) };
    })
  );
  assert.ok(result._tag === "Success");
  assert.equal(result.success.joined.change, "finished");
  assert.equal(result.success.again.change, "started");
  assert.equal(result.success.listed.events.length, 2);
});

test("corrections stick, forgotten plays stay forgotten, and the list pages newest first", async () => {
  const { raised, run } = withGate();
  const result = await run(
    Effect.gen(function* result() {
      const plays = [];
      for (const [index, day] of ["10", "11", "12"].entries()) {
        plays.push(
          yield* call(record, {
            at: `2026-12-${day}T20:00:00Z`,
            item: { ...film, id: `${200 + index}` },
            position_seconds: 100,
          })
        );
      }
      const [oldest, middle, newest] = plays.map(({ event }) => event.id);
      const fixed = yield* call(correct, {
        finished: true,
        id: middle ?? "",
        note: "fell asleep, saw the end later",
      });
      // A service reporting the corrected play again does not undo the correction.
      const after = yield* call(record, {
        at: "2026-12-11T20:01:00Z",
        item: { ...film, id: "201" },
        position_seconds: 120,
      });
      yield* approvedForget(oldest);
      const gone = yield* Effect.flip(call(getPlay, { id: oldest ?? "" }));
      const first = yield* call(listHistory, { limit: 1 });
      const second = yield* call(listHistory, {
        cursor: first.next_cursor ?? "",
        limit: 1,
      });
      return { after, first, fixed, gone, newest, second };
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  const { after, first, fixed, gone, newest, second } = result.success;
  assert.equal(fixed.corrected, true);
  assert.equal(fixed.finished, true);
  // What the person corrected stays; what they did not still moves.
  assert.equal(after.event.finished, true);
  assert.equal(after.event.position_seconds, 120);
  assert.ok(gone instanceof NoSuchPlay);
  assert.equal(first.events[0]?.id, newest);
  assert.equal(second.events[0]?.item.id, "201");
  assert.equal(second.next_cursor, null);
  assert.ok(raised.some(({ change }) => change === "corrected"));
  assert.ok(raised.some(({ change }) => change === "forgotten"));
});

test("importing a service's history pages through it once, and leaves forgotten plays out", async () => {
  const plays: Play[] = Array.from({ length: 5 }, (_, index) => ({
    at: `2026-12-0${index + 1}T21:00:00Z`,
    finished: true,
    item: { ...film, id: `${300 + index}` },
    key: `h${index}`,
  }));
  const pages: { cursor?: string }[] = [];
  const history = implement(providerContracts("plex").history, (input) =>
    Effect.sync(() => {
      pages.push(input.cursor === undefined ? {} : { cursor: input.cursor });
      const from = Number(input.cursor ?? 0);
      const next = from + 2 < plays.length ? String(from + 2) : null;
      return {
        account: "default",
        next_cursor: next,
        plays: plays.slice(from, from + 2),
      };
    })
  );
  const { run } = withGate([history, versionLive("plex")]);
  const result = await run(
    Effect.gen(function* result() {
      const once = yield* call(importHistory, { service: "plex" });
      const listed = yield* call(listHistory, { service: "plex" });
      yield* approvedForget(listed.events[0]?.id);
      const twice = yield* call(importHistory, { service: "plex" });
      return { once, twice };
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success.once, {
    forgotten: 0,
    next_cursor: null,
    problems: [],
    read: 5,
    recorded: 5,
    updated: 0,
  });
  assert.deepEqual(result.success.twice, {
    forgotten: 1,
    next_cursor: null,
    problems: [],
    read: 5,
    recorded: 0,
    updated: 0,
  });
  assert.equal(pages.length, 6);
});

test("an import that stops before the oldest play says so, and goes on from there", async () => {
  const plays: Play[] = Array.from({ length: 5 }, (_, index) => ({
    at: `2026-12-0${9 - index}T21:00:00Z`,
    finished: true,
    item: { ...film, id: `${400 + index}` },
    key: `h${index}`,
  }));
  const asked: (string | undefined)[] = [];
  const history = implement(
    providerContracts("plex").history,
    ({ cursor, limit = 50, since }) =>
      Effect.sync(() => {
        asked.push(since);
        const from = Number(cursor ?? 0);
        const end = from + Math.min(limit, 2);
        return {
          account: "default",
          next_cursor: end < plays.length ? String(end) : null,
          plays: plays.slice(from, end),
        };
      })
  );
  const { run } = withGate([history, versionLive("plex")]);
  const since = "2026-12-01T00:00:00Z";
  const result = await run(
    Effect.gen(function* inParts() {
      const first = yield* call(importHistory, {
        most: 3,
        service: "plex",
        since,
      });
      const rest = yield* call(importHistory, {
        cursor: first.next_cursor ?? "",
        most: 3,
        service: "plex",
        since,
      });
      const { events } = yield* call(listHistory, { service: "plex" });
      return { first, kept: events.map(({ item }) => item.id), rest };
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  const { first, kept, rest } = result.success;
  assert.deepEqual([first.read, first.recorded], [3, 3]);
  assert.equal(first.next_cursor, "3");
  // Only the older two: nothing is read twice, and nothing is left behind.
  assert.deepEqual([rest.read, rest.recorded, rest.updated], [2, 2, 0]);
  assert.equal(rest.next_cursor, null);
  assert.deepEqual(kept, ["400", "401", "402", "403", "404"]);
  assert.deepEqual(asked, [since, since, since]);
});

test("a service that names the same place twice fails the import, and never has it read on or look done", async () => {
  let pages = 0;
  const stuck = implement(providerContracts("plex").history, () =>
    Effect.sync(() => {
      pages += 1;
      return { account: "default", next_cursor: "a", plays: [] };
    })
  );
  const { run } = withGate([stuck, versionLive("plex")]);
  // From the start the second page shows it; read on from there, the first one does.
  const results = await Promise.all([
    run(call(importHistory, { service: "plex" })),
    run(call(importHistory, { cursor: "a", service: "plex" })),
  ]);
  for (const result of results) {
    assert.ok(
      result._tag === "Failure" && result.failure._tag === "ServiceFailed"
    );
    assert.equal(result.failure.code, "unexpected");
  }
  // Two pages from the start and one from there: the place given is known as one already named.
  assert.equal(pages, 3);
});

test("an import says once what the service could not give, and how many plays have no time", async () => {
  const history = implement(providerContracts("plex").history, ({ cursor }) =>
    Effect.succeed({
      account: "default",
      incomplete: { code: "refused", reason: "one store is missing" },
      next_cursor: cursor === undefined ? "2" : null,
      plays: [
        {
          at: "2026-12-11T21:00:00Z",
          finished: true,
          item: { ...film, id: cursor ?? "1" },
        },
      ],
      skipped: cursor === undefined ? 1 : 2,
    })
  );
  const { run } = withGate([history, versionLive("plex")]);
  const result = await run(
    call(importHistory, { account: "home", service: "plex" })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success.recorded, 2);
  assert.deepEqual(result.success.problems, [
    {
      account: "home",
      code: "refused",
      message: "plex (refused): one store is missing",
      service: "plex",
    },
    {
      account: "home",
      code: "skipped",
      message:
        "plex gives too little to keep these plays, such as no time, so they were left out: 3",
      service: "plex",
    },
  ]);
});

test("importing from a service no worker serves names the function that is missing", async () => {
  const { run } = withGate();
  const result = await run(call(importHistory, { service: "gamma" }));
  assert.ok(result._tag === "Failure");
  assert.equal(result.failure._tag, "NoProvider");
});

const episode = (id: string): Item => ({
  ...film,
  duration_seconds: 1500,
  id,
  kind: "episode",
});

test("a key reused for the next item starts a new play instead of rewriting the last", async () => {
  const { run } = withGate();
  const result = await run(
    Effect.gen(function* result() {
      yield* call(record, {
        at: "2026-12-11T20:25:00Z",
        item: episode("e1"),
        key: "session:s1",
        position_seconds: 1400,
      });
      yield* call(record, {
        at: "2026-12-11T20:26:00Z",
        item: episode("e2"),
        key: "session:s1",
        position_seconds: 30,
      });
      return yield* call(listHistory, {});
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(
    result.success.events.map(({ finished, item }) => `${item.id}:${finished}`),
    ["e2:false", "e1:true"]
  );
});

test("forgetting an accidental start does not swallow the real play that follows", async () => {
  const { run } = withGate();
  const result = await run(
    Effect.gen(function* result() {
      const accident = yield* call(record, {
        at: "2026-12-11T20:01:00Z",
        item: film,
        key: "session:a",
        position_seconds: 20,
      });
      yield* approvedForget(accident.event.id);
      const real = yield* call(record, {
        at: "2026-12-11T20:30:00Z",
        item: film,
        key: "session:b",
        position_seconds: 60,
      });
      const end = yield* call(record, {
        at: "2026-12-11T22:10:00Z",
        finished: true,
        item: film,
        key: "history:9",
        source: "import",
      });
      // The forgotten start, reported again by its own key, stays forgotten.
      const again = yield* call(record, {
        at: "2026-12-11T20:02:00Z",
        item: film,
        key: "session:a",
        position_seconds: 80,
      });
      return { again, end, real, listed: yield* call(listHistory, {}) };
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success.real.change, "started");
  assert.equal(result.success.end.event.id, result.success.real.event.id);
  assert.equal(result.success.end.change, "finished");
  assert.equal(result.success.again.change, "unchanged");
  assert.equal(result.success.listed.events.length, 1);
});

test("two history entries of one item are two plays, even within the merge window", async () => {
  const { run } = withGate();
  // A history entry often comes without the item's length.
  const { duration_seconds: _length, ...short } = film;
  const result = await run(
    Effect.gen(function* result() {
      yield* call(record, {
        at: "2026-12-11T20:25:00Z",
        finished: true,
        item: short,
        key: "history:/a/1",
      });
      yield* call(record, {
        at: "2026-12-11T21:20:00Z",
        finished: true,
        item: short,
        key: "history:/a/2",
      });
      return yield* call(listHistory, {});
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success.events.length, 2);
});

test("two viewers of one film on one server keep two plays", async () => {
  const { run } = withGate();
  const result = await run(
    Effect.gen(function* result() {
      yield* call(record, {
        at: "2026-12-11T20:10:00Z",
        item: film,
        key: "session:x",
        position_seconds: 600,
        viewer: "1",
      });
      yield* call(record, {
        at: "2026-12-11T20:11:00Z",
        item: film,
        key: "session:y",
        position_seconds: 30,
        viewer: "5",
      });
      return yield* call(listHistory, {});
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(
    result.success.events
      .map(({ viewer }) => viewer ?? "")
      .toSorted((a, b) => a.localeCompare(b)),
    ["1", "5"]
  );
});

test("two reports of one new play arriving together make one play", async () => {
  const { run } = withGate();
  const report = {
    at: "2026-12-11T20:10:00Z",
    item: film,
    key: "session:z",
    position_seconds: 600,
  };
  const result = await run(
    Effect.gen(function* result() {
      yield* Effect.all(
        [
          call(record, report),
          call(record, { ...report, at: "2026-12-11T20:10:01Z" }),
        ],
        {
          concurrency: "unbounded",
        }
      );
      return yield* call(listHistory, {});
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success.events.length, 1);
});

test("a cursor that no page gave is refused as invalid input, not as a broken database", async () => {
  const { run } = withGate();
  const result = await run(call(listHistory, { cursor: "not-a-cursor" }));
  assert.ok(result._tag === "Failure");
  assert.equal(result.failure._tag, "CallFailed");
});

test("a forgotten play stays forgotten when its history entry arrives after it ended", async () => {
  const { run } = withGate();
  const result = await run(
    Effect.gen(function* forgottenThenEnded() {
      const start = yield* call(record, {
        at: "2026-12-11T20:10:00Z",
        item: film,
        key: "session:s",
        position_seconds: 600,
        started_at: "2026-12-11T20:00:00Z",
      });
      yield* approvedForget(start.event.id);
      // The session keeps reporting until the end, then the server's history names the play.
      yield* call(record, {
        at: "2026-12-11T21:40:00Z",
        item: film,
        key: "session:s",
        position_seconds: 5900,
        started_at: "2026-12-11T20:00:00Z",
      });
      const ended = yield* call(record, {
        at: "2026-12-11T21:41:00Z",
        finished: true,
        item: film,
        key: "history:/h/1",
        source: "import",
      });
      return { ended, listed: yield* call(listHistory, {}) };
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success.ended.change, "unchanged");
  assert.equal(result.success.listed.events.length, 0);
});

/** The film, seen that evening by one session at one place in it. */
const seenAt = (time: string, key: string, position: number) =>
  call(record, {
    at: `2026-12-11T${time}:00Z`,
    item: film,
    key,
    position_seconds: position,
  });

test("a forgotten film stays forgotten when it ran near its end and goes on earlier elsewhere", async () => {
  const { run } = withGate();
  const result = await run(
    Effect.gen(function* goesOnElsewhere() {
      const { event } = yield* seenAt("20:10", "session:s", 600);
      yield* approvedForget(event.id);
      yield* seenAt("21:32", "session:s", 5520);
      // Nobody said that it ended, so another device a little earlier in it is the same viewing.
      yield* seenAt("21:35", "session:t", 4800);
      return yield* call(listHistory, {});
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success.events, []);
});

test("restarting a film after finishing it is a new play, not progress on the old one", async () => {
  const { run } = withGate();
  const result = await run(
    Effect.gen(function* rewatch() {
      const first = yield* call(record, {
        at: "2026-12-11T20:35:00Z",
        finished: true,
        item: film,
        key: "history:/h/1",
        source: "import",
      });
      const again = yield* call(record, {
        at: "2026-12-11T21:00:30Z",
        item: film,
        key: "session:r",
        position_seconds: 30,
        started_at: "2026-12-11T21:00:00Z",
      });
      return { again, first };
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success.again.change, "started");
  assert.notEqual(result.success.again.event.id, result.success.first.event.id);
});

test("a play moved to another item still takes the reports its service sends for the first", async () => {
  const { run } = withGate();
  const result = await run(
    Effect.gen(function* moved() {
      const play = yield* call(record, {
        at: "2026-12-11T20:10:00Z",
        item: film,
        key: "session:m",
        position_seconds: 600,
      });
      yield* call(correct, {
        id: play.event.id,
        item: { ...film, id: "202", title: "The Right Film" },
      });
      const later = yield* call(record, {
        at: "2026-12-11T20:40:00Z",
        item: film,
        key: "session:m",
        position_seconds: 2400,
      });
      return { later, listed: yield* call(listHistory, {}) };
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success.listed.events.length, 1);
  assert.equal(result.success.later.event.item.title, "The Right Film");
  assert.equal(result.success.later.event.position_seconds, 2400);
});

test("a history entry without the item's length keeps the length an earlier report gave", async () => {
  const { run } = withGate();
  const { duration_seconds: _length, ...short } = film;
  const result = await run(
    Effect.gen(function* richer() {
      yield* call(record, {
        at: "2026-12-11T21:40:00Z",
        item: film,
        key: "session:l",
        position_seconds: 5500,
      });
      return yield* call(record, {
        at: "2026-12-11T21:45:00Z",
        finished: true,
        item: short,
        key: "history:/h/3",
      });
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success.event.item.duration_seconds, 6000);
});

test("a play followed under one account name and imported under another stays one play", async () => {
  const { run } = withGate();
  const result = await run(
    Effect.gen(function* twoNames() {
      yield* call(record, {
        account: "home",
        at: "2026-12-11T21:41:00Z",
        finished: true,
        item: film,
        key: "history:/h/7",
      });
      yield* call(record, {
        at: "2026-12-11T21:41:00Z",
        finished: true,
        item: film,
        key: "history:/h/7",
        source: "import",
      });
      return yield* call(listHistory, {});
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success.events.length, 1);
});

test("a forgotten play last seen long before its end still absorbs its history entry", async () => {
  const { run } = withGate();
  const result = await run(
    Effect.gen(function* missedLooks() {
      const play = yield* call(record, {
        at: "2026-12-11T21:15:00Z",
        item: film,
        key: "session:f",
        position_seconds: 4500,
        started_at: "2026-12-11T20:00:00Z",
      });
      yield* approvedForget(play.event.id);
      const ended = yield* call(record, {
        at: "2026-12-11T21:28:00Z",
        finished: true,
        item: film,
        key: "history:/h/8",
      });
      return { ended, listed: yield* call(listHistory, {}) };
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success.ended.change, "unchanged");
  assert.equal(result.success.listed.events.length, 0);
});

test("a play first seen in its credits joins the play its history entry already kept", async () => {
  const { run } = withGate();
  const result = await run(
    Effect.gen(function* lateLook() {
      yield* call(record, {
        at: "2026-12-11T21:30:00Z",
        finished: true,
        item: film,
        key: "history:/h/9",
        source: "import",
      });
      yield* call(record, {
        at: "2026-12-11T21:35:00Z",
        item: film,
        key: "session:c",
        position_seconds: 5700,
        started_at: "2026-12-11T21:35:00Z",
      });
      return yield* call(listHistory, {});
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success.events.length, 1);
});

test("a film stopped and resumed in a new session within the hour is one play", async () => {
  const { run } = withGate();
  const result = await run(
    Effect.gen(function* resumed() {
      yield* call(record, {
        at: "2026-12-11T20:40:00Z",
        item: film,
        key: "session:one",
        position_seconds: 2400,
        started_at: "2026-12-11T20:00:00Z",
      });
      yield* call(record, {
        at: "2026-12-11T21:00:30Z",
        item: film,
        key: "session:two",
        position_seconds: 2430,
        started_at: "2026-12-11T21:00:00Z",
      });
      yield* call(record, {
        at: "2026-12-11T21:55:00Z",
        item: film,
        key: "session:two",
        position_seconds: 5800,
        started_at: "2026-12-11T21:00:00Z",
      });
      return yield* call(listHistory, {});
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success.events.length, 1);
  assert.equal(result.success.events[0]?.finished, true);
});

test("a forgotten play's own history entry is not credited to an older play nearby", async () => {
  const { run } = withGate();
  const { duration_seconds: _length, ...short } = film;
  const result = await run(
    Effect.gen(function* nearerForgotten() {
      const older = yield* call(record, {
        at: "2026-12-11T19:45:00Z",
        item: film,
        key: "session:p",
        position_seconds: 2400,
      });
      // Another play of the film from its start, followed as it runs, then forgotten.
      const hidden = yield* call(record, {
        at: "2026-12-11T19:50:30Z",
        item: film,
        key: "session:s",
        position_seconds: 30,
        started_at: "2026-12-11T19:50:00Z",
      });
      yield* call(record, {
        at: "2026-12-11T20:40:00Z",
        item: film,
        key: "session:s",
        position_seconds: 3000,
        started_at: "2026-12-11T19:50:00Z",
      });
      yield* approvedForget(hidden.event.id);
      yield* call(record, {
        at: "2026-12-11T20:44:00Z",
        finished: true,
        item: short,
        key: "history:/h/2",
      });
      return yield* call(getPlay, { id: older.event.id });
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success.finished, false);
});

test("a film resumed in its credits after it counted as finished is still one play, finished once", async () => {
  const { raised, run } = withGate();
  const result = await run(
    Effect.gen(function* credits() {
      yield* call(record, {
        at: "2026-12-11T20:00:30Z",
        item: film,
        key: "session:one",
        position_seconds: 30,
        started_at: "2026-12-11T20:00:00Z",
      });
      yield* call(record, {
        at: "2026-12-11T21:32:00Z",
        item: film,
        key: "session:one",
        position_seconds: 5520,
        started_at: "2026-12-11T20:00:00Z",
      });
      yield* call(record, {
        at: "2026-12-11T21:52:30Z",
        item: film,
        key: "session:two",
        position_seconds: 5550,
        started_at: "2026-12-11T21:52:00Z",
      });
      return yield* call(listHistory, {});
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success.events.length, 1);
  assert.equal(raised.filter(({ change }) => change === "finished").length, 1);
});

test("a rewatch from part way in after a finished play is its own play", async () => {
  const { run } = withGate();
  const result = await run(
    Effect.gen(function* partwayRewatch() {
      yield* call(record, {
        at: "2026-12-11T20:00:30Z",
        item: film,
        key: "session:one",
        position_seconds: 30,
        started_at: "2026-12-11T20:00:00Z",
      });
      yield* call(record, {
        at: "2026-12-11T20:50:00Z",
        item: film,
        key: "session:one",
        position_seconds: 3000,
        started_at: "2026-12-11T20:00:00Z",
      });
      yield* call(record, {
        at: "2026-12-11T21:40:00Z",
        finished: true,
        item: film,
        key: "history:/h/1",
      });
      yield* call(record, {
        at: "2026-12-11T22:30:00Z",
        item: film,
        key: "session:two",
        position_seconds: 3100,
        started_at: "2026-12-11T22:30:00Z",
      });
      return yield* call(listHistory, {});
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success.events.length, 2);
});

test("an import page that does not come in time is timed_out, and the plays read so far are kept", async () => {
  const slow = providerContracts("slowhist");
  const { runOnTestClock } = withWatching(
    [
      versionLive("slowhist"),
      implement(slow.history, () =>
        Effect.as(Effect.sleep("1500 millis"), {
          account: "default",
          next_cursor: null,
          plays: [],
        })
      ),
    ],
    { service_timeout_seconds: 1 }
  );
  const result = await runOnTestClock(
    untilSettled(call(importHistory, { service: "slowhist" }))
  );
  assert.ok(
    result._tag === "Failure" && result.failure._tag === "ServiceFailed"
  );
  assert.equal(result.failure.code, "timed_out");
});

test("an import with no account named keeps the plays under the account the service read through", async () => {
  const history = implement(providerContracts("plex").history, () =>
    Effect.succeed({
      account: "home",
      next_cursor: null,
      plays: [
        {
          at: "2026-12-11T21:00:00Z",
          finished: true,
          item: film,
          key: "history:/h/acc",
        },
      ],
    })
  );
  const { run } = withGate([history, versionLive("plex")]);
  const result = await run(
    Effect.gen(function* importing() {
      yield* call(importHistory, { service: "plex" });
      return yield* call(listHistory, { account: "home" });
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success.events.length, 1);
  assert.equal(result.success.events[0]?.account, "home");
});

test("two forgets of one play at once raise it forgotten once; the other finds no play", async () => {
  const { raised, run } = withGate();
  const result = await run(
    Effect.gen(function* twice() {
      const play = yield* call(record, {
        at: "2026-12-11T20:00:00Z",
        item: film,
        key: "session:twice",
        position_seconds: 60,
      });
      return yield* Effect.all(
        [
          Effect.exit(approvedForget(play.event.id)),
          Effect.exit(approvedForget(play.event.id)),
        ],
        { concurrency: "unbounded" }
      );
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  const kept = result.success.filter((exit) => exit._tag === "Success");
  assert.equal(kept.length, 1);
  const lost = result.success.find((exit) => exit._tag === "Failure");
  assert.ok(lost !== undefined);
  assert.match(JSON.stringify(lost), /NoSuchPlay/u);
  assert.deepEqual(
    raised.map(({ change }) => change),
    ["started", "forgotten"]
  );
});

test("the same correction twice at once is raised once; a correction that changes nothing is not raised", async () => {
  const { raised, run } = withGate();
  const result = await run(
    Effect.gen(function* sameTwice() {
      const play = yield* call(record, {
        at: "2026-12-11T20:00:00Z",
        item: film,
        key: "session:fix",
        position_seconds: 60,
      });
      const fix = { id: play.event.id, note: "watched with a friend" };
      yield* Effect.all([call(correct, fix), call(correct, fix)], {
        concurrency: "unbounded",
      });
      return yield* call(correct, { id: play.event.id });
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success.note, "watched with a friend");
  assert.deepEqual(
    raised.map(({ change }) => change),
    ["started", "corrected"]
  );
});

test("a thing with one key for good is a new play once its service says it is not finished any more", async () => {
  const { run } = withWatching();
  const key = "last-position:1";
  const heard = (at: string, finished: boolean, position_seconds: number) =>
    call(record, { at, finished, item: film, key, position_seconds });
  const result = await run(
    Effect.gen(function* hearing() {
      yield* heard("2026-01-01T00:00:00Z", false, 5600);
      const ended = yield* heard("2026-01-02T00:00:00Z", true, 6000);
      const still = yield* heard("2026-01-02T00:00:00Z", false, 6000);
      const again = yield* heard("2026-03-01T00:00:00Z", false, 300);
      const moved = yield* heard("2026-03-02T00:00:00Z", false, 900);
      const { events } = yield* call(listHistory, {});
      // Finished by the person's own word, it goes on being the same play.
      yield* call(correct, { finished: true, id: moved.event.id });
      const own = yield* heard("2026-03-03T00:00:00Z", false, 1200);
      return { again, ended, events, moved, own, still };
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  const { again, ended, events, moved, own, still } = result.success;
  assert.equal(still.event.id, ended.event.id);
  assert.notEqual(again.event.id, ended.event.id);
  assert.deepEqual(
    [moved.event.id, own.event.id],
    [again.event.id, again.event.id]
  );
  assert.deepEqual(
    events.map(({ at, finished, position_seconds }) => [
      at,
      finished,
      position_seconds,
    ]),
    [
      ["2026-03-02T00:00:00Z", false, 900],
      ["2026-01-02T00:00:00Z", true, 6000],
    ]
  );
});

/** A service's report of a book that has one key for good, and who hears it. */
const heard = (
  at: string,
  finished: boolean,
  hours: number,
  viewer?: string
) => {
  const play = {
    at,
    finished,
    item: { ...film, duration_seconds: 36_000, kind: "audiobook" as const },
    key: "last-position:1",
    position_seconds: hours * 3600,
  };
  return call(record, viewer === undefined ? play : { ...play, viewer });
};
const kept = Effect.map(call(listHistory, {}), ({ events }) =>
  events.map(({ at, finished, position_seconds: at_seconds = 0, viewer }) => [
    viewer,
    at,
    finished,
    at_seconds / 3600,
  ])
);

test("two people who hear one book at the same time have a play each, whoever is brought in first", async () => {
  const rounds = [
    [
      heard("2026-01-01T20:00:00Z", false, 5, "a"),
      heard("2026-01-01T22:00:00Z", true, 10, "b"),
    ],
    [
      heard("2026-01-02T20:00:00Z", false, 6, "a"),
      heard("2026-01-01T22:00:00Z", true, 10, "b"),
    ],
  ];
  const expected = [
    ["a", "2026-01-02T20:00:00Z", false, 6],
    ["b", "2026-01-01T22:00:00Z", true, 10],
  ];
  for (const isMineFirst of [true, false]) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- one order after the other
    const result = await withWatching().run(
      Effect.gen(function* hearing() {
        for (const reports of rounds) {
          yield* Effect.all(isMineFirst ? reports : reports.toReversed());
        }
        return yield* kept;
      })
    );
    assert.ok(result._tag === "Success", JSON.stringify(result));
    assert.deepEqual(result.success, expected);
  }
});

test("a book forgotten half way shows again once it was finished and begun anew", async () => {
  const result = await withGate().run(
    Effect.gen(function* hearing() {
      const { event } = yield* heard("2026-01-01T00:00:00Z", false, 5);
      yield* approvedForget(event.id);
      yield* heard("2026-01-02T00:00:00Z", true, 10);
      const hidden = yield* kept;
      yield* heard("2026-03-01T00:00:00Z", false, 1);
      return [hidden, yield* kept];
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success, [
    [],
    [[undefined, "2026-03-01T00:00:00Z", false, 1]],
  ]);
});

test("a play is forgotten only on the person's approval, and only the one they read about", async () => {
  const { run } = withGate();
  gate.clear();
  const result = await run(
    Effect.gen(function* asking() {
      const { event } = yield* call(record, {
        at: "2026-12-11T20:00:00Z",
        item: film,
        position_seconds: 60,
      });
      const input = {
        id: event.id,
        started_at_now: event.started_at,
        title_now: event.item.title,
      };
      const unasked = yield* Effect.flip(call(forget, input, fromSession));
      const others = [];
      for (const other of [
        { ...input, title_now: "Another Film" },
        { ...input, started_at_now: "2026-12-10T20:00:00Z" },
      ]) {
        gate.allow(forget, other, "s_1");
        others.push(yield* Effect.flip(call(forget, other, fromSession)));
      }
      const still = yield* call(getPlay, { id: event.id });
      const line = yield* call(describeForget, { arguments: input });
      return { input, line, others, still, unasked };
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  const { input, line, others, still, unasked } = result.success;
  assert.equal(unasked._tag, "NeedsPersonApproval");
  assert.ok(others.every((failure) => failure instanceof NotThatPlay));
  // A failure ends up in traces: it never holds what was played.
  assert.doesNotMatch(JSON.stringify(others), /Film/u);
  assert.equal(still.id, input.id);
  assert.equal(
    line.summary,
    'Take "A Film", begun 2026-12-11 20:00 UTC, out of your watch history for good; reading the service\'s history again does not bring it back'
  );
});

test("every field forgetting a play takes changes its line, and its moment is said in UTC", async () => {
  const { run } = withGate();
  const lineOf = async (input: typeof forget.input.Type) => {
    const line = await run(call(describeForget, { arguments: input }));
    assert.ok(line._tag === "Success", JSON.stringify(line));
    return line.success.summary;
  };
  const plain = {
    id: "play-1",
    started_at_now: "2026-12-11T20:15:00Z",
    title_now: "A Film",
  };
  assert.deepEqual(
    await unshownFields({
      contract: forget,
      crowd: { title_now: "A long title ".repeat(40) },
      held: {
        id: "title_now and started_at_now, which have to be that play's; an id says nothing to a person",
      },
      lineOf,
      plain,
      samples: [
        { started_at_now: "2026-12-11T20:16:00Z" },
        { started_at_now: "2026-12-12T20:15:00Z" },
        { title_now: "Another Film" },
      ],
    }),
    []
  );
  // The same moment in another zone, where it is the next day already.
  assert.equal(
    await lineOf({ ...plain, started_at_now: "2026-12-12T10:15:00+14:00" }),
    await lineOf(plain)
  );
});
