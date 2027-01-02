// Mid-page cursors, repeat streams and the video window of a kept walk.
import assert from "node:assert/strict";

import { Effect } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";

import { followedStreams, ServiceFailed, watching } from "../src/contracts.ts";
import { alpha, beta, gamma, ok, stream, twitch, video } from "./fixtures.ts";

test("a partial live page resumes before Twitch's next page and gives a moving stream once", async () => {
  const { run, sent } = twitch(({ query }) =>
    query?.after === "next"
      ? ok({ data: [stream("1", alpha), stream("3", gamma)] })
      : ok({
          data: [stream("1", alpha), stream("2", beta)],
          pagination: { cursor: "next" },
        })
  );
  const first = await run(call(followedStreams, { limit: 1 }));
  assert.ok(first._tag === "Success" && first.success.next_cursor !== null);
  const second = await run(
    call(followedStreams, { cursor: first.success.next_cursor, limit: 1 })
  );
  assert.ok(second._tag === "Success" && second.success.next_cursor !== null);
  const last = await run(
    call(followedStreams, { cursor: second.success.next_cursor })
  );
  assert.ok(last._tag === "Success");
  assert.deepEqual(
    [first.success, second.success, last.success].map(({ streams }) =>
      streams.map(({ id }) => id)
    ),
    [["1"], ["2"], ["3"]]
  );
  assert.deepEqual(
    sent.map(({ query }) => query?.after),
    [undefined, undefined, "next"]
  );
  assert.equal(last.success.next_cursor, null);
});

const hundred = Array.from({ length: 100 }, (_, index) =>
  stream(String(index + 1), alpha)
);

test("a full live page without a Twitch cursor ends the list", async () => {
  const { run } = twitch(() => ok({ data: hundred, pagination: {} }));
  const result = await run(call(followedStreams, {}));
  assert.ok(result._tag === "Success");
  assert.equal(result.success.streams.length, 100);
  assert.equal(result.success.next_cursor, null);
});

test("after twenty full pages the cursor continues where Twitch left off", async () => {
  const { run, sent } = twitch(({ query }) => {
    const page = Number(query?.after ?? 0);
    return page === 20
      ? ok({ data: [stream("last", beta)] })
      : ok({ data: hundred, pagination: { cursor: String(page + 1) } });
  });
  const first = await run(call(followedStreams, { limit: 2000 }));
  assert.ok(first._tag === "Success" && first.success.next_cursor !== null);
  assert.equal(sent.length, 20);
  assert.equal(first.success.streams.length, 100);
  const last = await run(
    call(followedStreams, { cursor: first.success.next_cursor })
  );
  assert.ok(last._tag === "Success");
  assert.equal(sent.at(-1)?.query?.after, "20");
  assert.deepEqual(
    last.success.streams.map(({ id }) => id),
    ["last"]
  );
  assert.equal(last.success.next_cursor, null);
});

test("a broken live cursor or one from another account never restarts the list", async () => {
  const { run, sent } = twitch(() => ok({ data: hundred }));
  const first = await run(call(followedStreams, { account: "work", limit: 2 }));
  assert.ok(first._tag === "Success" && first.success.next_cursor !== null);
  const cursor = first.success.next_cursor;
  const wrong = await run(call(followedStreams, { account: "home", cursor }));
  const broken = await run(call(followedStreams, { cursor: `${cursor}!` }));
  const empty = await run(call(followedStreams, { cursor: "" }));
  for (const result of [wrong, broken, empty]) {
    assert.ok(
      result._tag === "Failure" && result.failure instanceof ServiceFailed
    );
    assert.equal(result.failure.code, "bad_cursor");
  }
  assert.equal(sent.length, 1);
});

test("a walk counts each channel with another qualifying video page once and checks a later since again", async () => {
  const { run, sent } = twitch(
    ({ path, query }) => {
      if (path === "/helix/channels/followed") {
        return ok({ data: [alpha, beta, gamma] });
      }
      if (path === "/helix/streams/followed") {
        return ok({ data: [] });
      }
      const type = query?.type === "highlight" ? "highlight" : "upload";
      const channel = [alpha, beta, gamma].find(
        (each) => each.broadcaster_id === query?.user_id
      );
      assert.ok(channel);
      const id = channel.broadcaster_id + type;
      const day = channel === alpha && type === "highlight" ? "05" : "03";
      const newest = video(id, channel, `2026-12-${day}T10:00:00Z`, { type });
      const older = video(
        `${id}-older`,
        channel,
        channel === beta ? "2026-12-02T10:00:00Z" : "2026-11-30T10:00:00Z",
        { type }
      );
      // Two short pages with cursors for one channel, full pages with no cursor for
      // another and pages reaching past since for the third.
      return ok({
        data: channel === alpha ? [newest] : [newest, older],
        pagination: channel === beta ? {} : { cursor: "next" },
      });
    },
    {
      settings: {
        release_cache_seconds: 300,
        release_video_types: ["upload", "highlight"],
        release_videos_per_channel: 2,
      },
    }
  );
  const since = "2026-12-01T00:00:00Z";
  const result = await run(
    Effect.gen(function* pages() {
      const first = yield* call(watching.releases, { limit: 1, since });
      const second = yield* call(watching.releases, {
        cursor: first.next_cursor ?? "",
        since,
      });
      const later = yield* call(watching.releases, {
        since: "2026-12-04T00:00:00Z",
      });
      const past = yield* call(watching.releases, {
        since: "2026-12-06T00:00:00Z",
      });
      return { first, second, later, past };
    })
  );
  assert.ok(result._tag === "Success");
  const { first, second, later, past } = result.success;
  assert.equal(first.incomplete?.code, "too_many");
  assert.match(first.incomplete.reason, /1 channel where/u);
  assert.equal(second.items.length, 7);
  assert.equal(second.next_cursor, null);
  assert.deepEqual(second.incomplete, first.incomplete);
  assert.deepEqual(later.incomplete, first.incomplete);
  assert.equal(past.incomplete, undefined);
  assert.equal(sent.filter(({ path }) => path === "/helix/videos").length, 6);
});

test("an empty video page with a cursor leaves the walk complete and reusable", async () => {
  const { run, sent } = twitch(
    ({ path }) => {
      if (path === "/helix/channels/followed") {
        return ok({ data: [alpha] });
      }
      if (path === "/helix/videos") {
        return ok({ data: [], pagination: { cursor: "more" } });
      }
      return ok({ data: [] });
    },
    {
      settings: { release_cache_seconds: 300, release_video_types: ["upload"] },
    }
  );
  const since = "2026-12-01T00:00:00Z";
  const result = await run(
    Effect.gen(function* pages() {
      const first = yield* call(watching.releases, { since });
      const second = yield* call(watching.releases, { since });
      return [first, second];
    })
  );
  assert.ok(result._tag === "Success");
  for (const page of result.success) {
    assert.deepEqual(page.items, []);
    assert.equal(page.incomplete, undefined);
  }
  assert.equal(sent.filter(({ path }) => path === "/helix/videos").length, 1);
});

const again = [stream("1", alpha)];
const live = (data: typeof again, cursor: string) =>
  ok({ data, pagination: { cursor } });
type Pages = ReadonlyMap<string, ReturnType<typeof live>>;
const empty: Pages = new Map([["A", live([], "B")]]);
const same: Pages = new Map([["A", live(again, "A")]]);
const ring: Pages = new Map([
  ["A", live(again, "B")],
  ["B", live(again, "A")],
]);
for (const [what, pages, asked] of [
  ["an empty live page", empty, 2],
  ["the same live cursor again", same, 2],
  ["a ring of live cursors", ring, 3],
] as const) {
  test(`${what} ends the list`, async () => {
    const { run, sent } = twitch(
      ({ query }) => pages.get(query?.after ?? "") ?? live(again, "A")
    );
    const first = await run(call(followedStreams, {}));
    assert.ok(first._tag === "Success" && first.success.next_cursor !== null);
    const last = await run(
      call(followedStreams, { cursor: first.success.next_cursor })
    );
    assert.ok(last._tag === "Success");
    assert.deepEqual(last.success, { next_cursor: null, streams: [] });
    assert.equal(sent.length, asked);
  });
}

test("a short page of streams already given is read past", async () => {
  const { run } = twitch(({ query }) => {
    if (query?.after === "A") {
      return ok({ data: again, pagination: { cursor: "B" } });
    }
    return query?.after === "B"
      ? ok({ data: [stream("2", beta)] })
      : ok({ data: again, pagination: { cursor: "A" } });
  });
  const first = await run(call(followedStreams, {}));
  assert.ok(first._tag === "Success" && first.success.next_cursor !== null);
  const last = await run(
    call(followedStreams, { cursor: first.success.next_cursor })
  );
  assert.ok(last._tag === "Success");
  assert.deepEqual(
    last.success.streams.map(({ id }) => id),
    ["2"]
  );
  assert.equal(last.success.next_cursor, null);
});

test("a broadcast on the page of every kind warns of nothing when the broadcasts were all read", async () => {
  const { run } = twitch(
    ({ path, query }) => {
      if (path === "/helix/channels/followed") {
        return ok({ data: [alpha] });
      }
      if (path === "/helix/streams/followed") {
        return ok({ data: [] });
      }
      return ok({
        data: [video("v1", alpha, "2026-12-01T09:00:00Z", { duration: "4h" })],
        pagination: query?.type === "archive" ? {} : { cursor: "more" },
      });
    },
    {
      settings: {
        release_video_types: ["archive", "highlight", "upload"],
        release_videos_per_channel: 1,
      },
    }
  );
  const result = await run(
    call(watching.releases, { since: "2026-12-01T12:00:00Z" })
  );
  assert.ok(result._tag === "Success");
  assert.equal(result.success.items.length, 1);
  assert.equal(result.success.incomplete, undefined);
});

test("older broadcasts may be missing only until the oldest one given started", async () => {
  const { run } = twitch(
    ({ path, query }) => {
      if (path === "/helix/channels/followed") {
        return ok({ data: [alpha, beta] });
      }
      if (path === "/helix/streams/followed") {
        return ok({ data: [] });
      }
      const channel = query?.user_id === alpha.broadcaster_id ? alpha : beta;
      return ok({
        data: [
          video(channel.broadcaster_id, channel, "2026-12-01T10:00:00Z", {
            duration: "1h",
          }),
        ],
        pagination: { cursor: "more" },
      });
    },
    {
      settings: {
        release_cache_seconds: 300,
        release_video_types: ["archive"],
        release_videos_per_channel: 1,
      },
    }
  );
  const before = await run(
    call(watching.releases, { since: "2026-12-01T09:55:00Z" })
  );
  assert.ok(before._tag === "Success");
  assert.equal(before.success.items.length, 2);
  assert.equal(before.success.incomplete?.code, "too_many");
  assert.match(before.success.incomplete.reason, /2 channels where/u);
  const during = await run(
    call(watching.releases, { since: "2026-12-01T10:55:00Z" })
  );
  assert.ok(during._tag === "Success");
  assert.equal(during.success.items.length, 2);
  assert.equal(during.success.incomplete, undefined);
});
