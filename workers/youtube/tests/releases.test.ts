// What the person follows and what it put out since a moment, on connect's stand-in: the channels
// read, the uploads kept, and the quota spent getting there.
import assert from "node:assert/strict";

import { Clock, Effect, Predicate } from "effect";
import { call } from "iii-effect";
import { stateGet, stateSet } from "iii-effect/state";
import { test } from "vitest";
import { ServiceFailed } from "watching/backend";

import { watching } from "../src/contracts.ts";
import { RELEASES_SCOPE } from "../src/releases.ts";
import {
  entry,
  ok,
  page,
  resourceOf,
  standIn,
  subscription,
  failure,
  success,
  video,
} from "./fixtures.ts";

test("subscriptions are channels, by the channel's id", async () => {
  const { run, sent } = standIn(() => ok(page([subscription("UCa", "Alpha")])));
  const result = success(
    await run(call(watching.subscriptions, { limit: 10 }))
  );
  assert.deepEqual(sent[0]?.query, {
    maxResults: "10",
    mine: "true",
    order: "alphabetical",
    part: "snippet",
  });
  assert.deepEqual(result, {
    account: "work",
    next_cursor: null,
    subscriptions: [
      {
        id: "UCa",
        kind: "channel",
        name: "Alpha",
        service: "youtube",
        since: "2024-03-01T12:00:00Z",
        thumbnail: "https://i.ytimg.com/vi/x/hqdefault.jpg",
        url: "https://www.youtube.com/channel/UCa",
      },
    ],
  });
});

test("subscriptions are paged up to the limit, each page asking only for what is still wanted", async () => {
  const { run, sent } = standIn((request) => {
    const size = Number(request.query?.maxResults);
    const at = request.query?.pageToken ?? "p0";
    const channels = Array.from({ length: size }, (_, index) =>
      subscription(`UC${at}-${index}`)
    );
    return ok(page(channels, `${at}+`));
  });
  const result = success(
    await run(call(watching.subscriptions, { cursor: "p0", limit: 120 }))
  );
  assert.deepEqual(
    sent.map(({ query }) => `${query?.pageToken}:${query?.maxResults}`),
    ["p0:50", "p0+:50", "p0++:20"]
  );
  assert.equal(result.subscriptions.length, 120);
  assert.equal(result.next_cursor, "p0+++");
});

test("what is new reads the most active channels' uploads and keeps what came out since, newest first", async () => {
  const { run, sent } = standIn(
    (request) => {
      switch (resourceOf(request)) {
        case "subscriptions": {
          return ok(
            page(
              [subscription("UCa"), subscription("UCb"), subscription("UCc")],
              "more"
            )
          );
        }
        case "channels": {
          return ok(
            page(
              ["UCa", "UCb"].map((id) => ({
                contentDetails: {
                  relatedPlaylists: { likes: "", uploads: `UU${id.slice(2)}` },
                },
                id,
              }))
            )
          );
        }
        case "playlistItems": {
          return request.query?.playlistId === "UUa"
            ? ok(
                page([
                  entry("a1", "new-a", "2026-12-10T09:00:00Z"),
                  entry("a2", "old-a", "2026-11-01T09:00:00Z"),
                ])
              )
            : {
                body: { error: { code: 404, message: "playlistNotFound" } },
                status: 404,
              };
        }
        default: {
          return ok(page([video("new-a", { duration: "PT10M" })]));
        }
      }
    },
    { releases_most_channels: 2 }
  );
  const result = success(
    await run(call(watching.releases, { since: "2026-12-01T00:00:00Z" }))
  );
  assert.deepEqual(
    result.items.map(({ duration_seconds, id }) => `${id}:${duration_seconds}`),
    ["new-a:600"]
  );
  assert.deepEqual(sent[0]?.query, {
    maxResults: "2",
    mine: "true",
    order: "unread",
    part: "snippet",
  });
  assert.equal(
    sent.filter((request) => resourceOf(request) === "subscriptions").length,
    1
  );
  assert.deepEqual(sent[1]?.query, {
    id: "UCa,UCb",
    maxResults: "50",
    part: "contentDetails",
  });
  assert.deepEqual(
    sent
      .filter((request) => resourceOf(request) === "playlistItems")
      .map((r) => r.query?.playlistId),
    ["UUa", "UUb"]
  );
});

test("what is new across channels is newest first, each video once, cut at the limit", async () => {
  const uploads: Record<string, ReturnType<typeof entry>[]> = {
    UUa: [
      entry("a1", "a-mid", "2026-12-05T09:00:00Z"),
      entry("a2", "a-old", "2026-12-02T09:00:00Z"),
    ],
    UUb: [
      entry("b1", "b-new", "2026-12-09T09:00:00Z"),
      entry("b2", "a-mid", "2026-12-05T09:00:00Z"),
    ],
  };
  const { run, sent } = standIn((request) => {
    switch (resourceOf(request)) {
      case "subscriptions": {
        return ok(page([subscription("UCa"), subscription("UCb")]));
      }
      case "channels": {
        return ok(
          page(
            ["a", "b"].map((id) => ({
              contentDetails: { relatedPlaylists: { uploads: `UU${id}` } },
              id: `UC${id}`,
            }))
          )
        );
      }
      case "playlistItems": {
        return ok(page(uploads[request.query?.playlistId ?? ""] ?? []));
      }
      default: {
        return ok(page([]));
      }
    }
  });
  const result = success(
    await run(
      call(watching.releases, { limit: 2, since: "2026-12-01T00:00:00Z" })
    )
  );
  assert.deepEqual(
    result.items.map(({ id }) => id),
    ["b-new", "a-mid"]
  );
  assert.equal(
    sent.findLast((request) => resourceOf(request) === "videos")?.query?.id,
    "b-new,a-mid"
  );
});

const twoChannels = (
  uploads: (
    playlist: string
  ) => ReturnType<typeof ok> | { body: unknown; status: number }
) =>
  standIn((request) => {
    switch (resourceOf(request)) {
      case "subscriptions": {
        return ok(page([subscription("UCa"), subscription("UCb")]));
      }
      case "channels": {
        return ok(
          page(
            ["a", "b"].map((id) => ({
              contentDetails: { relatedPlaylists: { uploads: `UU${id}` } },
              id: `UC${id}`,
            }))
          )
        );
      }
      case "playlistItems": {
        return uploads(request.query?.playlistId ?? "");
      }
      default: {
        return ok(page([]));
      }
    }
  });

test("one channel YouTube cannot read is left out; the others still answer", async () => {
  const { run } = twoChannels((playlist) =>
    playlist === "UUa"
      ? {
          body: { error: { code: 500, message: "Backend Error" } },
          status: 500,
        }
      : ok(page([entry("b1", "b-new", "2026-12-09T09:00:00Z")]))
  );
  const result = success(
    await run(call(watching.releases, { since: "2026-12-01T00:00:00Z" }))
  );
  assert.deepEqual(
    result.items.map(({ id }) => id),
    ["b-new"]
  );
  assert.equal(result.skipped, 1);
  assert.equal(result.incomplete, undefined);
});

const sinceUpload = "2026-12-01T10:00:00Z";
const fullPage = Array.from({ length: 50 }, (_, index) =>
  entry(`e${index}`, `v${index}`, sinceUpload)
);

test("a walk reports skipped channels and possible older uploads on cached pages too", async () => {
  const { run, sent } = twoChannels((playlist) =>
    playlist === "UUa" ? ok(page(fullPage)) : { body: {}, status: 500 }
  );
  const pages = success(
    await run(
      Effect.gen(function* reading() {
        const query = { limit: 25, since: sinceUpload };
        const first = yield* call(watching.releases, query);
        const last = yield* call(watching.releases, {
          ...query,
          cursor: first.next_cursor ?? "",
        });
        return [first, last];
      })
    )
  );
  assert.deepEqual(
    pages.map((part) => part.items.length),
    [25, 25]
  );
  assert.equal(pages.at(-1)?.next_cursor, null);
  for (const part of pages) {
    assert.equal(part.skipped, 1);
    assert.equal(part.incomplete?.code, "too_many");
    assert.match(part.incomplete.reason, /1 channel, whose 50/u);
  }
  assert.equal(sent.filter((r) => resourceOf(r) === "playlistItems").length, 2);
});

test("uploads without an id or a time are counted on every page of a walk, unless their video is older", async () => {
  const old = "2026-11-01T00:00:00Z";
  const more = entry("more", "more");
  // Named in one of the two places only.
  const second = {
    ...more,
    contentDetails: { ...more.contentDetails, videoId: "" },
  };
  const { run } = twoChannels((playlist) =>
    ok(
      page(
        playlist === "UUa"
          ? [
              entry("good", "good"),
              second,
              entry("no-id", undefined),
              entry("empty-id", ""),
              entry("no-time", "no-time", ""),
              entry("old", undefined, old),
              entry("old-no-time", "old-no-time", "", old),
            ]
          : []
      )
    )
  );
  const pages = success(
    await run(
      Effect.gen(function* reading() {
        const query = { limit: 1, since: sinceUpload };
        const first = yield* call(watching.releases, query);
        const last = yield* call(watching.releases, {
          ...query,
          cursor: first.next_cursor ?? "",
        });
        return [first, last];
      })
    )
  );
  assert.deepEqual(
    pages.flatMap(({ items }) => items.map(({ id }) => id)),
    ["good", "more"]
  );
  for (const part of pages) {
    assert.deepEqual(part.incomplete, {
      code: "unreadable",
      reason: "4 uploads came without an id or a time and are left out.",
    });
  }
});

test("a full page says both that it may not reach back far enough and what it left out", async () => {
  const [, ...dated] = fullPage;
  const { run } = twoChannels((playlist) =>
    ok(
      page(
        playlist === "UUa" ? [entry("undated", "undated", ""), ...dated] : []
      )
    )
  );
  const result = success(
    await run(call(watching.releases, { since: sinceUpload }))
  );
  assert.equal(result.items.length, 49);
  assert.equal(result.incomplete?.code, "too_many");
  assert.match(
    result.incomplete.reason,
    /1 channel, whose 50 newest do not reach back.* 1 upload came without/u
  );
});

test("a full page reaching before since and a shorter page leave no warning", async () => {
  const recent = fullPage.slice(1);
  const { run } = twoChannels((playlist) =>
    ok(
      page(
        playlist === "UUa"
          ? [...recent, entry("old", "old", "2026-11-01T00:00:00Z")]
          : recent
      )
    )
  );
  const result = success(
    await run(call(watching.releases, { since: sinceUpload }))
  );
  assert.equal(result.skipped, 0);
  assert.equal(result.incomplete, undefined);
  assert.equal(result.items.length, 49);
});

test("a spent quota or a rate limit on one channel fails what is new as a whole", async () => {
  const results = await Promise.all(
    ["quotaExceeded", "rateLimitExceeded"].map(async (reason) => {
      // The other channel answers well: only the quota check can fail the call.
      const { run } = twoChannels((playlist) =>
        playlist === "UUa"
          ? {
              body: {
                error: { code: 403, errors: [{ reason }], message: "Refused." },
              },
              status: 403,
            }
          : ok(page([entry("b1", "b-new", "2026-12-09T09:00:00Z")]))
      );
      return await run(
        call(watching.releases, { since: "2026-12-01T00:00:00Z" })
      );
    })
  );
  for (const result of results) {
    const refused = failure(result);
    assert.ok(refused instanceof ServiceFailed);
    assert.equal(refused.code, "quota_exceeded");
  }
});

test("every channel failing is YouTube failing, not nothing new", async () => {
  const { run } = twoChannels(() => ({
    body: { error: { code: 500, message: "Backend Error" } },
    status: 500,
  }));
  const refused = failure(
    await run(call(watching.releases, { since: "2026-12-01T00:00:00Z" }))
  );
  assert.ok(refused instanceof ServiceFailed);
  assert.equal(refused.code, "unavailable");
});

test("channels with no uploads at all are nothing new, not a failure", async () => {
  const { run } = twoChannels(() => ({
    body: { error: { code: 404, message: "playlistNotFound" } },
    status: 404,
  }));
  const result = success(
    await run(call(watching.releases, { since: "2026-12-01T00:00:00Z" }))
  );
  assert.deepEqual(result.items, []);
});

test("channels with no uploads and channels failing, with none answering, is YouTube failing", async () => {
  const { run } = twoChannels((playlist) =>
    playlist === "UUa"
      ? {
          body: { error: { code: 404, message: "playlistNotFound" } },
          status: 404,
        }
      : {
          body: { error: { code: 500, message: "Backend Error" } },
          status: 500,
        }
  );
  const refused = failure(
    await run(call(watching.releases, { since: "2026-12-01T00:00:00Z" }))
  );
  assert.ok(refused instanceof ServiceFailed);
  assert.equal(refused.code, "unavailable");
});

test("what is new goes on by cursor: within the same channels, then with the next of them", async () => {
  // Two pages of one subscription each; the first channel put out two videos, the second one.
  const uploads: Record<string, ReturnType<typeof entry>[]> = {
    UUa: [
      entry("a1", "a-new", "2026-12-09T09:00:00Z"),
      entry("a2", "a-mid", "2026-12-05T09:00:00Z"),
    ],
    UUb: [entry("b1", "b-new", "2026-12-08T09:00:00Z")],
  };
  const { run } = standIn(
    (request) => {
      switch (resourceOf(request)) {
        case "subscriptions": {
          return request.query?.pageToken === undefined
            ? ok(page([subscription("UCa")], "second"))
            : ok(page([subscription("UCb")]));
        }
        case "channels": {
          const id = request.query?.id ?? "";
          return ok(
            page([
              {
                contentDetails: {
                  relatedPlaylists: { uploads: `UU${id.slice(2)}` },
                },
                id,
              },
            ])
          );
        }
        case "playlistItems": {
          return ok(page(uploads[request.query?.playlistId ?? ""] ?? []));
        }
        default: {
          return ok(page([]));
        }
      }
    },
    { releases_most_channels: 1 }
  );
  const since = "2026-12-01T00:00:00Z";
  // Each page needs the cursor of the one before; three at most.
  const pageFrom = async (
    cursor: string | undefined,
    left: number
  ): Promise<string[]> => {
    const result = success(
      await run(
        call(watching.releases, {
          ...(cursor === undefined ? {} : { cursor }),
          limit: 1,
          since,
        })
      )
    );
    const ids = result.items.map(({ id }) => id);
    return result.next_cursor === null || left === 1
      ? [...ids, ...(result.next_cursor === null ? [] : ["(more)"])]
      : [...ids, ...(await pageFrom(result.next_cursor, left - 1))];
  };
  assert.deepEqual(await pageFrom(undefined, 4), ["a-new", "a-mid", "b-new"]);
});

test("a walk's later pages are read from state, not from YouTube again", async () => {
  const { run, sent } = twoChannels((playlist) =>
    ok(
      page(
        playlist === "UUa"
          ? [
              entry("a1", "a-new", "2026-12-09T09:00:00Z"),
              entry("a2", "a-mid", "2026-12-05T09:00:00Z"),
            ]
          : [entry("b1", "b-new", "2026-12-08T09:00:00Z")]
      )
    )
  );
  const since = "2026-12-01T00:00:00Z";
  const { kept, pages, walkedAfterFirst } = success(
    await run(
      Effect.gen(function* walking() {
        const first = yield* call(watching.releases, { limit: 1, since });
        const walked = sent.length;
        const second = yield* call(watching.releases, {
          cursor: first.next_cursor ?? "",
          limit: 1,
          since,
        });
        const third = yield* call(watching.releases, {
          cursor: second.next_cursor ?? "",
          limit: 1,
          since,
        });
        return {
          kept: yield* call(stateGet, { key: "work", scope: RELEASES_SCOPE }),
          pages: [first, second, third].map(({ items, next_cursor }) => [
            items.map(({ id }) => id),
            next_cursor === null,
          ]),
          walkedAfterFirst: sent
            .slice(walked)
            .map((request) => resourceOf(request)),
        };
      })
    )
  );
  assert.deepEqual(pages, [
    [["a-new"], false],
    [["b-new"], false],
    [["a-mid"], true],
  ]);
  // Only each page's videos' details: no subscriptions, channels or uploads read again.
  assert.deepEqual(walkedAfterFirst, ["videos", "videos"]);
  // After its last page, the walk is deleted from state.
  assert.equal(kept, null);
});

test("a cursor this worker did not give, or one for another moment, is refused, never started over", async () => {
  const { run, sent } = twoChannels(() => ok(page([])));
  const unreadable = failure(
    await run(
      call(watching.releases, {
        cursor: "not-a-cursor",
        since: "2026-12-01T00:00:00Z",
      })
    )
  );
  assert.ok(unreadable instanceof ServiceFailed);
  assert.equal(unreadable.code, "bad_cursor");
  const other = Buffer.from(
    JSON.stringify({
      given: 0,
      page: null,
      since: "2026-11-01T00:00:00Z",
      walk: "w",
    }),
    "utf-8"
  ).toString("base64url");
  const elsewhen = failure(
    await run(
      call(watching.releases, { cursor: other, since: "2026-12-01T00:00:00Z" })
    )
  );
  assert.ok(elsewhen instanceof ServiceFailed);
  assert.equal(elsewhen.code, "bad_cursor");
  assert.match(elsewhen.reason, /2026-11-01/u);
  assert.deepEqual(sent, []);
});

/** One subscribed channel with two new videos, on the given settings. */
const channels = (tuned: Parameters<typeof standIn>[1]) =>
  standIn((request) => {
    switch (resourceOf(request)) {
      case "subscriptions": {
        return ok(page([subscription("UCa")]));
      }
      case "channels": {
        return ok(
          page([
            {
              contentDetails: { relatedPlaylists: { uploads: "UUa" } },
              id: "UCa",
            },
          ])
        );
      }
      case "playlistItems": {
        // Two new videos: a page of one leaves the walk part way, so only expiry deletes it.
        return ok(
          page([
            entry("a1", "a-new", "2026-12-09T09:00:00Z"),
            entry("a2", "a-mid", "2026-12-05T09:00:00Z"),
          ])
        );
      }
      default: {
        return ok(page([]));
      }
    }
  }, tuned);

test("a cached walk from before channel counts still serves its last page", async () => {
  const { run, sent } = channels({});
  const resume = { page: null, since: sinceUpload, walk: "earlier" };
  const cursor = Buffer.from(JSON.stringify({ ...resume, given: 0 })).toString(
    "base64url"
  );
  const answer = success(
    await run(
      Effect.gen(function* cached() {
        yield* call(stateSet, {
          key: "work",
          scope: RELEASES_SCOPE,
          value: {
            ...resume,
            at: yield* Clock.currentTimeMillis,
            items: [],
            next: null,
          },
        });
        return yield* call(watching.releases, { cursor, since: sinceUpload });
      })
    )
  );
  assert.deepEqual(answer, { account: "work", items: [], next_cursor: null });
  assert.deepEqual(sent, []);
});

test("a walk found past releases_cache_minutes is deleted and read again, never served", async () => {
  const since = "2026-12-01T00:00:00Z";
  // A walk kept long ago, with a video the channels no longer show.
  const old = {
    at: 0,
    items: [
      {
        id: "gone",
        kind: "video",
        plays_in: "YouTube",
        service: "youtube",
        title: "Gone",
        url: "https://www.youtube.com/watch?v=gone",
      },
    ],
    next: null,
    page: null,
    since,
    walk: "w-old",
  };
  const cursor = Buffer.from(
    JSON.stringify({ given: 0, page: null, since, walk: "w-old" }),
    "utf-8"
  ).toString("base64url");
  // Its cursor is read again from the channels, and the walk kept is the new one.
  const kept = channels({ releases_cache_minutes: 30 });
  const read = success(
    await kept.run(
      Effect.gen(function* expired() {
        yield* call(stateSet, {
          key: "work",
          scope: RELEASES_SCOPE,
          value: old,
        });
        const answer = yield* call(watching.releases, {
          cursor,
          limit: 1,
          since,
        });
        return {
          answer,
          stored: yield* call(stateGet, { key: "work", scope: RELEASES_SCOPE }),
        };
      })
    )
  );
  assert.deepEqual(
    read.answer.items.map(({ id }) => id),
    ["a-new"]
  );
  assert.ok(
    kept.sent.some((request) => resourceOf(request) === "subscriptions")
  );
  assert.ok(
    Predicate.hasProperty(read.stored, "at") &&
      Predicate.hasProperty(read.stored, "items")
  );
  assert.notEqual(read.stored.at, 0, "the walk kept is the new one");
  assert.ok(Array.isArray(read.stored.items) && read.stored.items.length === 2);

  // With nothing to keep, an expired walk is deleted and nothing takes its place.
  const none = channels({ releases_cache_minutes: 0 });
  const stored = success(
    await none.run(
      Effect.gen(function* deleted() {
        yield* call(stateSet, {
          key: "work",
          scope: RELEASES_SCOPE,
          value: old,
        });
        const answer = yield* call(watching.releases, { limit: 1, since });
        assert.notEqual(answer.next_cursor, null, "the walk is part way");
        return yield* call(stateGet, { key: "work", scope: RELEASES_SCOPE });
      })
    )
  );
  assert.equal(stored, null);
});
