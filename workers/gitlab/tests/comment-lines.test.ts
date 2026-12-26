// A comment on a line named in one object, as a page has it, and one on several lines: GitLab wants the
// first and the last by a code that counts the lines of both files.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";

import { Option, Predicate, Schema } from "effect";
import { test } from "vitest";

import { commentMrAny, LineNotPlaced } from "../src/contracts.ts";
import { linesOf, rangeIn } from "../src/line-range.ts";
import { discussion, ok, versionOf } from "./fixtures.ts";
import {
  approved,
  failureOf,
  fileOf,
  HEAD,
  onMr,
  whyWrong,
  world,
} from "./work-world.ts";

const PATH = "src/a.ts";
const DIFF = `@@ -10,4 +10,5 @@ const a = 1;
 ten
-eleven
+eleven again
+eleven and a half
 twelve
 thirteen
@@ -30,2 +31,3 @@
 thirty
+new
 thirty one
\\ No newline at end of file
`;
const code = (old_line: number, new_line: number) =>
  `${createHash("sha1").update(PATH).digest("hex")}_${old_line}_${new_line}`;

test("a diff's lines are counted as GitLab counts them", () => {
  assert.deepEqual(
    linesOf(DIFF).map(({ hunk, new_line, old_line, type }) => [
      hunk,
      type,
      old_line,
      new_line,
    ]),
    [
      [1, undefined, 10, 10],
      [1, "old", 11, 11],
      [1, "new", 12, 11],
      [1, "new", 12, 12],
      [1, undefined, 12, 13],
      [1, undefined, 13, 14],
      [2, undefined, 30, 31],
      [2, "new", 31, 32],
      [2, undefined, 31, 33],
    ]
  );
});

/** Why these are no lines of one part of the diff. */
const whyNot = (lines: Parameters<typeof rangeIn>[2]) => {
  const range = rangeIn(DIFF, PATH, lines);
  assert.ok(Predicate.isString(range));
  return range;
};

test("several lines go from the first to the last, also from a removed one to an added one", () => {
  assert.deepEqual(
    rangeIn(DIFF, PATH, { end: { new_line: 12 }, start: { old_line: 11 } }),
    {
      end: { line_code: code(12, 12), new_line: 12, type: "new" },
      start: { line_code: code(11, 11), old_line: 11, type: "old" },
    }
  );
  assert.deepEqual(
    rangeIn(DIFF, PATH, {
      end: { new_line: 14, old_line: 13 },
      start: { new_line: 13, old_line: 12 },
    }),
    {
      end: { line_code: code(13, 14), new_line: 14, old_line: 13 },
      start: { line_code: code(12, 13), new_line: 13, old_line: 12 },
    }
  );
  assert.match(
    whyNot({ end: { new_line: 32 }, start: { new_line: 11 } }),
    /two parts of the diff/u
  );
  // The removed line 11 stands before both added ones.
  assert.match(
    whyNot({ end: { old_line: 11 }, start: { new_line: 12 } }),
    /first of these lines stands after the last/u
  );
  // Line 13 is there, but unchanged: it takes both of its numbers.
  assert.match(
    whyNot({ end: { new_line: 12 }, start: { new_line: 13 } }),
    /does not show the first/u
  );
});

const on = { head_sha: HEAD, new_line: 12, path: PATH, version: "2" };
const bodyOf = Schema.decodeUnknownOption(
  Schema.Struct({ position: Schema.Unknown })
);
const rangeOf = Schema.decodeUnknownOption(
  Schema.Struct({
    position: Schema.Struct({ line_range: Schema.Unknown }),
  })
);
const having = (file = fileOf(DIFF), versions = [versionOf(3), versionOf(2)]) =>
  world((at) => {
    if (at === "GET /versions/2") {
      return ok({ diffs: [file] });
    }
    if (at === "GET /versions") {
      return ok(versions);
    }
    return at === "POST /discussions" ? ok(discussion) : undefined;
  });
const comment = async (
  more: Partial<typeof commentMrAny.input.Type>,
  worker = having()
) => {
  const { result, went } = await approved(worker, commentMrAny, {
    ...onMr,
    body: "Why this?",
    ...more,
  });
  const post = worker.sent.find(({ method }) => method === "POST");
  const position = Option.getOrUndefined(bodyOf(post?.body))?.position;
  const range = Option.getOrUndefined(rangeOf(post?.body))?.position.line_range;
  return { position, range, result, went };
};

test("a line in one object goes where the same line goes in its own fields", async () => {
  const [one, other] = [
    await comment({ on }),
    await comment({ line: 12, path: PATH, sha: HEAD, version: 2 }),
  ];
  assert.ok(one.position !== undefined);
  assert.deepEqual(one.position, other.position);
  assert.deepEqual(one.went, other.went);
});

test("several lines are read in the version they were seen in", async () => {
  const { position, went } = await comment({
    on: { ...on, start_old_line: 11 },
  });
  assert.ok(went.includes("GET /versions/2"));
  assert.deepEqual(position, {
    base_sha: "base2",
    head_sha: HEAD,
    line_range: {
      end: { line_code: code(12, 12), new_line: 12, type: "new" },
      start: { line_code: code(11, 11), old_line: 11, type: "old" },
    },
    new_line: 12,
    new_path: PATH,
    old_path: PATH,
    position_type: "text",
    start_sha: "start2",
  });
});

test("lines that diff does not show are no place, and nothing is posted", async () => {
  const { position, result } = await comment({
    on: { ...on, start_new_line: 2 },
  });
  assert.equal(position, undefined);
  const failure = failureOf({ result });
  assert.ok(failure instanceof LineNotPlaced);
  assert.match(failure.message, /does not show the first of these lines/u);
});

test("a first line of the old file needs the version, when its head has several", async () => {
  // The target branch changed: the same head, compared with another base.
  const versions = [{ ...versionOf(3), head_commit_sha: HEAD }, versionOf(2)];
  const { version: _, ...seen } = on;
  const { result } = await comment(
    { on: { ...seen, start_old_line: 11 } },
    having(fileOf(DIFF), versions)
  );
  const failure = failureOf({ result });
  assert.ok(failure instanceof LineNotPlaced);
  assert.match(failure.message, /several versions.*Give the version/u);
});

test("where GitLab does not show the file, several lines go by their numbers alone", async () => {
  const hidden = [{ collapsed: true }, { too_large: true }, {}];
  for (const [index, more] of hidden.entries()) {
    // oxlint-disable-next-line no-await-in-loop -- each spends an approval of the same call.
    const { range } = await comment(
      { on: { ...on, start_old_line: 11 } },
      having(fileOf(index === 2 ? "" : DIFF, more))
    );
    assert.deepEqual(range, {
      end: { new_line: 12, type: "new" },
      start: { old_line: 11, type: "old" },
    });
  }
});

test("both ways at once, or a line of a diff that is gone, are refused", async () => {
  const wrong: readonly (readonly [
    Partial<typeof commentMrAny.input.Type>,
    RegExp,
  ])[] = [
    [{ line: 12, on, path: PATH }, /not both/u],
    [{ on: { ...on, outdated: true } }, /belong to another diff/u],
    [{ on: { head_sha: HEAD, path: PATH } }, /needs new_line, old_line/u],
  ];
  await Promise.all(
    wrong.map(async ([input, why]) => {
      const call = { ...onMr, body: "x", ...input };
      assert.match(await whyWrong(commentMrAny, call), why);
    })
  );
});
