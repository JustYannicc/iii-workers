// A review sent as one: nothing half sent without a word, and no draft of the person's own published or
// deleted.
import assert from "node:assert/strict";

import { Effect, Fiber } from "effect";
import { createLogger } from "evlog";
import { EvlogLogger } from "iii-effect";
import { test } from "vitest";

import {
  LineNotPlaced,
  reviewMr,
  reviewMrAny,
  ServiceRefused,
} from "../src/contracts.ts";
import { publishesNamed, sendAsOne } from "../src/drafts.ts";
import { headOf } from "./fixtures.ts";
import {
  AWAY,
  keeping,
  LATE,
  lineAt,
  NEW,
  NEWEST,
  OLD,
  review,
  THEIRS,
  THREE,
} from "./review-world.ts";
import {
  answerOf,
  endOf,
  failureOf,
  HEAD,
  onMr,
  refused,
  whyWrong,
} from "./work-world.ts";

test("GitLab that can publishes the comments together, and only them", async () => {
  const there = keeping(NEW, NEWEST);
  const { result, went } = await there.send();
  assert.deepEqual(answerOf({ result }), {
    approved: false,
    comments: 3,
    unchanged: false,
  });
  assert.deepEqual(there.published, [5, 6, 7]);
  assert.deepEqual(there.drafts(), [THEIRS]);
  assert.equal(went.filter((one) => one.startsWith("PUT")).length, 0);
  // The three were read in one diff: its version looked up once, and it read once.
  assert.deepEqual(
    went.filter((one) => one.includes("/versions")),
    ["GET /versions?page=1&per_page=100", "GET /versions/2"]
  );
});

test("an older one would publish the person's own drafts too, so each goes alone", async () => {
  const there = keeping(OLD);
  const answer = answerOf(await there.send());
  assert.match(answer.note ?? "", /each comment on its own/u);
  assert.deepEqual(there.published, [5, 6, 7]);
  assert.deepEqual(there.drafts(), [THEIRS]);
});

test("one that does not say its version counts as older", async () => {
  const there = keeping(NEW, { "GET /api/v4/version": refused(403) });
  answerOf(await there.send());
  assert.deepEqual(there.drafts(), [THEIRS]);
  assert.deepEqual(
    ["19.7.0", "19.10.1-ee", "20.0.0-pre", "19.7.0-pre", "19.6.9", "x"].map(
      publishesNamed
    ),
    [true, true, true, false, false, false]
  );
});

test("when GitLab refuses a comment, those before it are taken back and nothing was sent", async () => {
  const there = keeping(NEW, { "POST /draft_notes 7": refused(400) });
  const failure = failureOf(await there.send());
  assert.ok(failure instanceof LineNotPlaced);
  assert.match(
    failure.message,
    /did not take comment 3 \(src\/a\.ts, line 3\).*Nothing of the review was sent/u
  );
  assert.deepEqual(there.published, []);
  assert.deepEqual(there.drafts(), [THEIRS]);
  const forbidden = keeping(NEW, { "POST /draft_notes 5": refused(403) });
  const other = failureOf(await forbidden.send());
  assert.ok(other instanceof ServiceRefused);
  assert.equal(other.status, 403);
});

test("a draft that cannot be taken back is named", async () => {
  const there = keeping(NEW, {
    "DELETE /draft_notes/5": refused(500),
    "POST /draft_notes 6": refused(403),
  });
  const { code, reason } = endOf(await there.send());
  assert.equal(code, "half_done");
  assert.match(
    reason,
    /was not sent.*a draft .*did not delete: 5\. Delete it/u
  );
  assert.deepEqual(there.drafts(), [THEIRS, 5]);
});

test.each([
  ["no answer", AWAY],
  ["an error of its own", refused(500)],
  ["a redirect", refused(302)],
])(
  "after %s to a draft it looks for one with the same words, and guesses none to be ours",
  async (_, answer) => {
    const at = "POST /draft_notes 6";
    const none = endOf(await keeping(NEW, { [at]: answer }).send());
    assert.equal(none.code, "half_done");
    assert.match(
      none.reason,
      /No draft with the words of comment 2 \(src\/a\.ts, line 2\) is there.*can still come/u
    );
    const kept = keeping(NEW, { [at]: answer }, { happens: [at] });
    const { reason } = endOf(await kept.send());
    assert.match(
      reason,
      /Draft 6 has the words of comment 2 .*If the person did not write it, it is this one/u
    );
    assert.deepEqual(kept.drafts(), [THEIRS, 6]);
  }
);

test("a draft GitLab may have kept is told where the drafts cannot be read", async () => {
  const there = keeping(NEW, {
    "GET /draft_notes": refused(500),
    "POST /draft_notes 6": AWAY,
  });
  const { code, reason } = endOf(await there.send());
  assert.equal(code, "half_done");
  assert.match(
    reason,
    /may have kept comment 2 \(src\/a\.ts, line 2\) as a draft.*could not be read/u
  );
});

test("a redirect to the publishing is looked into as no answer is", async () => {
  const at = "POST /draft_notes/bulk_publish";
  const out = keeping(NEW, { [at]: refused(302) }, { happens: [at] });
  assert.equal(answerOf(await out.send()).comments, 3);
  const open = endOf(await keeping(NEW, { [at]: refused(302) }).send());
  assert.equal(open.code, "unavailable");
  assert.match(open.reason, /3 of its 3 comments were drafts still/u);
});

test("one after the other, what is out stays out and the rest is taken back", async () => {
  const there = keeping(OLD, { "PUT /draft_notes/6/publish": refused(403) });
  const { code, reason } = endOf(await there.send());
  assert.equal(code, "half_done");
  assert.match(
    reason,
    /^1 of its 3 comments were sent, the first ones; the rest was stopped\. Look at gitlab::mr::discussions/u
  );
  assert.deepEqual(there.published, [5]);
  assert.deepEqual(there.drafts(), [THEIRS]);
});

test("the first one refused means that nothing was sent", async () => {
  const there = keeping(OLD, { "PUT /draft_notes/5/publish": refused(403) });
  const failure = failureOf(await there.send());
  assert.ok(failure instanceof ServiceRefused);
  assert.deepEqual(there.published, []);
  assert.deepEqual(there.drafts(), [THEIRS]);
});

test("without an answer it looks whether they are drafts still", async () => {
  const out = keeping(
    NEW,
    { "POST /draft_notes/bulk_publish": LATE },
    { happens: ["POST /draft_notes/bulk_publish"] }
  );
  assert.equal(answerOf(await out.send()).comments, 3);
  const each = keeping(
    OLD,
    { "PUT /draft_notes/6/publish": AWAY },
    { happens: ["PUT /draft_notes/6/publish"] }
  );
  assert.equal(answerOf(await each.send()).comments, 3);
  // Still there: GitLab may be at it, so nothing is deleted, and nobody is told that it failed.
  const open = keeping(NEW, { "POST /draft_notes/bulk_publish": LATE });
  const late = endOf(await open.send());
  assert.equal(late.code, "timeout");
  assert.match(late.reason, /3 of its 3 comments were drafts still.*5, 6, 7/u);
  assert.deepEqual(open.drafts(), [THEIRS, 5, 6, 7]);
  const next = keeping(OLD, { "PUT /draft_notes/6/publish": AWAY });
  const half = endOf(await next.send());
  assert.equal(half.code, "half_done");
  assert.match(
    half.reason,
    /^1 of its 3.*The next one, draft 6, may be out too/u
  );
  assert.deepEqual(next.drafts(), [THEIRS, 6]);
});

test("when GitLab gives no answer for the first one, it is not called unsent", async () => {
  const [first] = THREE;
  assert.ok(first);
  const at = "PUT /draft_notes/5/publish";
  const looks = [{}, { "GET /draft_notes": refused(500) }];
  for (const comments of [[first], THREE]) {
    for (const look of looks) {
      const there = keeping(OLD, { [at]: LATE, ...look });
      // oxlint-disable-next-line no-await-in-loop -- one after the other says which one it was.
      const { code, reason } = endOf(await there.send({ ...onMr, comments }));
      assert.equal(code, "half_done");
      assert.match(
        reason,
        /^the review was not sent as a whole\. Draft 5, its first comment, may be out\. Look at gitlab::mr::discussions/u
      );
      // The others are taken back, and the one GitLab may be at is not.
      assert.deepEqual(there.drafts(), [THEIRS, 5]);
    }
  }
});

test("where that cannot be read either, the failure names the drafts it made", async () => {
  const there = keeping(NEW, {
    "GET /draft_notes": refused(500),
    "POST /draft_notes/bulk_publish": LATE,
  });
  const { code, reason } = endOf(await there.send());
  assert.equal(code, "timeout");
  assert.match(reason, /the drafts 5, 6, 7: whether they are drafts still/u);
});

const SUBMITTED = /may have been submitted in GitLab, and be out\. Look at/u;
test.each([
  ["a comment is refused", NEW, "POST /draft_notes 7", 400, "5, 6"],
  [
    "all are to be published",
    NEW,
    "POST /draft_notes/bulk_publish",
    403,
    "5, 6, 7",
  ],
  [
    "the first is to be published",
    OLD,
    "PUT /draft_notes/5/publish",
    0,
    "5, 6, 7",
  ],
] as const)(
  "when the person submits their review as %s, nobody is told that nothing was sent",
  async (_, version, at, status, gone) => {
    const fails = status === 0 ? {} : { [at]: refused(status) };
    const there = keeping(version, fails, { submitsAt: at });
    const { code, reason } = endOf(await there.send());
    assert.equal(code, "half_done");
    assert.match(reason, SUBMITTED);
    assert.ok(reason.includes(`Drafts ${gone} of it`), reason);
    assert.doesNotMatch(reason, /was not sent\.|[Nn]othing/u);
  }
);

test("what this sent itself is counted beside what the person submitted", async () => {
  const at = "PUT /draft_notes/6/publish";
  const there = keeping(OLD, {}, { submitsAt: at });
  const { code, reason } = endOf(await there.send());
  assert.equal(code, "half_done");
  assert.match(reason, /^1 of its 3 comments were sent.*Drafts 6, 7 of it/u);
  assert.match(reason, SUBMITTED);
});

test("nothing ends the sending in the middle, or drafts would stay that nobody knows of", async () => {
  let fiber: Fiber.Fiber<unknown, unknown> | undefined;
  const there = keeping(
    NEW,
    {},
    {
      during: (key) => {
        if (key === "POST /draft_notes 6") {
          fiber?.interruptUnsafe();
        }
      },
      owner: "harness",
    }
  );
  const notes = ["one", "two", "three"].map((note) => ({ called: note, note }));
  await there.worker.run(
    Effect.gen(function* ended() {
      fiber = yield* Effect.forkChild(
        sendAsOne(onMr, notes).pipe(
          Effect.provideService(EvlogLogger, createLogger())
        )
      );
      yield* Fiber.await(fiber);
    })
  );
  assert.deepEqual(there.published, [5, 6, 7]);
  assert.deepEqual(there.drafts(), [THEIRS]);
});

test("an approval that fails after the comments says that they are out", async () => {
  const input = { ...review, approve: true, sha: HEAD };
  const there = keeping(NEW, { "POST /approve": refused(401) });
  const { code, reason } = endOf(await there.send(input));
  assert.equal(code, "half_done");
  assert.match(
    reason,
    /^the 3 comments are sent, so do not send them again; it is not approved: .*may not approve it/u
  );
  assert.deepEqual(there.published, [5, 6, 7]);
  const open = keeping(NEW, { "POST /approve": AWAY });
  assert.match(
    endOf(await open.send(input)).reason,
    /whether it is approved GitLab did not say/u
  );
});

test("somebody pushed since: with an approval nothing is sent, not even the comments", async () => {
  const there = keeping(NEW);
  const input = { ...review, approve: true, sha: headOf(1) };
  const { result, went } = await there.send(input);
  const { code, reason } = endOf({ result });
  assert.equal(code, "head_moved");
  assert.match(reason, /now 2{40}, not 1{40}, and nothing was sent/u);
  assert.ok(went.every((one) => one.startsWith("GET")));
});

test("a line of a diff GitLab no longer has stops the whole review before anything is sent", async () => {
  const there = keeping(NEW);
  const [first] = THREE;
  assert.ok(first);
  const gone = { ...first, on: { ...first.on, head_sha: headOf(9) } };
  const { result, went } = await there.send({
    ...onMr,
    comments: [first, gone],
  });
  assert.ok(failureOf({ result }) instanceof LineNotPlaced);
  assert.ok(went.every((one) => one.startsWith("GET")));
});

test("GitLab away before anything was sent is offline, never a review that may be out", async () => {
  const there = keeping(NEW, { "GET /versions": AWAY });
  const { code, reason } = endOf(await there.send());
  assert.equal(code, "offline");
  assert.match(reason, /^nothing was sent/u);
});

test("neither function takes a review that says nothing, or one that GitLab would read commands in", async () => {
  const wrong = [
    [onMr, /it says nothing/u],
    [{ ...onMr, approve: true }, /approve needs it/u],
    [{ ...onMr, body: "Fine", sha: HEAD }, /sha goes with approve/u],
    [{ ...onMr, body: "/merge" }, /begins with a slash/u],
    [
      {
        ...onMr,
        comments: [{ body: "x", on: { ...lineAt(3), outdated: true } }],
      },
      /belong to another diff/u,
    ],
    [
      {
        ...onMr,
        comments: [{ body: "x", on: { ...lineAt(3), start_new_line: 4 } }],
      },
      /starts after the line it ends on/u,
    ],
  ] as const;
  await Promise.all(
    wrong.flatMap(([input, why]) =>
      [reviewMr, reviewMrAny].map(async (contract) => {
        assert.match(await whyWrong(contract, input), why);
      })
    )
  );
});
