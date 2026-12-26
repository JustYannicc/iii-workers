// A merge request on a GitLab that changes with each write, for the tests of what a page works on one
// with. Every call is approved here; asking and refusing is in asks.test.ts and own.test.ts.
import assert from "node:assert/strict";

import type { Answer, ConnectFailure, Sent } from "connect/testing";
import { wentTo } from "connect/testing";
import type { Result } from "effect";
import { call } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";

import { NotDone, ServiceRefused } from "../src/contracts.ts";
import {
  allowShownWhole,
  fromSession,
  gate,
  gitlab,
  headOf,
  mergeRequest,
  ok,
  SESSION,
  user,
  versionOf,
} from "./fixtures.ts";
import type { Partly } from "./own-world.ts";

export const AT = "/api/v4/projects/team%2Fengine/merge_requests/12";
export const HEAD = headOf(2);
export const onMr = {
  iid: 12,
  project: "team/engine",
  title_now: "Fix the thing",
};
export const NOT_FOUND: Answer = { body: {}, status: 404 };
export const refused = (status: number): Answer => ({ body: {}, status });

/** A file of a diff as GitLab gives it. */
export const fileOf = (diff: string, more: Partly = {}) => ({
  deleted_file: false,
  diff,
  new_file: false,
  new_path: "src/a.ts",
  old_path: "src/a.ts",
  renamed_file: false,
  ...more,
});
/** A diff that adds the lines 1 to 20 of a file and takes the old line 5 out. */
export const TWENTY = `@@ -5,1 +1,20 @@\n-old\n${"+new\n".repeat(20)}`;

type Says = Answer | ConnectFailure;
/** What GitLab answers, by method and path under the merge request or whole; undefined for its own. */
export type Rule = (asked: string, sent: Sent) => Says | undefined;

/** GitLab with this merge request, and `rule` before what it says of itself. */
export const world = (rule: Rule, mr: Partly = {}, owner?: string) => {
  const answer = (sent: Sent): Says => {
    const at = `${sent.method} ${sent.path.replace(AT, "")}`;
    const own = new Map<string, unknown>([
      ["GET ", { ...mergeRequest, sha: HEAD, ...mr }],
      ["GET /versions", [versionOf(3), versionOf(2)]],
      ["GET /versions/2", { diffs: [fileOf(TWENTY)] }],
      ["GET /versions/3", { diffs: [fileOf(TWENTY)] }],
      ["GET /api/v4/user", user],
    ]);
    return rule(at, sent) ?? (own.has(at) ? ok(own.get(at)) : NOT_FOUND);
  };
  return gitlab(answer, { owner });
};
type World = ReturnType<typeof world>;

/** The call once the person approved it, with where its requests went. */
export const approved = async <I, O, E>(
  worker: World,
  contract: FunctionSpec<I, O, E>,
  input: I,
  isWhole = false
) => {
  if (isWhole) {
    allowShownWhole(contract, input);
  } else {
    gate.allow(contract, input, SESSION);
  }
  const result = await worker.run(call(contract, input, fromSession));
  return {
    result,
    went: worker.sent.map((sent) => wentTo(sent).replace(AT, "")),
  };
};

/** Why a call is refused before anything is read, whatever the person says. */
export const whyWrong = async <I, O, E>(
  contract: FunctionSpec<I, O, E>,
  input: I
) => {
  const worker = gitlab(ok({}));
  const result = await worker.run(call(contract, input, fromSession));
  assert.ok(result._tag === "Failure", JSON.stringify(result));
  assert.equal(worker.sent.length, 0);
  return String(result.failure);
};

/** How a call ended, as `approved` hands it on. */
interface Ended<A, E> {
  readonly result: Result.Result<A, E>;
}
/** What it answered. */
export const answerOf = <A, E>({ result }: Ended<A, E>): A => {
  assert.ok(result._tag === "Success", JSON.stringify(result));
  return result.success;
};
/** What it failed with, whatever that is. */
export const failureOf = <A, E>({ result }: Ended<A, E>): E => {
  assert.ok(result._tag === "Failure", JSON.stringify(result));
  return result.failure;
};
/** The code and the words it failed with. */
export const endOf = (ended: Ended<unknown, unknown>) => {
  const failure = failureOf(ended);
  assert.ok(failure instanceof NotDone, String(failure));
  assert.ok(failure.message.startsWith(`${failure.code}: `));
  return failure;
};
/** GitLab's refusal, or this worker's own in its place. */
export const refusalOf = (ended: Ended<unknown, unknown>) => {
  const failure = failureOf(ended);
  assert.ok(failure instanceof ServiceRefused, String(failure));
  return failure;
};
