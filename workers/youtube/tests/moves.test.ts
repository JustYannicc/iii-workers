// Moving a video within a playlist, the reasons to report one for, and reporting one, on connect's
// stand-in: what each sends to YouTube, or, for the held report, that nothing is sent.
import assert from "node:assert/strict";
import { test } from "node:test";

import { call } from "iii-effect";

import {
  movePlaylistItem,
  NotOffered,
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

await test("reporting a video refuses first: NotOffered with its route, no allow spent, nothing sent, not even the channel check", async () => {
  const { approvals, checks, run, sent } = standIn(noContent);
  const report = { id: "v1", reason_id: "S" };
  const fromSession = { metadata: { __harness_session: "s_1" } };
  approvals.allow(reportVideo, report, "s_1");
  const refused = failure(await run(call(reportVideo, report, fromSession)));
  assert.ok(refused instanceof NotOffered);
  assert.match(refused.route, /Report menu/u);
  assert.deepEqual(approvals.asked, []);
  assert.equal(approvals.size, 1);
  assert.deepEqual(checks, []);
  assert.deepEqual(sent, []);
});
