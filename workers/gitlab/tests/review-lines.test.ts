// Where the comments of a review go: each on the diff its line was read in, and none anywhere when one of
// them has no place there.
import assert from "node:assert/strict";

import { AnswerTooLarge } from "connect/service";
import type { Answer, ConnectFailure } from "connect/testing";
import { Option, Schema } from "effect";
import { test } from "vitest";

import { LineNotPlaced } from "../src/contracts.ts";
import { ok, versionOf } from "./fixtures.ts";
import type { Fields } from "./own-world.ts";
import { keeping, lineAt, NEW, NEWEST, OLD, THREE } from "./review-world.ts";
import {
  answerOf,
  failureOf,
  fileOf,
  HEAD,
  onMr,
  TWENTY,
} from "./work-world.ts";

/** A review of these comments beside a good one, on a diff with these files. */
const placing = async (
  on: Partial<ReturnType<typeof lineAt>> & Fields,
  files: Answer | ConnectFailure = ok({ diffs: [fileOf(TWENTY)] })
) => {
  const there = keeping(NEW, { ...NEWEST, "GET /versions/2": files });
  const { new_line: _, ...at } = lineAt(1);
  const [first] = THREE;
  assert.ok(first);
  const { result, went } = await there.send({
    ...onMr,
    comments: [first, { body: "Why?", on: { ...at, ...on } }],
  });
  return { result, written: went.filter((one) => !one.startsWith("GET")) };
};

test.each([
  ["an added line", { new_line: 21 }, /no added line 21 there/u],
  ["a removed line", { old_line: 4 }, /no removed line 4 there/u],
  ["a file", { new_line: 1, path: "src/b.ts" }, /does not have the file/u],
] as const)(
  "%s its diff does not have stops all of it before anything is sent, and is named",
  async (_, on, why) => {
    const { result, written } = await placing(on);
    const failure = failureOf({ result });
    assert.ok(failure instanceof LineNotPlaced);
    assert.match(failure.reason, /^comment 2 \(src\/[ab]\.ts, line \d+/u);
    assert.match(failure.reason, why);
    assert.match(failure.reason, /Nothing of the review was sent/u);
    assert.deepEqual(written, []);
  }
);

test("a line only GitLab can tell of is left to it", async () => {
  const large = new AnswerTooLarge({
    bytes: 11_000_000,
    most: 10_000_000,
    service: "GitLab",
  });
  const cases = [
    // Unchanged, outside the parts the diff shows; and one it does have.
    [{ new_line: 90, old_line: 71 }],
    [{ old_line: 5 }],
    // A file GitLab does not show, by either word or by none, and a diff too large to be handed on.
    [{ new_line: 90 }, ok({ diffs: [fileOf("", { too_large: true })] })],
    [{ new_line: 90 }, ok({ diffs: [fileOf(TWENTY, { collapsed: true })] })],
    [{ new_line: 90 }, ok({ diffs: [fileOf("")] })],
    [{ new_line: 90 }, large],
  ] as const;
  for (const [on, files] of cases) {
    // oxlint-disable-next-line no-await-in-loop -- one after the other says which one it was.
    const { result } = await placing(on, files);
    assert.equal(answerOf({ result }).comments, 2, JSON.stringify(on));
  }
});

const placeSent = Schema.decodeUnknownOption(
  Schema.Struct({ position: Schema.Struct({ old_path: Schema.String }) })
);
test("a renamed file goes by the name GitLab says it had, whatever the call says or leaves out", async () => {
  const renamed = fileOf(TWENTY, {
    old_path: "src/old.ts",
    renamed_file: true,
  });
  const there = keeping(NEW, {
    ...NEWEST,
    "GET /versions/2": ok({ diffs: [renamed] }),
  });
  const on = lineAt(18);
  // An unchanged line too, though whether it is there only GitLab can tell.
  const lines = [on, { ...on, old_path: "src/b.ts" }, { ...on, old_line: 2 }];
  answerOf(
    await there.send({
      ...onMr,
      comments: lines.map((line) => ({ body: "Why?", on: line })),
    })
  );
  const paths = there.worker.sent.flatMap(({ body }) =>
    Option.match(placeSent(body), {
      onNone: () => [],
      onSome: ({ position }) => [position.old_path],
    })
  );
  assert.deepEqual(paths, ["src/old.ts", "src/old.ts", "src/old.ts"]);
});

test("where a newer diff is there, the answer says that it does not know where the comments stand", async () => {
  const newer = answerOf(await keeping(NEW).send());
  assert.match(
    newer.note ?? "",
    /newer diff.*where they stand now this does not know, and gitlab::mr::discussions/u
  );
  const both = answerOf(await keeping(OLD).send());
  assert.match(both.note ?? "", /each comment on its own.*newer diff/u);
});

test("a first line of the old file needs the version, when its head has several", async () => {
  const there = keeping(NEW, {
    "GET /versions": ok([
      { ...versionOf(3), head_commit_sha: HEAD },
      versionOf(2),
    ]),
  });
  const { version: _, ...on } = lineAt(3);
  const { result } = await there.send({
    ...onMr,
    comments: [{ body: "Why?", on: { ...on, start_old_line: 5 } }],
  });
  const failure = failureOf({ result });
  assert.ok(failure instanceof LineNotPlaced);
  assert.match(failure.message, /several versions.*Give the version/u);
});
