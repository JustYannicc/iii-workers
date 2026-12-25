// Whether commits are squashed is what the person read, or nothing is merged or opened: GitLab passes
// over what a call says where the merge request, its target branch or the project decides.
import assert from "node:assert/strict";

import { wentTo } from "connect/testing";
import { call } from "iii-effect";
import { test } from "vitest";

import {
  createMrAny,
  describeMergeMrAny,
  mergeMrAny,
  NotWhatWasApproved,
} from "../src/contracts.ts";
import { lineOf } from "./change.ts";
import {
  fromSession,
  gate,
  gitlab,
  mergeRequest,
  ok,
  project,
  SESSION,
} from "./fixtures.ts";

const MERGES = {
  checks: "none",
  iid: 12,
  into: "main",
  project: "team/engine",
  remove_source_branch: true,
  title_now: "Fix",
};
const SQUASHES: readonly {
  readonly asked: boolean;
  readonly mr: { readonly squash_on_merge?: boolean };
  readonly option?: string;
  readonly reads: number;
  readonly runs: boolean;
  readonly when: string;
}[] = [
  {
    asked: false,
    mr: { squash_on_merge: true },
    reads: 1,
    runs: false,
    when: "it is squashed anyway",
  },
  {
    asked: false,
    mr: {},
    reads: 1,
    runs: false,
    when: "it does not say whether it is squashed",
  },
  {
    asked: false,
    mr: { squash_on_merge: false },
    reads: 5,
    runs: true,
    when: "it is not squashed",
  },
  {
    asked: true,
    mr: { squash_on_merge: false },
    option: "never",
    reads: 3,
    runs: false,
    when: "the project never squashes",
  },
  {
    asked: true,
    mr: { squash_on_merge: false },
    option: "default_off",
    reads: 5,
    runs: true,
    when: "the project leaves it open",
  },
  {
    asked: true,
    mr: { squash_on_merge: true },
    option: "always",
    reads: 5,
    runs: true,
    when: "it is squashed as it is",
  },
];
for (const { asked, mr, option, reads, runs, when } of SQUASHES) {
  test(`a merge approved ${asked ? "" : "not "}squashed ${runs ? "goes" : "is refused"} when ${when}`, async () => {
    const input = { ...MERGES, squash: asked };
    assert.match(
      await lineOf(describeMergeMrAny, input),
      asked ? /, squash on\?\. /u : /, no squash\. /u
    );
    gate.allow(mergeMrAny, input, SESSION);
    const { run, sent } = gitlab((one) => {
      if (one.path.endsWith("/pipelines")) {
        return ok([]);
      }
      return ok(
        wentTo(one).endsWith("/merge_requests/12") || one.method !== "GET"
          ? { ...mergeRequest, title: "Fix", ...mr }
          : { ...project, squash_option: option ?? "default_off" }
      );
    });
    const result = await run(call(mergeMrAny, input, fromSession));
    assert.equal(sent.filter(({ method }) => method === "GET").length, reads);
    assert.equal(sent.length, runs ? reads + 1 : reads);
    if (!runs) {
      assert.ok(
        result._tag === "Failure" &&
          result.failure instanceof NotWhatWasApproved
      );
      assert.equal(result.failure.reason, "squashes_otherwise");
    }
  });
}

for (const [squash, squash_option, runs] of [
  [false, "always", false],
  [false, "default_on", true],
  [true, "never", true],
  [true, "default_off", true],
] as const) {
  test(`opening one ${squash ? "" : "not "}squashed ${runs ? "goes" : "is refused"} where the project says ${squash_option}`, async () => {
    const input = {
      project: "team/engine",
      source_branch: "fix",
      squash,
      target_branch: "main",
      title: "Fix",
    };
    gate.allow(createMrAny, input, SESSION);
    const { run, sent } = gitlab((one) =>
      ok(one.method === "GET" ? { ...project, squash_option } : mergeRequest)
    );
    const result = await run(call(createMrAny, input, fromSession));
    assert.equal(result._tag, runs ? "Success" : "Failure");
    // Only false can be known to be passed over: the target branch may allow what the project does not.
    assert.deepEqual(
      sent.map(({ method }) => method),
      ["GET", ...(runs ? ["POST"] : [])]
    );
  });
}
