import assert from "node:assert/strict";

import { Schema } from "effect";
import { test } from "vitest";

import {
  applyEvent,
  beginSession,
  bufferRange,
  openSession,
  PlaybackSession,
} from "../src/index.ts";

const edition = {
  account: null,
  service: "rss",
  source_id: "episode",
  sha256: "a".repeat(64),
};
const display = { kind: "device", id: "display", room: "lounge" };
const speaker = { kind: "speaker", id: "audio", room: "kitchen" };
const mobile = { kind: "device", id: "mobile", room: null };
const web = { kind: "web", id: "browser", room: null };
const first = {
  at_ms: 1000,
  position_ms: 25_345,
  rate: 1.5,
  target: display,
  session_id: "story-play",
  origin: "queue",
  edition,
};
const event = {
  at_ms: 2000,
  base_revision: 0,
  controller: "mobile",
  edition,
  event_id: "one",
  position_ms: 26_845,
  session_id: first.session_id,
  target: display,
};
const buffer = { sha256: "b".repeat(64), origin_ms: 20_000, end_ms: 27_000 };
const progress = { ...event, change: { kind: "progress", buffer } };

const start = () => {
  const session = beginSession(first);
  assert.ok(session);
  return session;
};
const advance = (session: Schema.Json, change: Schema.Json) => {
  const result = applyEvent(session, change);
  assert.equal(result.state, "accepted");
  assert.ok(Schema.is(PlaybackSession)(result.current));
  return result.current;
};

test("opening a controller does not move the play or advance history", () => {
  const initial = start();
  const opened = openSession(initial);
  assert.equal(opened._tag, "Some");
  assert.deepEqual(opened.value, {
    ...first,
    playing: true,
    revision: 0,
    buffer: null,
  });
  assert.equal(beginSession({ ...first, revision: 7 }), null);
  assert.equal(
    beginSession({ ...first, edition: { source_id: "episode" } }),
    null
  );
});

test("a second target takes the same play, room and exact position at the event", () => {
  for (const destination of [mobile, speaker, web]) {
    const current = advance(start(), {
      ...event,
      change: { kind: "start", destination },
    });
    assert.deepEqual(current, {
      ...first,
      at_ms: event.at_ms,
      position_ms: event.position_ms,
      target: destination,
      playing: true,
      revision: 1,
      buffer: null,
    });
  }
});

test("remote pause, backwards seek, rate and transfer keep a paused session paused until play", () => {
  const pause = advance(start(), { ...event, change: { kind: "pause" } });
  assert.equal(pause.playing, false);
  const seek = advance(pause, {
    ...event,
    at_ms: 2100,
    base_revision: 1,
    event_id: "two",
    position_ms: 5123,
    change: { kind: "seek" },
  });
  assert.equal(seek.position_ms, 5123);
  const faster = advance(seek, {
    ...event,
    at_ms: 2200,
    base_revision: 2,
    event_id: "three",
    position_ms: 5123,
    change: { kind: "rate", rate: 2 },
  });
  const move = advance(faster, {
    ...event,
    at_ms: 2300,
    base_revision: 3,
    event_id: "four",
    position_ms: 5123,
    change: { kind: "transfer", destination: speaker },
  });
  assert.equal(move.playing, false);
  assert.equal(move.rate, 2);
  assert.equal(move.target.room, "kitchen");
  const play = advance(move, {
    ...event,
    at_ms: 2400,
    base_revision: 4,
    event_id: "five",
    position_ms: 5123,
    target: speaker,
    change: { kind: "play" },
  });
  assert.equal(play.playing, true);
  assert.equal(play.position_ms, 5123);
  assert.equal(play.revision, 5);
});

test("a competing controller and a returning old player leave newer progress intact and keep their local events", () => {
  const moved = advance(start(), {
    ...event,
    change: { kind: "transfer", destination: mobile },
  });
  for (const local of [
    { ...progress, event_id: "offline", at_ms: 99_000, position_ms: 9000 },
    { ...progress, event_id: "other", target: mobile },
    { ...progress, event_id: "old-target", base_revision: 1 },
    {
      ...progress,
      event_id: "late",
      base_revision: 1,
      target: mobile,
      at_ms: 1001,
    },
  ]) {
    assert.deepEqual(applyEvent(moved, local), {
      state: "retain",
      current: moved,
      local,
    });
  }
});

test("a retry and changes of recording, account, source or session cannot advance the same play", () => {
  const current = advance(start(), progress);
  for (const local of [
    progress,
    { ...progress, base_revision: 1, session_id: "other-play" },
    ...[
      { account: "another" },
      { source_id: "next" },
      { service: "other" },
      { sha256: "c".repeat(64) },
    ].map((patch) => ({
      ...progress,
      base_revision: 1,
      edition: { ...edition, ...patch },
    })),
  ]) {
    assert.deepEqual(applyEvent(current, local), {
      state: "retain",
      current,
      local,
    });
  }
});

test("buffer clips use the digest of the retained bytes and exact half-open times at normal speed", () => {
  const current = advance(start(), progress);
  assert.deepEqual(bufferRange(current, edition, 20_000, 27_000), {
    start_ms: 0,
    end_ms: 7000,
    sha256: buffer.sha256,
  });
  assert.deepEqual(bufferRange(current, edition, 21_234, 21_235), {
    start_ms: 1234,
    end_ms: 1235,
    sha256: buffer.sha256,
  });
  assert.equal(bufferRange(current, edition, 19_999, 21_000), null);
  assert.equal(bufferRange(current, edition, 21_000, 27_001), null);
  assert.equal(bufferRange(current, edition, 21_000, 21_000), null);
  assert.equal(
    bufferRange(
      current,
      { ...edition, sha256: "d".repeat(64) },
      21_000,
      22_000
    ),
    null
  );
  for (const change of [
    { kind: "seek" },
    { kind: "transfer", destination: mobile },
  ]) {
    const next = advance(current, {
      ...event,
      base_revision: 1,
      event_id: "two",
      change,
    });
    assert.equal(bufferRange(next, edition, 21_000, 22_000), null);
  }
});

test("impossible events do not create revisions", () => {
  for (const patch of [
    { position_ms: -1 },
    { position_ms: 1.5 },
    { change: { kind: "rate", rate: 0 } },
    {
      change: {
        kind: "progress",
        buffer: { ...buffer, end_ms: buffer.origin_ms },
      },
    },
    { change: { kind: "start" } },
    { change: { kind: "open" } },
  ]) {
    assert.deepEqual(applyEvent(start(), { ...progress, ...patch }), {
      state: "invalid",
    });
  }
});
