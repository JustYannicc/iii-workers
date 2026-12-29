// The account's own comments changed and deleted: never over what somebody wrote meanwhile, never somebody
// else's, and nothing twice.
import assert from "node:assert/strict";

import { ServiceUnavailable } from "connect/service";
import { test } from "vitest";

import { deleteComment, editCommentAny } from "../src/contracts.ts";
import { note, ok, user } from "./fixtures.ts";
import { asksInstead, editComment, somebody } from "./own-world.ts";
import type { Partly } from "./own-world.ts";
import {
  answerOf,
  approved,
  endOf,
  onMr,
  refusalOf,
  refused,
  world,
} from "./work-world.ts";
import type { Rule } from "./work-world.ts";

const which = {
  ...onMr,
  comment_id: 1127,
  kind: "merge_request",
  was: note.body,
} as const;
const NOTE = "/notes/1127";
/** GitLab with this comment, answering its change by `rule`. */
const having = (there: Partly = {}, rule: Rule = () => {}) =>
  world((at, sent) => {
    const said = rule(at, sent);
    if (said !== undefined) {
      return said;
    }
    return at.endsWith(NOTE)
      ? ok({ ...note, ...there, ...(at.startsWith("PUT") && { body: "New" }) })
      : undefined;
  });
const edit = async (
  worker: ReturnType<typeof world>,
  more: Partial<typeof editCommentAny.input.Type> = {}
) => await approved(worker, editCommentAny, { ...which, body: "New", ...more });
const remove = async (worker: ReturnType<typeof world>) =>
  await approved(worker, deleteComment, which);

const isRead = (one: string) => one.startsWith("GET");

test("a comment is changed, and answered as it is now", async () => {
  const { comment, unchanged } = answerOf(await edit(having()));
  assert.deepEqual([comment.body, unchanged], ["New", false]);
});

test("one that says something else by now is neither changed nor deleted", async () => {
  const other = { body: "Looks bad" };
  for (const act of [edit, remove]) {
    // oxlint-disable-next-line no-await-in-loop -- both spend an approval of the one gate.
    const { result, went } = await act(having(other));
    const { code, message } = endOf({ result });
    assert.equal(code, "changed");
    assert.match(message, /^changed: the comment says something else by now/u);
    assert.doesNotMatch(message, /Looks bad/u);
    assert.ok(went.every(isRead));
  }
});

test("line ends are not a change of a text", async () => {
  const there = { body: "Looks\r\ngood" };
  assert.equal(
    answerOf(await edit(having(there), { was: "Looks\ngood" })).unchanged,
    false
  );
});

test("one that says the new text already is left alone, whatever was read", async () => {
  const { result, went } = await edit(having({ body: "New" }));
  assert.equal(answerOf({ result }).unchanged, true);
  assert.ok(went.every(isRead));
});

test("somebody else's, or one GitLab wrote, is not the account's to change", async () => {
  const others = [{ author: { ...user, ...somebody } }, { system: true }];
  for (const there of others) {
    for (const act of [edit, remove]) {
      // oxlint-disable-next-line no-await-in-loop -- both spend an approval of the one gate.
      const { result, went } = await act(having(there));
      const failure = refusalOf({ result });
      assert.equal(failure.status, 403);
      assert.match(failure.reason, /nothing was changed/u);
      assert.ok(went.every(isRead));
    }
  }
});

test("one somebody deletes at the same moment is gone all the same", async () => {
  const worker = having({}, (at) =>
    at === `DELETE ${NOTE}` ? refused(404) : undefined
  );
  assert.equal(answerOf(await remove(worker)).unchanged, true);
  const { before, unchanged } = answerOf(await remove(having()));
  assert.deepEqual([before?.body, unchanged], [note.body, false]);
});

test("GitLab away before is offline, and after may have changed it", async () => {
  const away = new ServiceUnavailable({ reason: "away", service: "GitLab" });
  const before = having({}, (at) => (at === `GET ${NOTE}` ? away : undefined));
  assert.equal(endOf(await edit(before)).code, "offline");
  const after = having({}, (at) => (at === `PUT ${NOTE}` ? away : undefined));
  assert.equal(endOf(await edit(after)).code, "unavailable");
});

test("a change connect never took is offline, and nobody says that it may have happened", async () => {
  const untaken = new ServiceUnavailable({
    reason:
      "connect could not take the request, so nothing was sent; try again",
    said: { args: {}, id: "kit.connect-not-asked" },
    service: "gitlab",
  });
  for (const [act, method] of [
    [edit, "PUT"],
    [remove, "DELETE"],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- both spend an approval of the one gate.
    const { result, went } = await act(
      having({}, (at) => (at === `${method} ${NOTE}` ? untaken : undefined))
    );
    const { code, message } = endOf({ result });
    assert.equal(code, "offline");
    assert.match(message, /nothing was sent; try again\.$/u);
    assert.equal(went.filter((one) => !isRead(one)).length, 1);
  }
});

test("nor of one for which connect found nobody at GitLab", async () => {
  const nobody = new ServiceUnavailable({
    not_sent: true,
    reason: "GitLab did not answer: it could not be reached",
    service: "gitlab",
  });
  const { result, went } = await edit(
    having({}, (at) => (at === `PUT ${NOTE}` ? nobody : undefined))
  );
  const { code, message } = endOf({ result });
  assert.equal(code, "offline");
  assert.match(message, /it could not be reached\.$/u);
  assert.equal(went.filter((one) => !isRead(one)).length, 1);
});

const OPEN = [
  ["no answer", new ServiceUnavailable({ reason: "away", service: "GitLab" })],
  ["an error of its own", refused(500)],
  ["a redirect", refused(302)],
] as const;
/** GitLab that gives `answer` to the change, and `then` to the look after it. */
const leaving = (answer: ReturnType<Rule>, then: ReturnType<Rule>) => {
  let isAsked = false;
  return having({}, (at) => {
    if (!isRead(at)) {
      isAsked = true;
      return answer;
    }
    return isAsked && at.endsWith(NOTE) ? then : undefined;
  });
};
test.each(OPEN)(
  "after %s it looks once whether the comment is changed or gone, and sends nothing again",
  async (_, answer) => {
    const now = ok({ ...note, body: "New" });
    const { result, went } = await edit(leaving(answer, now));
    const { comment, unchanged } = answerOf({ result });
    assert.deepEqual([comment.body, unchanged], ["New", false]);
    assert.equal(went.filter((one) => !isRead(one)).length, 1);
    const gone = await remove(leaving(answer, refused(404)));
    assert.equal(answerOf(gone).unchanged, false);
    assert.equal(gone.went.filter((one) => !isRead(one)).length, 1);
  }
);

test.each(OPEN)(
  "after %s, what is not done by then is said, and not called refused",
  async (_, answer) => {
    const same = endOf(await edit(leaving(answer, ok(note))));
    assert.equal(same.code, "unavailable");
    assert.match(
      same.reason,
      /still said what it said before.*can still come/u
    );
    const third = ok({ ...note, body: "Of somebody's" });
    const other = endOf(await edit(leaving(answer, third)));
    assert.match(other.reason, /neither the old text nor the new one/u);
    const there = endOf(await remove(leaving(answer, ok(note))));
    assert.match(there.reason, /was still there, but it can still go/u);
    const unread = endOf(await remove(leaving(answer, refused(500))));
    assert.match(unread.reason, /look before sending it again\.$/u);
  }
);

test("what GitLab says is so already changed nothing, and nobody is told that it may have", async () => {
  const failure = refusalOf(await edit(leaving(refused(304), undefined)));
  assert.equal(failure.status, 304);
  assert.match(failure.reason, /so already, and changed nothing/u);
});

test("a look sent on to somewhere else is a refusal, not GitLab being away", async () => {
  const away = having({}, (at) =>
    at === `GET ${NOTE}` ? refused(302) : undefined
  );
  assert.equal(refusalOf(await edit(away)).status, 302);
});

test("a new text that names somebody asks", async () => {
  await asksInstead(editComment, {}, { body: "cc @grace" });
});
