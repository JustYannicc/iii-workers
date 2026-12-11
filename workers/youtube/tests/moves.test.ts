// Moving a video within a playlist and reporting a video, on connect's stand-in: what each sends
// to YouTube, and that neither is sent for an account without a YouTube channel.
import assert from "node:assert/strict";
import { test } from "node:test";

import { call } from "iii-effect";

import {
  movePlaylistItem,
  NoChannel,
  reportReasons,
  reportVideo,
  ServiceRefused,
} from "../src/contracts.ts";
import {
  entry,
  failure,
  noContent,
  ok,
  page,
  standIn,
  success,
} from "./fixtures.ts";

await test("moving a video finds its entry, then puts it at the position as YouTube (changes)", async () => {
  const { checks, run, sent } = standIn((request) =>
    request.method === "GET" ? ok(page([entry("e7", "v1")])) : ok({ id: "e7" })
  );
  success(
    await run(
      call(movePlaylistItem, { item_id: "v1", list: "PL1", position: 0 })
    )
  );
  assert.equal(checks.length, 1, "the channel is checked first");
  assert.deepEqual(sent[0]?.query, {
    maxResults: "1",
    part: "snippet,contentDetails",
    playlistId: "PL1",
    videoId: "v1",
  });
  assert.deepEqual(sent[1], {
    body: {
      id: "e7",
      snippet: {
        playlistId: "PL1",
        position: 0,
        resourceId: { kind: "youtube#video", videoId: "v1" },
      },
    },
    method: "PUT",
    path: "/youtube/v3/playlistItems",
    query: { part: "snippet" },
    service: "youtube-manage",
  });
});

await test("moving a video that is not on the playlist is a 404, and nothing is changed", async () => {
  const { run, sent } = standIn(ok(page([])));
  const refused = failure(
    await run(
      call(movePlaylistItem, { item_id: "v1", list: "PL1", position: 2 })
    )
  );
  assert.ok(refused instanceof ServiceRefused);
  assert.equal(refused.status, 404);
  assert.deepEqual(
    sent.map(({ method }) => method),
    ["GET"]
  );
});

await test("the reasons to report a video come with their finer reasons", async () => {
  const { run, sent } = standIn(
    ok(
      page([
        {
          id: "V",
          kind: "youtube#videoAbuseReportReason",
          snippet: {
            label: "Violent or repulsive content",
            secondaryReasons: [{ id: "33", label: "Adults fighting" }],
          },
        },
        { id: "S", snippet: { label: "Spam or misleading" } },
      ])
    )
  );
  const { reasons } = success(
    await run(call(reportReasons, { language: "en" }))
  );
  assert.deepEqual(sent[0]?.query, { hl: "en", part: "snippet" });
  assert.deepEqual(reasons, [
    {
      id: "V",
      label: "Violent or repulsive content",
      secondary: [{ id: "33", label: "Adults fighting" }],
    },
    { id: "S", label: "Spam or misleading", secondary: [] },
  ]);
});

await test("reporting a video sends its reason as YouTube (changes), and never without a channel", async () => {
  const { checks, run, sent } = standIn(noContent);
  success(await run(call(reportVideo, { id: "v1", reason_id: "S" })));
  assert.equal(checks.length, 1);
  assert.deepEqual(sent, [
    {
      body: { reasonId: "S", videoId: "v1" },
      method: "POST",
      path: "/youtube/v3/videos/reportAbuse",
      query: {},
      service: "youtube-manage",
    },
  ]);
  const without = standIn(noContent, {}, { channel: false });
  const refused = failure(
    await without.run(call(reportVideo, { id: "v1", reason_id: "S" }))
  );
  assert.ok(refused instanceof NoChannel);
  assert.deepEqual(without.sent, []);
});
