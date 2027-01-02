// Where a comment on a merge request ends up: the version of the diff that was read, the place
// GitLab answers with after a push, and what is said when no good answer came.
import assert from "node:assert/strict";

import { ServiceUnavailable } from "connect/service";
import { wentTo } from "connect/testing";
import type { Answer, ConnectFailure, Sent } from "connect/testing";
import { Option, Schema } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";

import {
  commentMrAny,
  describeCommentMrAny,
  LineNotPlaced,
  ServiceRefused,
} from "../src/contracts.ts";
import { lineOf } from "./change.ts";
import {
  discussion,
  fromSession,
  gate,
  gitlab,
  headOf,
  mergeRequest,
  ok,
  oneByOne,
  SESSION,
  user,
  versionOf,
} from "./fixtures.ts";

const PROJECT = "team/engine";
const AT = "/api/v4/projects/team%2Fengine/merge_requests/12";
const general = {
  body: "Why this?",
  iid: 12,
  project: PROJECT,
  title_now: "Fix the thing",
};
const comment = { ...general, path: "src/a.ts" };
const [posted] = discussion.notes;

// The target branch changed: the same head, compared with another base.
const VERSIONS = [
  { ...versionOf(3), head_commit_sha: headOf(2) },
  versionOf(2),
  versionOf(1),
];
const refsOf = (id: number) => ({
  base_sha: `base${id}`,
  head_sha: headOf(id),
  start_sha: `start${id}`,
});

/** GitLab with these versions, giving `answer` to everything but reads of the merge request. */
const having = (
  versions: readonly ReturnType<typeof versionOf>[],
  answer: (sent: Sent) => Answer | ConnectFailure = () => ok(discussion)
) =>
  gitlab((request) => {
    if (request.path.endsWith("/versions")) {
      return ok(versions);
    }
    return request.path === AT
      ? ok({ ...mergeRequest, diff_refs: refsOf(3) })
      : answer(request);
  });

/** The comment sent once the person approved it. */
const approved = async (
  { run }: ReturnType<typeof gitlab>,
  input: typeof commentMrAny.input.Type
) => {
  gate.allow(commentMrAny, input, SESSION);
  return await run(call(commentMrAny, input, fromSession));
};

const readBody = Schema.decodeUnknownOption(
  Schema.Struct({ position: Schema.Unknown })
);
/** The position the comment was sent with; nothing when none was sent. */
const positionIn = (sent: readonly Sent[]) =>
  Option.getOrUndefined(
    readBody(sent.find(({ method }) => method === "POST")?.body)
  )?.position;

/** Why a comment on this diff was refused; nothing was sent. */
const refusal = async (
  read: Partial<typeof commentMrAny.input.Type>,
  versions = VERSIONS
) => {
  const worker = having(versions);
  const result = await approved(worker, { ...comment, ...read });
  assert.ok(result._tag === "Failure");
  assert.ok(result.failure instanceof LineNotPlaced);
  assert.equal(positionIn(worker.sent), undefined);
  return result.failure;
};

test("a removed or unchanged line needs the version when its head has several", async () => {
  const removed = await refusal({ old_line: 40, sha: headOf(2) });
  assert.match(removed.message, /several versions.*Give the version/u);
  const unchanged = await refusal({ line: 41, old_line: 40, sha: headOf(2) });
  assert.match(unchanged.message, /several versions.*Give the version/u);
  const worker = having(VERSIONS);
  const result = await approved(worker, {
    ...comment,
    old_line: 40,
    sha: headOf(2),
    version: 2,
  });
  assert.ok(result._tag === "Success");
  assert.deepEqual(positionIn(worker.sent), {
    ...refsOf(2),
    new_path: "src/a.ts",
    old_line: 40,
    old_path: "src/a.ts",
    position_type: "text",
  });
});

test("the head alone is enough for an added line, and where it has one version", async () => {
  const added = await approved(having(VERSIONS), {
    ...comment,
    line: 18,
    sha: headOf(2),
  });
  assert.ok(added._tag === "Success");
  const removed = await approved(having(VERSIONS), {
    ...comment,
    old_line: 40,
    sha: headOf(1),
  });
  assert.ok(removed._tag === "Success");
});

test("a version GitLab does not have, or of another head, is refused, and the head now is named", async () => {
  const gone = await refusal({ line: 18, sha: headOf(9) }, [versionOf(3)]);
  assert.equal(gone.head_sha, headOf(3));
  assert.match(gone.message, /not posted.*head 9{40}.*now 3{40}/u);
  const unknown = await refusal({ line: 18, version: 9 });
  assert.match(unknown.message, /version 9.*no such version/u);
  const other = await refusal({ line: 18, sha: headOf(2), version: 1 });
  assert.match(other.message, /belongs to the head 1{40}/u);
});

/** What the answer says of a comment on line 18 read in version 2, GitLab having it at `position`. */
const placedAt = async (
  position: Schema.JsonObject | null | undefined,
  newest = 3
) => {
  const { position: _, ...bare } = posted ?? {};
  const note = position === undefined ? bare : { ...bare, position };
  const result = await approved(
    having(newest === 2 ? [versionOf(2)] : [versionOf(3), versionOf(2)], () =>
      ok({ ...discussion, notes: [note] })
    ),
    { ...comment, line: 18, sha: headOf(2), version: 2 }
  );
  assert.ok(result._tag === "Success");
  assert.equal(result.success.note.id, 1126);
  const { note: answered, outdated, placed, sha } = result.success;
  return { line: answered.position?.new_line, outdated, placed, sha };
};
const RIGHT = {
  new_line: 18,
  new_path: "src/a.ts",
  old_line: null,
  old_path: "src/a.ts",
};

test("a comment GitLab moved along to the newest diff is placed, and the answer has its line now", async () => {
  // Somebody pushed: the line stands further down, or where it was.
  assert.deepEqual(await placedAt({ ...RIGHT, ...refsOf(3), new_line: 21 }), {
    line: 21,
    outdated: undefined,
    placed: true,
    sha: headOf(3),
  });
  const still = await placedAt({ ...RIGHT, ...refsOf(3) });
  assert.deepEqual([still.placed, still.sha], [true, headOf(3)]);
  // The target branch changed: the same head, compared with another base.
  const retargeted = await placedAt({
    ...RIGHT,
    ...refsOf(3),
    head_sha: headOf(2),
  });
  assert.equal(retargeted.placed, true);
  // The file has another name there.
  const renamed = await placedAt({
    ...RIGHT,
    ...refsOf(3),
    new_path: "src/b.ts",
  });
  assert.equal(renamed.placed, true);
});

test("a comment GitLab left on the older diff is placed there, and said to be outdated", async () => {
  assert.deepEqual(await placedAt({ ...RIGHT, ...refsOf(2) }), {
    line: 18,
    outdated: true,
    placed: true,
    sha: headOf(2),
  });
  const newest = await placedAt({ ...RIGHT, ...refsOf(2) }, 2);
  assert.deepEqual([newest.placed, newest.outdated], [true, undefined]);
});

test("a comment on another line or file of the same diff, or on none, is not placed", async () => {
  const wrong = await oneByOne(
    [
      null,
      undefined,
      { ...RIGHT, ...refsOf(2), new_line: 19 },
      { ...RIGHT, ...refsOf(2), old_line: 18 },
      { ...RIGHT, ...refsOf(2), new_path: "src/b.ts" },
      { ...RIGHT, ...refsOf(3), new_line: null },
    ],
    async (position) => await placedAt(position)
  );
  assert.deepEqual(
    wrong.map(({ outdated, placed }) => [placed, outdated]),
    wrong.map(() => [false, undefined])
  );
});

test("without a head, a comment goes to the newest diff, and one on no line has no place", async () => {
  const worker = having([], () =>
    ok({
      ...discussion,
      notes: [{ ...posted, position: { ...RIGHT, ...refsOf(3) } }],
    })
  );
  const onLine = await approved(worker, { ...comment, line: 18 });
  assert.ok(onLine._tag === "Success");
  assert.equal(onLine.success.sha, headOf(3));
  assert.equal(onLine.success.placed, true);
  assert.equal(Object.hasOwn(onLine.success, "outdated"), false);
  const loose = await approved(having([]), general);
  assert.ok(loose._tag === "Success");
  assert.equal(Object.hasOwn(loose.success, "placed"), false);
  assert.equal(Object.hasOwn(loose.success, "sha"), false);
});

const ON_READ: typeof commentMrAny.input.Type = {
  ...comment,
  line: 18,
  sha: headOf(2),
  version: 2,
};
/** What a comment fails with when GitLab answers the post like this, and has `notes`. */
const failing = async (
  answer: Answer | ConnectFailure,
  notes: Answer = ok([]),
  input = ON_READ
) => {
  const worker = having([versionOf(3), versionOf(2)], ({ method }) =>
    method === "POST" ? answer : notes
  );
  const result = await approved(worker, input);
  assert.ok(result._tag === "Failure");
  return { failure: result.failure, paths: worker.sent.map(wentTo) };
};

test("a line that diff does not have is refused in words, any other refusal stays as it was", async () => {
  const refused = { body: { message: "refused" }, status: 400 };
  const { failure } = await failing(refused);
  assert.ok(failure instanceof LineNotPlaced);
  assert.match(
    failure.message,
    /does not have the line, or because the line is unchanged and needs both line and old_line, or because the file was renamed and old_path is missing, or else because of the comment itself\..*now 3{40}/u
  );
  const renamed = await failing(refused, ok([]), {
    ...comment,
    line: 18,
    old_path: "src/old.ts",
    sha: headOf(2),
  });
  assert.ok(renamed.failure instanceof LineNotPlaced);
  assert.doesNotMatch(renamed.failure.message, /renamed/u);
  // Both numbers given, that is no reason.
  const unchanged = await failing(refused, ok([]), {
    ...comment,
    line: 18,
    old_line: 17,
    sha: headOf(2),
  });
  assert.ok(unchanged.failure instanceof LineNotPlaced);
  assert.doesNotMatch(unchanged.failure.message, /unchanged/u);
  const forbidden = await failing({ ...refused, status: 403 });
  assert.ok(forbidden.failure instanceof ServiceRefused);
  assert.equal(forbidden.failure.status, 403);
  // Neither names a diff that was read, so neither is about one.
  const newest = await failing(refused, ok([]), { ...comment, line: 18 });
  assert.ok(newest.failure instanceof ServiceRefused);
});

const FAILED = { body: {}, headers: { "retry-after": "30" }, status: 500 };
const now = () => new Date().toISOString();
const alike = (id: number, line: number, path = "src/a.ts") => ({
  ...posted,
  author: { ...user, username: "grace" },
  created_at: now(),
  id,
  position: { ...RIGHT, new_line: line, new_path: path },
});

/** The reason after a 500, GitLab's newest comments being `notes`. Sent once, looked for once. */
const reasonWith = async (notes: Answer) => {
  const { failure, paths } = await failing(FAILED, notes);
  assert.ok(failure instanceof ServiceRefused);
  assert.equal(failure.status, 500);
  assert.equal(failure.retry_after, 30);
  assert.deepEqual(paths, [
    `GET ${AT}`,
    `GET ${AT}/versions?page=1&per_page=100`,
    `POST ${AT}/discussions`,
    `GET ${AT}/notes?order_by=created_at&per_page=20&sort=desc`,
  ]);
  return failure.reason;
};

test("after GitLab failed, a comment with the same words is named, and not taken for this one", async () => {
  const other = { ...alike(8, 18), body: "Another" };
  const found = await reasonWith(ok([other, alike(7, 40)]));
  assert.match(found, /note 7 by @grace, on src\/a\.ts, line 40/u);
  // GitLab can have moved it there: another line does not make it another comment.
  assert.match(
    found,
    /If that is this account.*it is this one: after a push GitLab moves a comment to another line or a renamed file\. Then do not send it again/u
  );
  assert.doesNotMatch(found, /was saved/u);
  // The one in the same file is the likelier one, though another is newer.
  const nearer = await reasonWith(ok([alike(9, 18, "src/b.ts"), alike(7, 18)]));
  assert.match(nearer, /note 7 by/u);
  assert.match(
    await reasonWith(ok([{ ...alike(5, 1), position: null }])),
    /note 5 by @grace, on no line/u
  );
});

test("after GitLab failed, no such comment, an older one or no answer are told apart", async () => {
  const none = /No comment with this text.*most likely it was not saved/u;
  assert.match(await reasonWith(ok([])), none);
  const old = { ...alike(7, 18), created_at: "2026-12-02T10:00:00.000Z" };
  assert.match(await reasonWith(ok([old])), none);
  assert.match(
    await reasonWith({ body: {}, status: 502 }),
    /could not be read either/u
  );
});

test.each([301, 302, 303, 307, 308])(
  "after a %i the worker looks once too, and sends nothing again",
  async (status) => {
    const moved = {
      body: null,
      headers: { location: "https://login.example.com/sign-in" },
      status,
    };
    const { failure, paths } = await failing(moved, ok([alike(7, 18)]));
    assert.ok(failure instanceof ServiceRefused);
    assert.equal(failure.status, status);
    assert.match(
      failure.reason,
      /^A comment with this text.*note 7.*do not send it again/u
    );
    assert.equal(paths.filter((path) => path.startsWith("POST")).length, 1);
    assert.equal(paths.filter((path) => path.includes("/notes")).length, 1);
  }
);

test("after no answer came the worker looks once too, and sends nothing again", async () => {
  const timeout = new ServiceUnavailable({
    reason: "GitLab did not answer: timeout",
    service: "GitLab",
  });
  const { failure, paths } = await failing(timeout, ok([alike(7, 18)]));
  assert.ok(failure instanceof ServiceUnavailable);
  assert.match(
    failure.reason,
    /^GitLab did not answer: timeout\. A comment with this text.*note 7/u
  );
  assert.equal(paths.filter((path) => path.startsWith("POST")).length, 1);
  assert.equal(paths.filter((path) => path.includes("/notes")).length, 1);
});

test("a comment that certainly was not sent is not there, so nobody looks or says that it may be", async () => {
  for (const unsent of [
    new ServiceUnavailable({
      reason:
        "connect could not take the request, so nothing was sent; try again",
      said: { args: {}, id: "kit.connect-not-asked" },
      service: "gitlab",
    }),
    new ServiceUnavailable({
      not_sent: true,
      reason: "GitLab did not answer: it could not be reached",
      service: "gitlab",
    }),
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- one after the other.
    const { failure, paths } = await failing(unsent, ok([alike(7, 18)]));
    assert.ok(failure instanceof ServiceUnavailable);
    assert.equal(failure.reason, unsent.reason);
    assert.equal(paths.filter((path) => path.includes("/notes")).length, 0);
  }
});

/** The lines for longer and longer paths, up to the one that is refused for having no room. */
const linesFor = async (read: Partial<typeof commentMrAny.input.Type>) =>
  await Promise.all(
    Array.from(
      { length: 36 },
      async (_, at) =>
        await lineOf(describeCommentMrAny, {
          ...comment,
          ...read,
          account: "a-company",
          body: "Why is this one here? ".repeat(9),
          line: 18,
          path: `src/${"parts/".repeat(at)}a.ts`,
        })
    )
  );
const forms = (lines: readonly string[], said: RegExp) => {
  const shown = lines.filter((one) => !one.startsWith("This will be refused"));
  // The longest is refused, so the shortest form was tried.
  assert.ok(shown.length < lines.length);
  return new Set(shown.map((one) => said.exec(one)?.[0] ?? assert.fail(one)));
};

test("the line says which diff a comment is on, however little room it has", async () => {
  const [read, newest] = await Promise.all([
    linesFor({ sha: headOf(2), version: 2 }),
    linesFor({}),
  ]);
  assert.deepEqual(
    [
      ...forms(
        read,
        /, (?:in its diff at 2{8}…|DIFF @2{7}), diff version 2(?=\.)/u
      ),
    ],
    [
      ", in its diff at 22222222…, diff version 2",
      ", DIFF @2222222, diff version 2",
    ]
  );
  assert.deepEqual(
    [
      ...forms(
        newest,
        /, (?:in its newest diff, later pushes(?: too)?|LATEST DIFF)(?=\.)/u
      ),
    ],
    [
      ", in its newest diff, later pushes too",
      ", in its newest diff, later pushes",
      ", LATEST DIFF",
    ]
  );
});
