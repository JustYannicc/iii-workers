// The changes of a merge request for a page, one whole file, and the names to choose from.
import assert from "node:assert/strict";

import { AnswerTooLarge } from "connect/service";
import type { Answer, Sent } from "connect/testing";
import { call } from "iii-effect";
import { test } from "vitest";

import {
  itemChoices,
  itemFile,
  itemFiles,
  listItems,
} from "../src/contracts.ts";
import { mergeRequest, ok, project } from "./fixtures.ts";
import {
  data,
  list,
  mrNode,
  person,
  questionOf,
  world,
} from "./items-world.ts";
import type { Fields } from "./items-world.ts";

const HEAD = "c".repeat(40);
const OLD = "b".repeat(40);
const ID = "pull_request:gitlab.com/acme/shop#12";

const diff = (path: string, over: Fields = {}) => ({
  a_mode: "100644",
  b_mode: "100644",
  deleted_file: false,
  diff: "@@ -1,2 +1,2 @@\n one\n-two\n+2\n+3\n",
  new_file: false,
  new_path: path,
  old_path: path,
  renamed_file: false,
  ...over,
});

const threadOn = (id: string, line: number, headSha: string) => ({
  id: `gid://gitlab/Discussion/${id}`,
  notes: {
    nodes: [
      {
        author: person("bob"),
        body: "Why?",
        createdAt: "2026-12-02T10:00:00Z",
        id: `gid://gitlab/DiffNote/${line}`,
        position: {
          diffRefs: { headSha },
          filePath: "a b.ts",
          newLine: line,
          newPath: "a b.ts",
          oldLine: null,
          oldPath: "a b.ts",
        },
        system: false,
      },
    ],
  },
  resolvable: true,
  resolved: false,
});

const answers =
  ({
    diffs,
    head = () => ({ id: 5, sha: HEAD }),
    rest,
    talk = [],
  }: {
    readonly diffs: readonly Fields[];
    readonly head?: () => { readonly id: number; readonly sha: string };
    /** Answers in place of the usual ones. */
    readonly rest?: (sent: Sent) => Answer | undefined;
    readonly talk?: readonly Fields[];
  }) =>
  (sent: Sent): Answer => {
    const own = rest?.(sent);
    if (own !== undefined) {
      return own;
    }
    const { path } = sent;
    if (path === "/api/graphql") {
      const { query } = questionOf(sent);
      if (query.includes("diffStats {")) {
        return data({
          project: {
            mergeRequest: {
              diffStats: [{ additions: 900, deletions: 1, path: "big.ts" }],
            },
          },
        });
      }
      return query.includes("discussions(")
        ? data({
            project: {
              item: {
                discussions: { nodes: talk, pageInfo: { hasNextPage: false } },
              },
            },
          })
        : data({
            project: { mergeRequest: mrNode(12, { diffHeadSha: HEAD }) },
          });
    }
    if (path.endsWith("/versions")) {
      const { id, sha } = head();
      return ok([{ base_commit_sha: "ba5e", head_commit_sha: sha, id }]);
    }
    if (/\/versions\/\d+$/u.test(path)) {
      return ok({ diffs, state: "collected" });
    }
    if (path.endsWith("/approvals")) {
      return ok({ approved_by: [] });
    }
    if (path.endsWith("/merge_requests/12")) {
      return ok({ ...mergeRequest, sha: HEAD });
    }
    return path.endsWith("/projects/acme%2Fshop") ? ok(project) : ok([]);
  };

test("files say what became of them, and why there is no patch", async () => {
  const { run } = world(
    answers({
      diffs: [
        diff("a b.ts"),
        diff("new.ts", { old_path: "old.ts", renamed_file: true, diff: "" }),
        diff("run.sh", { b_mode: "100755", diff: "" }),
        diff("gone.ts", { deleted_file: true }),
        diff("big.ts", { diff: "", too_large: true }),
      ],
      talk: [threadOn("a1", 2, HEAD), threadOn("a2", 9, OLD)],
    })
  );
  const result = await run(
    call(itemFiles, { head_sha: HEAD, id: ID, patches: true })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  const { files, threads, total, version } = result.success;
  assert.deepEqual(
    files.map((file) => [
      file.path,
      file.status,
      file.additions,
      file.deletions,
      file.no_patch,
    ]),
    [
      ["a b.ts", "modified", 2, 1, undefined],
      ["new.ts", "renamed", 0, 0, "none"],
      ["run.sh", "changed", 0, 0, "none"],
      ["gone.ts", "removed", 2, 1, undefined],
      ["big.ts", "modified", 900, 1, "none"],
    ]
  );
  assert.equal(
    files[0]?.url,
    `https://gitlab.com/acme/shop/-/blob/${HEAD}/a%20b.ts`
  );
  assert.equal(
    files[3]?.url,
    "https://gitlab.com/acme/shop/-/blob/ba5e/gone.ts"
  );
  assert.equal(files[1]?.was, "old.ts");
  assert.equal(files[0]?.open_threads, 1);
  assert.equal(total, 5);
  assert.equal(version, "5");
  assert.deepEqual(
    threads.map(({ on }) => [on?.new_line, on?.version, on?.outdated]),
    [
      [2, "5", undefined],
      [9, undefined, true],
    ]
  );
});

test("a conversation that can't be read takes only the threads with it, and that is said", async () => {
  const { run } = world(
    answers({
      diffs: [diff("a b.ts")],
      rest: (sent) =>
        sent.path === "/api/graphql" &&
        questionOf(sent).query.includes("discussions(")
          ? { body: {}, status: 500 }
          : undefined,
    })
  );
  const result = await run(call(itemFiles, { id: ID }));
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success.files.length, 1);
  assert.deepEqual(result.success.threads, []);
  assert.match(result.success.problems[0]?.message ?? "", /the conversation/u);
});

test("a thread on the newest diff is none left behind, also when the item was read before the push", async () => {
  const { run } = world(
    answers({
      diffs: [diff("a b.ts")],
      rest: (sent) => {
        const isItem =
          sent.path === "/api/graphql" &&
          questionOf(sent).query.includes("detailedMergeStatus");
        return isItem
          ? data({
              project: { mergeRequest: mrNode(12, { diffHeadSha: OLD }) },
            })
          : undefined;
      },
      talk: [threadOn("a1", 2, HEAD)],
    })
  );
  const result = await run(call(itemFiles, { id: ID }));
  assert.ok(result._tag === "Success", JSON.stringify(result));
  const { files, threads } = result.success;
  assert.equal(files[0]?.open_threads, 1);
  assert.deepEqual(
    threads.map(({ on }) => [on?.outdated, on?.version]),
    [[undefined, "5"]]
  );
});

test("a thread with answers left out, whose number GitLab does not say, is named", async () => {
  const { notes, ...rest } = threadOn("a1", 2, HEAD);
  const long = { ...notes, pageInfo: { hasNextPage: true } };
  const { run } = world(
    answers({ diffs: [diff("a b.ts")], talk: [{ ...rest, notes: long }] })
  );
  const result = await run(call(itemFiles, { id: ID }));
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(
    result.success.problems.map(({ message }) => message),
    [
      "Not all of the longest threads of acme/shop!12 is here: look at them on GitLab.",
    ]
  );
});

test("a patch that does not fit says so, and comes when it is asked for alone", async () => {
  const long = `@@ -1 +1,400000 @@\n${"+x\n".repeat(150_000)}`;
  const { run } = world(
    answers({
      diffs: [diff("one.ts", { diff: long }), diff("two.ts", { diff: long })],
    })
  );
  const all = await run(call(itemFiles, { id: ID, patches: true }));
  assert.ok(all._tag === "Success");
  assert.deepEqual(
    all.success.files.map(({ no_patch, patch }) => [
      no_patch,
      patch === undefined,
    ]),
    [
      [undefined, false],
      ["too_big", true],
    ]
  );
  const one = await run(call(itemFiles, { id: ID, path: "two.ts" }));
  assert.ok(one._tag === "Success");
  assert.equal(one.success.files[0]?.patch, long);
});

test("a page of a diff that moved is refused by what moved", async () => {
  let head = { id: 5, sha: HEAD };
  const there = world(
    answers({
      diffs: Array.from({ length: 150 }, (_, index) => diff(`f${index}.ts`)),
      head: () => head,
    })
  );
  const first = await there.run(call(itemFiles, { id: ID }));
  assert.ok(first._tag === "Success");
  assert.equal(first.success.files.length, 100);
  const after = first.success.next ?? "";
  const second = await there.run(call(itemFiles, { after, id: ID }));
  assert.ok(second._tag === "Success");
  assert.equal(second.success.files.length, 50);
  assert.equal(second.success.next, undefined);
  assert.deepEqual(second.success.threads, []);
  const failure = async (input: typeof itemFiles.input.Type) => {
    const result = await there.run(call(itemFiles, { fresh: true, ...input }));
    assert.ok(result._tag === "Failure");
    return String(result.failure);
  };
  head = { id: 6, sha: HEAD };
  assert.match(await failure({ after, id: ID }), /base_moved: /u);
  head = { id: 7, sha: OLD };
  assert.match(await failure({ after, id: ID }), /head_moved: /u);
  assert.match(await failure({ head_sha: HEAD, id: ID }), /head_moved: /u);
});

test("a commit that has just come is no old one: the kept answer is asked for again first", async () => {
  let head = { id: 5, sha: OLD };
  const there = world(
    answers({
      diffs: [diff("a.ts")],
      head: () => head,
      rest: ({ path }) =>
        path.includes("/repository/files/") ? file("before") : undefined,
    })
  );
  await there.run(call(itemFiles, { head_sha: OLD, id: ID }));
  head = { id: 6, sha: HEAD };
  const files = await there.run(call(itemFiles, { head_sha: HEAD, id: ID }));
  assert.ok(files._tag === "Success", JSON.stringify(files));
  assert.equal(files.success.head_sha, HEAD);
  head = { id: 7, sha: OLD };
  const side = await there.run(
    call(itemFile, { head_sha: OLD, id: ID, path: "a.ts", side: "old" })
  );
  assert.ok(side._tag === "Success", JSON.stringify(side));
});

test("what Git says of a file that is no text is no patch of it", async () => {
  const { run } = world(
    answers({
      diffs: [
        diff("a.png", { diff: "Binary files a/a.png and b/a.png differ\n" }),
      ],
    })
  );
  const result = await run(call(itemFiles, { id: ID, patches: true }));
  assert.ok(result._tag === "Success");
  const [picture] = result.success.files;
  assert.equal(picture?.no_patch, "none");
  assert.equal(picture.patch, undefined);
  assert.equal(picture.additions, undefined);
});

test("of a very long conversation the first five hundred are looked through, and that is said", async () => {
  let asked = 0;
  const { run } = world(
    answers({
      diffs: [diff("a b.ts")],
      rest: (sent) => {
        const isTalk =
          sent.path === "/api/graphql" &&
          questionOf(sent).query.includes("after: $from");
        if (!isTalk) {
          return;
        }
        asked += 1;
        return data({
          project: {
            item: {
              discussions: {
                nodes: Array.from({ length: 40 }, (_, index) =>
                  threadOn(`${asked}a${index}`, index + 1, HEAD)
                ),
                pageInfo: { endCursor: `c${asked}`, hasNextPage: true },
              },
            },
          },
        });
      },
    })
  );
  const result = await run(call(itemFiles, { id: ID }));
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success.threads.length, 520);
  assert.deepEqual(
    result.success.problems.map(({ code, place }) => [code, place]),
    [["unsupported", "acme/shop"]]
  );
});

const file = (content: string | Buffer, over: Fields = {}) =>
  ok({
    content: Buffer.from(content).toString("base64"),
    execute_filemode: false,
    size: Buffer.byteLength(content),
    ...over,
  });

test("a file by what it holds, and its old side under the name it had", async () => {
  const pointer = `version https://git-lfs.github.com/spec/v1\noid sha256:${"a".repeat(64)}\nsize 1234\n`;
  const contents = new Map([
    ["a.sh", file("echo", { execute_filemode: true })],
    ["big.txt", file("x", { size: 2_000_000 })],
    ["latin.txt", file(Buffer.from([0xe9, 0x74, 0xe9]))],
    ["movie.mp4", file(pointer)],
    ["old.ts", file("before")],
    ["pic.png", file(Buffer.from([0x89, 0x50, 0x00]))],
  ]);
  const there = world(
    answers({
      diffs: [
        diff("new.ts", { old_path: "old.ts", renamed_file: true }),
        diff("a.sh", { new_file: true }),
      ],
      rest: ({ path }) => {
        const name = /\/repository\/files\/(?<name>[^/]+)$/u.exec(path)?.groups
          ?.name;
        return name === undefined
          ? undefined
          : (contents.get(name) ?? { body: {}, status: 404 });
      },
    })
  );
  const kindOf = async (path: string, side?: "new" | "old") => {
    const result = await there.run(
      call(itemFile, { head_sha: HEAD, id: ID, path, ...(side && { side }) })
    );
    assert.ok(result._tag === "Success", JSON.stringify(result));
    return result.success;
  };
  assert.deepEqual(await kindOf("a.sh"), {
    executable: true,
    kind: "text",
    size: 4,
    text: "echo",
  });
  const big = await kindOf("big.txt");
  const latin = await kindOf("latin.txt");
  const picture = await kindOf("pic.png");
  const nowhere = await kindOf("nowhere.ts");
  const added = await kindOf("a.sh", "old");
  assert.deepEqual(
    [big, latin, picture, nowhere, added].map(({ kind }) => kind),
    ["too_big", "other_encoding", "binary", "missing", "missing"]
  );
  const movie = await kindOf("movie.mp4");
  assert.deepEqual(movie.lfs, { sha256: "a".repeat(64), size: 1234 });
  const renamed = await kindOf("new.ts", "old");
  assert.equal(renamed.text, "before");
  const last = there.sent.at(-1);
  assert.equal(last?.query?.ref, "ba5e");
});

test("names: a small project is read once and searched here, a large one by GitLab", async () => {
  const members = [
    { avatar_url: null, name: "Ada Lovelace", username: "ada" },
    { avatar_url: null, name: "Bob", username: "bob" },
  ];
  const labels = Array.from({ length: 100 }, (_, index) => ({
    color: "#fff000",
    name: `l${index}`,
  }));
  const there = world((sent) => {
    if (sent.path.endsWith("/members/all")) {
      return ok(members);
    }
    return ok(
      sent.query?.search === undefined
        ? labels
        : [{ color: "#000000", name: "zebra" }]
    );
  });
  const choose = async (input: typeof itemChoices.input.Type) => {
    const result = await there.run(call(itemChoices, input));
    assert.ok(result._tag === "Success", JSON.stringify(result));
    return result.success;
  };
  const who = { field: "assignee", id: ID, kind: "pull_request" } as const;
  const everybody = await choose(who);
  const some = await choose({ ...who, search: "love" });
  assert.deepEqual(
    [everybody, some].map(({ choices }) => choices.map(({ id }) => id)),
    [["ada", "bob"], ["ada"]]
  );
  assert.equal(there.sent.length, 1);
  assert.equal(everybody.more, undefined);
  // Whoever wrote something need not be a member.
  const authors = await choose({
    field: "author",
    kind: "issue",
    places: ["acme/shop"],
  });
  assert.equal(authors.more, true);
  const label = {
    field: "label",
    kind: "issue",
    places: ["acme/shop"],
  } as const;
  const all = await choose(label);
  assert.equal(all.choices.length, 50);
  assert.equal(all.more, true);
  const zebra = await choose({ ...label, search: "zeb" });
  assert.deepEqual(zebra.choices[0], {
    color: "#000000",
    id: "zebra",
    name: "zebra",
  });
});

test("without a place, the names are those of the lists that were read, for no request", async () => {
  const there = world(() =>
    data({
      currentUser: {
        assignee: list([]),
        author: list([mrNode(1, { milestone: { title: "v2" } })]),
        review: list([]),
      },
    })
  );
  await there.run(call(listItems, { kind: "pull_request" }));
  const before = there.sent.length;
  const result = await there.run(
    call(itemChoices, { field: "milestone", kind: "pull_request" })
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.choices, [{ id: "v2", name: "v2" }]);
  assert.equal(result.success.more, true);
  assert.equal(there.sent.length, before);
});

test("names of a project on a GitLab that is not connected are asked of nobody", async () => {
  const there = world(() => ok([]));
  await there.run(
    call(itemChoices, {
      field: "label",
      kind: "issue",
      places: ["git.example.com/acme/secret", "git.example.org:8443/acme/x"],
    })
  );
  assert.deepEqual(there.sent, []);
});

test("changes too large for one answer say so, and that trying again is no use", async () => {
  const usual = answers({ diffs: [] });
  const { run } = world((sent) =>
    /\/versions\/\d+$/u.test(sent.path)
      ? new AnswerTooLarge({ bytes: 2, most: 1, service: "gitlab" })
      : usual(sent)
  );
  const result = await run(call(itemFiles, { id: ID }));
  assert.ok(result._tag === "Failure");
  assert.match(
    String(result.failure),
    /unsupported: Too large to be read here/u
  );
});
