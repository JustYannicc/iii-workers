// A project under a new address: what is in the way, what it ends, and what is said.
import assert from "node:assert/strict";

import { refusedWith, wentTo } from "connect/testing";
import type { Answer } from "connect/testing";
import { Predicate, Schema } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";

import {
  changeAddress,
  describeChangeAddress,
  NotWhatWasApproved,
} from "../src/contracts.ts";
import { fromSession, gate, gitlab, ok, project, SESSION } from "./fixtures.ts";

const OLD = "team/engine";
const NEW = "team/engine-2027";
const NOTHING: Answer = { body: {}, status: 404 };
const at = (path_with_namespace: string) =>
  ok({ ...project, path_with_namespace });

interface World {
  /** What GitLab says to the change. */
  readonly answer?: Answer;
  /** What is at the address it has now. */
  readonly here?: Answer;
  /** What is at the new one. */
  readonly there?: Answer;
  /** What GitLab says of a group at the new address. */
  readonly group?: Answer;
  /** What it says of the project by its number, once the change was sent. */
  readonly later?: Answer;
}
const move = async (
  {
    answer = at(NEW),
    group = NOTHING,
    here = at(OLD),
    later = NOTHING,
    there = NOTHING,
  }: World = {},
  more: { readonly leads_to_now?: string } = {}
) => {
  const input = { path: "engine-2027", project: OLD, ...more };
  gate.clear();
  gate.allow(changeAddress, input, SESSION);
  const { run, sent } = gitlab(({ method, path }) => {
    if (method !== "GET") {
      return answer;
    }
    if (path.includes("/namespaces/")) {
      return group;
    }
    if (path === "/api/v4/projects/42") {
      return later;
    }
    return path.endsWith("engine-2027") ? there : here;
  });
  const result = await run(call(changeAddress, input, fromSession));
  return {
    result,
    sent,
    writes: sent.filter(({ method }) => method !== "GET"),
  };
};

test("only the path changes, by the project's number, and the old address is handed back", async () => {
  const { result, sent, writes } = await move();
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success.path_with_namespace, NEW);
  assert.equal(result.success.address_before, OLD);
  assert.deepEqual(sent.map(wentTo), [
    "GET /api/v4/projects/team%2Fengine",
    "GET /api/v4/projects/team%2Fengine-2027",
    "GET /api/v4/namespaces/team%2Fengine-2027",
    "PUT /api/v4/projects/42",
  ]);
  assert.deepEqual(writes[0]?.body, { path: "engine-2027" });
  assert.equal(new Set(sent.map(({ account }) => account)).size, 1);
});

test("an address another project was moved from is taken only when the person read it", async () => {
  const moved = at("team/motor");
  const unread = await move({ there: moved });
  assert.ok(unread.result._tag === "Failure");
  assert.ok(unread.result.failure instanceof NotWhatWasApproved);
  assert.deepEqual(unread.writes, []);
  const read = await move({ there: moved }, { leads_to_now: "team/motor" });
  assert.ok(read.result._tag === "Success", JSON.stringify(read.result));
  const gone = await move({}, { leads_to_now: "team/motor" });
  assert.ok(gone.result._tag === "Failure");
  assert.deepEqual(gone.writes, []);
});
test("a project has an old address of its own back without a word on others", async () => {
  const { result } = await move({ there: at(OLD) });
  assert.ok(result._tag === "Success", JSON.stringify(result));
});
test.each(["team/engine-2027", "Team/Engine-2027"])(
  "the address of %s is not taken from it",
  async (address) => {
    const { result, writes } = await move(
      { there: at(address) },
      { leads_to_now: address }
    );
    assert.ok(result._tag === "Failure");
    assert.equal(refusedWith(result.failure)?.status, 409);
    assert.match(JSON.stringify(result.failure), /another project already/u);
    assert.deepEqual(writes, []);
  }
);
test("the address of a group is not taken", async () => {
  const { result, writes } = await move({
    group: ok({ full_path: "Team/Engine-2027", kind: "group" }),
  });
  assert.ok(result._tag === "Failure");
  assert.equal(refusedWith(result.failure)?.status, 409);
  assert.match(JSON.stringify(result.failure), /is a group/u);
  assert.deepEqual(writes, []);
});
test("asked for once more, a project that has the address already is said to", async () => {
  const { result, writes } = await move({ here: at(NEW) });
  assert.ok(result._tag === "Failure");
  assert.equal(refusedWith(result.failure)?.status, 409);
  assert.match(JSON.stringify(result.failure), /at team.engine-2027 already/u);
  assert.deepEqual(writes, []);
});
const NO_ANSWER: readonly (readonly [string, Answer])[] = [
  ["fails", { body: {}, status: 500 }],
  ["is away", { body: {}, status: 503 }],
  ["sends it elsewhere", { body: null, status: 302 }],
  ["answers something else", ok({ moved: true })],
];
test.each(NO_ANSWER)(
  "when GitLab %s after the change was sent, the project is looked at",
  async (_, answer) => {
    const made = await move({ answer, later: at(NEW) });
    assert.ok(made.result._tag === "Success", JSON.stringify(made.result));
    assert.equal(made.result.success.path_with_namespace, NEW);
    assert.match(made.result.success.look_at ?? "", /container images/u);
    assert.equal(made.writes.length, 1);
    const not = await move({ answer, later: at(OLD) });
    assert.ok(not.result._tag === "Failure");
    assert.match(
      JSON.stringify(not.result.failure),
      /shows the project at team.engine, .*may still be at it/u
    );
    const unknown = await move({ answer });
    assert.ok(unknown.result._tag === "Failure");
    assert.match(
      JSON.stringify(unknown.result.failure),
      /project 42 may have been changed/u
    );
  }
);
const IN_THE_WAY: readonly (readonly [string, World])[] = [
  ["the project moved away meanwhile", { here: at("team/motor") }],
  ["GitLab withholds the new address", { there: { body: {}, status: 403 } }],
  ["GitLab fails on a group there", { group: { body: {}, status: 500 } }],
  ["GitLab fails on the new address", { there: { body: {}, status: 500 } }],
];
test.each(IN_THE_WAY)("nothing changes when %s", async (_, world) => {
  const { result, writes } = await move(world);
  assert.ok(result._tag === "Failure");
  assert.deepEqual(writes, []);
});

test.each([400, 422])(
  "a change GitLab turns down with %i says what may be in the way",
  async (status) => {
    const { result } = await move({
      answer: { body: { message: "words of the service" }, status },
    });
    assert.ok(result._tag === "Failure");
    assert.equal(refusedWith(result.failure)?.status, status);
    const said = JSON.stringify(result.failure);
    assert.match(said, /Most likely something this account cannot see has it/u);
    assert.doesNotMatch(said, /delete/u);
    assert.doesNotMatch(said, /words of the service/u);
  }
);
test("a project GitLab then shows elsewhere is not said to be moved", async () => {
  const { result } = await move({ answer: at(OLD) });
  assert.ok(result._tag === "Failure");
  assert.ok(Predicate.isTagged(result.failure, "UnexpectedAnswer"));
});

test.each(["a/b", "x.git", "-x", ""])("%j is no path for a project", (path) => {
  assert.ok(!Schema.is(changeAddress.input)({ path, project: OLD }));
});
test("the address it has already is no change", () => {
  assert.match(
    describeChangeAddress.line({ path: "engine", project: OLD }),
    /^This will be refused: it changes nothing/u
  );
});
test("the line says both addresses, what breaks, and what a new one ends", () => {
  const line = describeChangeAddress.line({
    leads_to_now: "team/motor",
    path: "engine-2027",
    project: OLD,
  });
  assert.match(line, /team\/engine to (?:team|…)\/engine-2027/u);
  assert.match(line, /others' CI/iu);
  assert.match(line, /old links to team\/motor.*for good/iu);
  assert.match(line, /cloud logins .*here stop,? or count as/iu);
  assert.match(line, /owners.*maintainers/iu);
});
const LONG = "company-platform/infrastructure/engine-large";
test("a long path has room, but not beside the old address of another", () => {
  for (const as of [{}, { account: "work" }, { account: "work-gitlab-main" }]) {
    const line = describeChangeAddress.line({
      ...as,
      path: "engine-huge",
      project: LONG,
    });
    assert.doesNotMatch(line, /^This will be refused/u);
  }
  for (const more of [
    { path: "e".repeat(200) },
    { leads_to_now: "company-platform/motor", path: "engine-huge" },
  ]) {
    assert.match(
      describeChangeAddress.line({ ...more, project: LONG }),
      /^This will be refused: .*a person does it in GitLab/u
    );
  }
});
