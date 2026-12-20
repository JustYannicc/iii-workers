// Twitch's providers behind the watching layer's own router, served the way watching serves a
// service in its tests (withWatching, with this worker's settings): a caller of watching:: reaches
// Twitch without knowing it is there. Connect stands in with Twitch's answers (behindRouter).
import assert from "node:assert/strict";

import { SignInRequired } from "connect/contracts";
import type { Sent } from "connect/testing";
import { call } from "iii-effect";
import { test } from "vitest";
import {
  getProgress,
  listReleases,
  listServices,
  listSubscriptions,
} from "watching/contracts";

import {
  alpha,
  behindRouter,
  beta,
  ok,
  refused,
  stream,
  video,
} from "./fixtures.ts";

const helix = (request: Sent) => {
  switch (request.path) {
    case "/helix/streams/followed": {
      return ok({ data: [stream("live-a", alpha)] });
    }
    case "/helix/channels/followed": {
      return ok({ data: [alpha] });
    }
    case "/helix/videos": {
      return ok({ data: [video("v1", alpha, "2026-12-09T10:00:00Z")] });
    }
    default: {
      return ok({ data: [] });
    }
  }
};

test("the layer lists Twitch and every operation it serves", async () => {
  const { run } = behindRouter(helix);
  const result = await run(call(listServices, {}));
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.services, [
    {
      operations: [
        "history::list",
        "list-items::add",
        "list-items::list",
        "list-items::remove",
        "lists::list",
        "progress::get",
        "progress::set",
        "releases::list",
        "subscriptions::list",
        "watched::set",
      ],
      service: "twitch",
      version: 1,
    },
  ]);
});

test("what came out and what is followed reach a caller of the layer from Twitch", async () => {
  const { run } = behindRouter(helix);
  const releases = await run(
    call(listReleases, { since: "2026-12-01T00:00:00Z" })
  );
  assert.ok(releases._tag === "Success");
  assert.deepEqual(
    releases.success.items.map(({ id, kind }) => `${kind}:${id}`),
    ["stream:live-a", "video:v1"]
  );
  assert.deepEqual(releases.success.problems, []);

  const subscriptions = await run(
    call(listSubscriptions, { accounts: { twitch: ["work"] } })
  );
  assert.ok(subscriptions._tag === "Success");
  assert.deepEqual(
    subscriptions.success.subscriptions.map(({ live, name, paid }) => ({
      live,
      name,
      paid,
    })),
    [{ live: true, name: "Alpha", paid: false }]
  );
});

test("a refusal reaches the caller of the layer typed, and a sign-in problem names its link", async () => {
  const { run } = behindRouter(helix);
  const progress = await run(
    call(getProgress, { item_ids: ["v1"], service: "twitch" })
  );
  assert.ok(progress._tag === "Failure");
  assert.equal(progress.failure._tag, "NotOffered");

  const { run: signedOut } = behindRouter(
    () =>
      new SignInRequired({
        account: "work",
        reason: "Twitch ended the sign-in.",
        service: "twitch",
        sign_in_url: "https://engine.example.com/connect/start?service=twitch",
      })
  );
  const releases = await signedOut(
    call(listReleases, { since: "2026-12-01T00:00:00Z" })
  );
  assert.ok(releases._tag === "Success");
  assert.deepEqual(
    releases.success.problems.map(({ code, service: which, sign_in_url }) => [
      which,
      code,
      sign_in_url,
    ]),
    [
      [
        "twitch",
        "sign_in_required",
        "https://engine.example.com/connect/start?service=twitch",
      ],
    ]
  );
});

test("a channel Twitch refuses reaches a caller of the layer as a skipped problem", async () => {
  const { run } = behindRouter((request) => {
    if (request.path === "/helix/channels/followed") {
      return ok({ data: [alpha, beta] });
    }
    if (request.path === "/helix/videos" && request.query?.user_id === "22") {
      return refused(404, "gone");
    }
    return helix(request);
  });
  const releases = await run(
    call(listReleases, { since: "2026-12-01T00:00:00Z" })
  );
  assert.ok(releases._tag === "Success");
  assert.deepEqual(releases.success.problems, [
    {
      code: "skipped",
      message: "1 sources were not shown by the service",
      service: "twitch",
    },
  ]);
});
