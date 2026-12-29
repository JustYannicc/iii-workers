// A read's answer comes from the GitLab that was asked: no function takes one from another address, but for
// the same thing of a project that was renamed, by its number. Only a file is fetched where GitLab keeps it.
import assert from "node:assert/strict";

import { withConnect } from "connect/testing";
import type { Sent } from "connect/testing";
import { Effect, Schema } from "effect";
import { call, defineFunction, implement, serve } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";
import { describe, test } from "vitest";

import * as contracts from "../src/contracts.ts";
import { WithId } from "../src/own.ts";
import { byNumber } from "../src/redirects.ts";
import { get, projectAt } from "../src/requests.ts";
import { service } from "../src/service.ts";
import { changes } from "./changes.ts";
import { gitlab, job, mergeRequest, ok, project } from "./fixtures.ts";
import { all, commitFiles, isLook, isRefused, sentOn } from "./own-world.ts";

const OTHER = "https://other.example.com/api/v4/user";
/** Another project's list here: what GitLab never makes of a look by number. */
const ANOTHER = "/api/v4/projects/43/hooks";

/** What tells one look of a call from the others: a branch, a folder or a page has the same path. */
const lookOf = ({ body, path, query }: Sent) =>
  JSON.stringify([path, query, body]);

/** Lists of the project's only an unasked function looks at, so each says that nothing was done. */
const UNASKED =
  /\/(?:members\/all|invitations|integrations|hooks|remote_mirrors|deploy_keys|deploy_tokens|cluster_agents|tree|graphql)$/u;
/** Which version was approved is only said beside: the approval does not wait for it. */
const isBeside = ({ path }: Sent) => path.endsWith("/12/versions");

describe.each(all)("$id", (one) => {
  test("follows none of its looks, and names the one that asks", async () => {
    const looks: Sent[] = [];
    const { refused } = await one.run({}, {}, "none", (sent): undefined => {
      if (isLook(sent)) {
        assert.equal(sent.redirects, "none", sent.path);
        looks.push(sent);
      }
    });
    assert.equal(refused, null);
    assert.ok(looks.length > 7);
    await Promise.all(
      [OTHER, ANOTHER].flatMap((to) =>
        looks.map(async (look) => {
          const at = lookOf(look);
          const {
            failed,
            refused: why,
            writes,
          } = await one.run({}, {}, "none", (sent) =>
            isLook(sent) && lookOf(sent) === at ? sentOn(to) : undefined
          );
          assert.deepEqual(
            [failed, writes.length > 0],
            [!isBeside(look), isBeside(look)],
            at
          );
          if (UNASKED.test(look.path)) {
            assert.equal(why?.status, 403, at);
            assert.ok(why.reason.includes(`use ${one.id}-any with the same`));
          }
        })
      )
    );
  });

  test("runs in a project of the person's own that was renamed, by its number", async () => {
    const { refused, writes } = await one.run({}, {}, "none", (sent) =>
      sent.path === "/api/v4/projects/ada%2Fengine"
        ? sentOn("https://gitlab.example.com/api/v4/projects/42", 301)
        : undefined
    );
    assert.deepEqual([refused, writes], [null, [one.write]]);
  });

  test("says so of the first ones, with the other host", async () => {
    for (const path of ["/api/v4/projects/ada%2Fengine", "/api/v4/user"]) {
      // oxlint-disable-next-line no-await-in-loop -- one after the other says which one it was.
      const { refused } = await one.run({}, {}, "none", (sent) =>
        sent.path === path ? sentOn(OTHER) : undefined
      );
      assert.equal(refused?.status, 403);
      assert.equal(refused.redirected_to, "other.example.com");
      assert.match(refused.reason, /sent a look at this on.*nothing was done/u);
      assert.ok(refused.reason.includes(`use ${one.id}-any with the same`));
    }
  });
});

test("nor does a commit that makes a file follow its look for folders", async () => {
  const actions = [{ action: "create", content: "x", file_path: "src/new.ts" }];
  const ran = await commitFiles.run({}, { actions });
  assert.equal(ran.refused, null);
  for (const to of [OTHER, ANOTHER]) {
    const looks: Sent[] = [];
    // oxlint-disable-next-line no-await-in-loop -- one after the other says which one it was.
    const { refused, writes } = await commitFiles.run(
      {},
      { actions },
      "none",
      (sent) => {
        const isIts = sent.path === "/api/graphql";
        looks.push(...(isIts ? [sent] : []));
        return isIts ? sentOn(to) : undefined;
      }
    );
    assert.deepEqual(
      looks.map(({ redirects }) => redirects),
      ["none"]
    );
    assert.deepEqual([refused?.status, writes], [403, []]);
  }
});

/**
 * Reads the person's yes does not wait for: which project the look for folders is in, which environments
 * are up, where the call says that nobody knows, whether somebody who was removed is still let in,
 * whether somebody who asked is, whether a deleted project is marked, whether GitLab can publish some
 * drafts as one, without which each goes out alone, and which topics GitLab has, since one it says nothing
 * of is approved as new.
 */
const BESIDE = new Map([
  [
    "gitlab::access-request::approve",
    "GET /api/v4/projects/team%2Fengine/members/8",
  ],
  ["gitlab::project::delete", "GET /api/v4/projects/42"],
  ["gitlab::project::edit-any", "GET /api/v4/topics?"],
  [
    "gitlab::member::remove",
    "GET /api/v4/projects/team%2Fengine/members/all/8",
  ],
  ["gitlab::mr::merge-any", "GET /api/v4/projects/team%2Fengine/environments?"],
  ["gitlab::mr::review-any", "GET /api/v4/version"],
  ["gitlab::repo::commit-any", "GET /api/v4/projects/team%2Fengine"],
]);
/**
 * The changes that look at the project themselves once GitLab sent them on, which has nothing changed
 * here: two answer what it has, and that GitLab did not say it finished, never that it took the call.
 */
const LOOKS_ITSELF = new Map([
  [
    "gitlab::project::change-address",
    /may have been changed, and GitLab could not be asked: look before/u,
  ],
  [
    "gitlab::project::change-features",
    /^(?!.*took the call).*"changed":false.*did not say that it finished/u,
  ],
  [
    "gitlab::project::change-merging",
    /^(?!.*took the call).*"changed":false.*did not say that it finished/u,
  ],
]);
for (const [index, one] of changes.entries()) {
  // It reads and writes by a way of its own: redirects.test.ts.
  if (one.id !== contracts.api.id) {
    test(`${index + 1}. ${one.id} changes nothing when what it reads first is sent on`, async () => {
      const went = await one.sentOn(OTHER);
      const beside = BESIDE.get(one.id) ?? "none";
      assert.deepEqual(
        went.filter((look) => !look.startsWith(beside)),
        []
      );
    });

    test(`${index + 1}. ${one.id} is answered where it was sent, and says so when it was not`, async () => {
      for (const to of ["/api/v4/user", OTHER]) {
        // oxlint-disable-next-line no-await-in-loop -- one gate, one call at a time.
        const { hasFailed, message, writes } = await one.writtenOn(to);
        // It may be made or not; a comment's failure says where to look (posted.ts).
        const itself = LOOKS_ITSELF.get(one.id);
        assert.match(message, itself ?? /\blook\b.*before sending it again/iu);
        assert.ok(hasFailed || itself !== undefined, one.id);
        assert.ok(writes.length > 0);
        assert.ok(writes.every(({ redirects }) => redirects === "none"));
      }
    });
  }
}

test("nor does marking a to-do done", async () => {
  const { run, sent } = gitlab(sentOn("/api/v4/user", 303));
  const result = await run(call(contracts.doneTodo, { id: 7 }));
  assert.ok(result._tag === "Failure");
  assert.match(String(result.failure), /Nobody can tell whether the change/u);
  assert.deepEqual(
    sent.map(({ redirects }) => redirects),
    ["none"]
  );
});

const OLD = "/api/v4/projects/old%2Fname";
/** GitLab after `old/name` was renamed: what is asked of it goes on to its number, as it was asked. */
const renamed = (body: Schema.Json) =>
  gitlab(({ path, query }) =>
    path.startsWith(OLD)
      ? sentOn(
          `${path.replace(OLD, "/api/v4/projects/42")}?${new URLSearchParams(query).toString()}`,
          301
        )
      : ok(body)
  );
const reading = <I, O, E>(
  contract: FunctionSpec<I, O, E>,
  input: I,
  body: Schema.Json
) => ({
  body,
  id: contract.id,
  readFrom: async ({ run }: ReturnType<typeof gitlab>) => {
    const result = await run(call(contract, input));
    return result._tag === "Success" ? undefined : result.failure;
  },
});
const old = { project: "old/name" };

describe.each([
  reading(contracts.viewRepo, old, project),
  reading(contracts.listMrs, { ...old, search: "a b", state: "opened" }, [
    mergeRequest,
  ]),
  reading(contracts.viewJob, { ...old, job_id: 5001 }, job),
  reading(contracts.jobLog, { ...old, job_id: 5001 }, "one\ntwo"),
  reading(contracts.listBranches, { ...old, search: "x" }, []),
])("$id", ({ body, readFrom }) => {
  test("goes on to where a renamed project is, as it was asked", async () => {
    const worker = renamed(body);
    assert.equal(await readFrom(worker), undefined);
    const [first, second] = worker.sent;
    assert.ok(first !== undefined && second !== undefined);
    assert.equal(second.path, first.path.replace(OLD, "/api/v4/projects/42"));
    assert.deepEqual(
      [second.query ?? {}, second.accept, second.account],
      [first.query ?? {}, first.accept, "work"]
    );
  });

  test("fails when it leads elsewhere, and names the other host", async () => {
    for (const to of [OTHER, ANOTHER]) {
      const worker = gitlab(sentOn(to));
      // oxlint-disable-next-line no-await-in-loop -- one after the other says which one it was.
      const refused = await readFrom(worker);
      assert.ok(isRefused(refused));
      assert.equal(refused.status, 302);
      assert.equal(
        refused.redirected_to,
        to === OTHER ? "other.example.com" : undefined
      );
      assert.equal(worker.sent.length, 1);
    }
  });
});

test("only the same address by a number is where a project has gone", () => {
  const asked = {
    params: { iid: 12, project: "old/name" },
    path: "/api/v4/projects/{project}/merge_requests/{iid}",
    query: { page: 2, state: "opened", without: undefined },
  };
  const there = "/api/v4/projects/42/merge_requests/12";
  const query = { page: "2", state: "opened" };
  assert.deepEqual(byNumber(asked)({ path: there, query }), {
    params: { iid: "12", project: "42" },
    path: asked.path,
  });
  for (const path of [
    "/api/v4/projects/42/merge_requests/13",
    "/api/v4/projects/42/merge_requests",
    "/api/v4/projects/42x/merge_requests/12",
    "/api/v4/projects/new%2Fname/merge_requests/12",
    "/api/v4/groups/42/merge_requests/12",
    "/api/v4/user",
  ]) {
    assert.equal(byNumber(asked)({ path, query }), undefined, path);
  }
  // Without `state` it would be another list.
  for (const other of [
    { page: "2" },
    { ...query, more: "x" },
    { page: "2", state: "closed" },
  ]) {
    assert.equal(byNumber(asked)({ path: there, query: other }), undefined);
  }
  // What went by its number, or is of a group, leads nowhere else.
  const byIts = { ...asked, params: { iid: 12, project: "42" } };
  assert.equal(byNumber(byIts)({ path: there, query }), undefined);
  const ofGroup = {
    params: { group: "a/b" },
    path: "/api/v4/groups/{group}/projects",
  };
  assert.equal(
    byNumber(ofGroup)({ path: "/api/v4/projects/42/projects", query: {} }),
    undefined
  );
});

test("a name GitLab writes with percent signs is the same name", () => {
  const asked = {
    params: { path: "docs/plan(final)!'*.md", project: "old/name" },
    path: "/api/v4/projects/{project}/repository/files/{path}",
  };
  for (const path of [
    "docs%2Fplan(final)!'*.md",
    "docs%2Fplan%28final%29%21%27%2A.md",
    "docs%2Fplan%28final%29%21%27%2a.md",
  ]) {
    assert.deepEqual(
      byNumber(asked)({
        path: `/api/v4/projects/42/repository/files/${path}`,
        query: {},
      }),
      { params: { ...asked.params, project: "42" }, path: asked.path }
    );
  }
});

test("a read goes on once: where the number leads to another one, it stops", async () => {
  const { run, sent } = gitlab(({ path }) => {
    const [, number] = /projects\/(?<number>\d+)$/u.exec(path) ?? [];
    return sentOn(
      `/api/v4/projects/${number === undefined ? 42 : Number(number) + 1}`,
      301
    );
  });
  const result = await run(call(contracts.viewRepo, old));
  assert.ok(result._tag === "Failure" && isRefused(result.failure));
  assert.equal(result.failure.status, 301);
  assert.equal(sent.length, 2);
  assert.equal(sent.at(-1)?.path, "/api/v4/projects/42");
});

const readTwice = defineFunction({
  description: "Runs one read twice, for the test.",
  error: contracts.Failure,
  id: "test-worker::read-twice",
  input: Schema.Struct({}),
  output: Schema.Array(Schema.Int),
});
test("one read that runs again goes on to the number again", async () => {
  const once = get(undefined, projectAt(old.project), WithId);
  const { run, sent } = withConnect(
    serve(
      implement(readTwice, () =>
        Effect.all([once, once]).pipe(
          Effect.map((both) => both.map(({ id }) => id))
        )
      )
    ),
    ({ path }) =>
      path === OLD ? sentOn("/api/v4/projects/42", 301) : ok(project),
    { service: service.service }
  );
  const result = await run(call(readTwice, {}));
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success, [42, 42]);
  assert.equal(sent.length, 4);
});

test("a file is fetched from where GitLab keeps it", async () => {
  const { run, sent } = gitlab({
    body: Buffer.from("x").toString("base64"),
    status: 200,
  });
  await run(
    call(contracts.jobArtifact, { job_id: 5001, path: "a", project: "a/b" })
  );
  await run(call(contracts.downloadRepo, { project: "a/b" }));
  assert.deepEqual(
    sent.map(({ redirects }) => redirects),
    [undefined, undefined]
  );
});
