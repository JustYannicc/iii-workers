// The two functions behind photos::albums::add and ::remove: the layer has the person's approval,
// so they answer the layer alone, and change nothing unless the album and the photos are called
// what the person read.
import assert from "node:assert/strict";

import { withConnect } from "connect/testing";
import type { Answer, Sent } from "connect/testing";
import { Layer } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";

import { libraryAddToAlbum, libraryRemoveFromAlbum } from "../src/contracts.ts";
import { functions as served } from "../src/functions.ts";
import { settings } from "../src/settings.ts";

const functions = served.pipe(
  Layer.provide(
    settings.of({
      batchConcurrency: 1,
      exportBucket: "photos",
      exportEntryMaxMegabytes: 200,
    })
  )
);

const change = {
  account: "personal",
  album_id: "album-1",
  album_title: "Garden",
  photos: [
    { filename: "item-1.jpg", id: "item-1" },
    { filename: "item-2.jpg", id: "item-2" },
  ],
};

const DONE: Answer = { body: {}, status: 200 };

/** Google with the album "Garden" and items named after their ids; `changed` answers the change. */
const google =
  (changed: Answer = DONE) =>
  ({ method, path }: Sent): Answer => {
    const id = path.slice(path.lastIndexOf("/") + 1);
    if (method === "POST") {
      return changed;
    }
    return {
      body: path.startsWith("/v1/albums/")
        ? { id, title: "Garden" }
        : { filename: `${id}.jpg`, id },
      status: id === "gone" ? 404 : 200,
    };
  };

const tried = async (
  input: typeof libraryAddToAlbum.input.Type,
  {
    answer = google(),
    contract = libraryAddToAlbum,
    worker = "photos",
  }: {
    readonly answer?: (request: Sent) => Answer;
    readonly contract?: typeof libraryAddToAlbum;
    readonly worker?: string;
  } = {}
) => {
  const { run, sent } = withConnect(functions, answer, { caller: { worker } });
  const result = await run(call(contract, input));
  return { posted: sent.filter(({ method }) => method === "POST"), result };
};

for (const [contract, path] of [
  [libraryAddToAlbum, "/v1/albums/album-1:batchAddMediaItems"],
  [libraryRemoveFromAlbum, "/v1/albums/album-1:batchRemoveMediaItems"],
] as const) {
  test(`${contract.id} changes the album for the layer, and for nobody else`, async () => {
    const { posted, result } = await tried(change, { contract });
    assert.ok(result._tag === "Success", JSON.stringify(result));
    assert.deepEqual(result.success, { count: 2 });
    assert.equal(posted.length, 1);
    assert.equal(posted[0]?.path, path);
    assert.deepEqual(posted[0]?.body, { mediaItemIds: ["item-1", "item-2"] });
    for (const worker of ["harness", "google-photos", "photos-2"]) {
      // oxlint-disable-next-line no-await-in-loop -- one worker after the other.
      const other = await tried(change, { contract, worker });
      assert.ok(
        other.result._tag === "Failure" &&
          other.result.failure._tag === "LibraryRefused"
      );
      assert.match(other.result.failure.reason, /only the photos layer/u);
      assert.deepEqual(other.posted, []);
    }
  });
}

test("an album or a photo called otherwise now changes nothing, and is named", async () => {
  const renamed = [
    [{ ...change, album_title: "Harbour" }, "album", "album-1"],
    [
      {
        ...change,
        photos: [
          { filename: "item-1.jpg", id: "item-1" },
          { filename: "other.jpg", id: "item-2" },
        ],
      },
      "photo",
      "item-2",
    ],
  ] as const;
  for (const [input, what, id] of renamed) {
    // oxlint-disable-next-line no-await-in-loop -- one after the other.
    const { posted, result } = await tried(input);
    assert.ok(
      result._tag === "Failure" && result.failure._tag === "NotAsApproved"
    );
    assert.equal(result.failure.what, what);
    assert.equal(result.failure.id, id);
    assert.deepEqual(posted, []);
  }
});

test("a photo that is gone refuses the change; Google failing it says it may have happened", async () => {
  const gone = await tried({
    ...change,
    photos: [{ filename: "gone.jpg", id: "gone" }],
  });
  assert.ok(
    gone.result._tag === "Failure" &&
      gone.result.failure._tag === "LibraryRefused"
  );
  assert.deepEqual(gone.posted, []);
  const failing = await tried(change, {
    answer: google({ body: { error: { code: 500 } }, status: 500 }),
  });
  assert.ok(
    failing.result._tag === "Failure" &&
      failing.result.failure._tag === "OutcomeUnknown"
  );
});
