// What leaves as a picture: a photo's bytes through the stand-in for iii's image-resize, and every
// case in which nothing leaves.
import assert from "node:assert/strict";

import { Effect, Layer } from "effect";
import { CallFailed, serve, testLayer } from "iii-effect";
import { resizeImage } from "iii-effect-adapters/image-resize";
import { test } from "vitest";

import { shown } from "../src/picture.ts";
import { PICTURE_BYTES, PICTURE_SIDE } from "../src/shapes.ts";
import { bytesOf, CARRIED, imageResize, madeJpeg } from "./testing.ts";

const show = async (
  photo: Uint8Array,
  answer?: Buffer,
  /** image-resize ends with this code. */
  code?: string
) => {
  const { asked, worker } = imageResize(answer);
  const result = await Effect.runPromise(
    Effect.result(shown(photo)).pipe(
      Effect.provide(
        serve(worker).pipe(
          Layer.provideMerge(
            testLayer({
              intercept: ({ functionId }, proceed) =>
                code !== undefined && functionId === resizeImage.id
                  ? Effect.fail(
                      new CallFailed({
                        code,
                        functionId,
                        message: "what the photo is called: garden.jpg",
                      })
                    )
                  : proceed,
            })
          )
        )
      )
    )
  );
  return { asked, result };
};

const refusal = async (...args: Parameters<typeof show>) => {
  const { asked, result } = await show(...args);
  assert.ok(result._tag === "Failure", "something left");
  return { asked, failure: result.failure };
};

test("a photo is written anew and small, also one that is small and plain already", async () => {
  const photo = madeJpeg();
  const small = madeJpeg({ height: 512 });
  const { asked, result } = await show(photo, small);
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(bytesOf(result.success), small);
  assert.equal(result.success.content[0].mime, "image/jpeg");
  assert.deepEqual(asked, [
    {
      bytes: photo,
      metadata: {
        max_bytes: PICTURE_BYTES,
        output_format: "jpeg",
        strategy: "scale-to-fit",
        target_height: PICTURE_SIDE,
        target_width: PICTURE_SIDE,
      },
    },
  ]);
});

// Prevents: iii's harness dropping the answer, which it holds twice against 256 KiB.
test("the largest picture fits what iii's harness keeps of an answer", async () => {
  const empty = madeJpeg({ scan: new Uint8Array() }).length;
  const largest = madeJpeg({ scan: Buffer.alloc(PICTURE_BYTES - empty, 7) });
  assert.equal(largest.length, PICTURE_BYTES);
  const { result } = await show(madeJpeg(), largest);
  assert.ok(result._tag === "Success");
  const answer = result.success;
  assert.ok(JSON.stringify([answer.content, answer]).length <= 262_144);
  const more = madeJpeg({ scan: Buffer.alloc(PICTURE_BYTES - empty + 1, 7) });
  const { failure } = await refusal(madeJpeg(), more);
  assert.equal(failure._tag, "LibraryRefused");
});

test.for([
  [
    "a file under 1 KB that unpacks to a giant picture",
    madeJpeg({ height: 50_001, width: 1000 }),
    /too many pixels/u,
  ],
  ["a huge file", Buffer.alloc(32 * 1024 * 1024 + 1), /too large/u],
  ["text named a photo", Buffer.from("only text".repeat(9)), /JPEG/u],
  ["an empty file", Buffer.alloc(0), /JPEG/u],
] as const)("%s never reaches a decoder", async ([, photo, why]) => {
  const { asked, failure } = await refusal(photo);
  assert.equal(failure._tag, "LibraryRefused");
  assert.match(failure.message, why);
  assert.deepEqual(asked, []);
});

test("a photo of as many pixels as image-resize takes goes on", async () => {
  const { asked } = await show(madeJpeg({ height: 50_000, width: 1000 }));
  assert.equal(asked.length, 1);
});

// Prevents: trusting image-resize to have dropped them.
for (const [what, more] of Object.entries(CARRIED)) {
  test(`a picture that still carries ${what} does not leave`, async () => {
    const { failure } = await refusal(madeJpeg(), madeJpeg({ more }));
    assert.equal(failure._tag, "LibraryRefused");
    assert.match(failure.message, /something else/u);
  });
}

test.for([
  ["a larger picture", madeJpeg({ width: PICTURE_SIDE + 1 })],
  ["a picture without height", madeJpeg({ height: 0 })],
  ["another file", Buffer.from("<html>not a picture</html>")],
] as const)("%s from image-resize does not leave", async ([, answer]) => {
  const { failure } = await refusal(madeJpeg(), answer);
  assert.equal(failure._tag, "LibraryRefused");
  assert.match(failure.message, /something else/u);
});

// INVALID_ARGS is what image-resize answers for a file it cannot read.
test.for([
  ["TIMEOUT", "LibraryUnavailable"],
  ["function_not_found", "LibraryUnavailable"],
  ["INVALID_ARGS", "LibraryRefused"],
] as const)(
  "image-resize ending with %s is %s, and its words are not repeated",
  async ([code, tag]) => {
    const { failure } = await refusal(madeJpeg(), undefined, code);
    assert.equal(failure._tag, tag);
    assert.match(failure.message, new RegExp(code, "u"));
    assert.doesNotMatch(failure.message, /garden/u);
  }
);
