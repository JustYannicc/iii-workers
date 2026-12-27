// A list over several accounts and GitLabs, and what stands when one of them refuses, fails on a part,
// hangs or goes: nothing is missing without a word, and nobody is shown what is no longer theirs.
import assert from "node:assert/strict";

import type { Answer, Sent } from "connect/testing";
import { Schema } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";

import { itemSources, listItems } from "../src/contracts.ts";
import type { ListInput } from "../src/contracts/items.ts";
import { ok } from "./fixtures.ts";
import { engine } from "./items-engine.ts";
import type { EngineOptions } from "./items-engine.ts";
import {
  as,
  data,
  list,
  mrNode,
  nodes,
  pathsOf,
  person,
  questionOf,
  refusal,
} from "./items-world.ts";
import type { Fields } from "./items-world.ts";

const MINE = { kind: "pull_request" } satisfies ListInput;
const world = (options: EngineOptions) => {
  const made = engine(options);
  return {
    ...made,
    listed: async (input: ListInput = MINE) =>
      await made.run(call(listItems, input)),
  };
};
const own = (author: readonly Fields[], over: Fields = {}) => ({
  assignee: list([]),
  author: list(author),
  review: list([]),
  ...over,
});
const mine = (...author: Fields[]) => data({ currentUser: own(author) });
const keysOf = (answer: {
  readonly items: readonly { readonly key: string }[];
}) => answer.items.map(({ key }) => key);
const codesOf = (answer: {
  readonly problems: readonly { readonly code: string }[];
}) => answer.problems.map(({ code }) => code);
const failing = (status: number, headers = {}): Answer => ({
  body: {},
  headers,
  status,
});
const two = [as("home", "gitlab.com"), as("second", "gitlab.com")];
const shopOf = (over: Fields) =>
  data({ projects: nodes({ fullPath: "acme/shop", ...over }) });

test("mine in one project is asked of every account there, and what none of them sees is said once", async () => {
  const there = world({
    accounts: () => two,
    answer: ({ account }) => shopOf(own([mrNode(account === "home" ? 1 : 2)])),
  });
  const answer = await there.listed({
    ...MINE,
    mine: "any",
    places: ["acme/shop", "acme/gone"],
  });
  assert.deepEqual(keysOf(answer).toSorted(), ["1", "2"]);
  assert.deepEqual(
    answer.problems.map(({ code, place }) => [code, place]),
    [["not_found", "acme/gone"]]
  );
});

test("while one account there fails, nobody says that no account can see a project", async () => {
  const there = world({
    accounts: () => two,
    answer: ({ account }) =>
      account === "home" ? failing(500) : data({ projects: nodes() }),
  });
  const answer = await there.listed({ ...MINE, places: ["acme/shop"] });
  assert.deepEqual(
    answer.problems.map(({ account, code }) => [account, code]),
    [["home", "unavailable"]]
  );
});

test("a project on a GitLab that is not among the sources is told to none of them", async () => {
  const there = world({
    answer: (sent) =>
      data({
        projects: nodes(
          ...pathsOf(sent).map((fullPath) => ({ all: list([]), fullPath }))
        ),
      }),
  });
  const { sources } = await there.run(call(itemSources, {}));
  const home = sources.find(({ account }) => account === "home")?.id ?? "";
  const answer = await there.listed({
    ...MINE,
    places: [
      "git.example.com/acme/secret",
      "acme/bare",
      "gitlab.com/acme/shop",
    ],
    sources: [home],
  });
  assert.deepEqual(
    there.sent.map((sent) => [sent.account, pathsOf(sent)]),
    [["home", ["acme/shop"]]]
  );
  // The bare one could be on either, chosen or not.
  assert.deepEqual(
    answer.problems.map(({ code, place }) => [code, place]),
    [
      ["invalid", "acme/secret"],
      ["invalid", "acme/bare"],
    ]
  );
});

test("a GitLab that is not connected is no group of the one that is; a group with a dot in its name is", async () => {
  const there = world({
    accounts: () => [as("home", "gitlab.com")],
    answer: (sent) => {
      const all = pathsOf(sent).map((fullPath) => ({
        all: list([]),
        fullPath,
      }));
      return data({ projects: nodes(...all) });
    },
  });
  const places = [
    "git.example.com/acme/secret",
    "git.example.org:8443/acme/x",
    "acme.io/shop",
  ];
  const answer = await there.listed({ ...MINE, places });
  assert.deepEqual(there.sent.map(pathsOf), [["acme.io/shop"]]);
  assert.deepEqual(codesOf(answer), ["invalid", "invalid"]);
});

test("a list GitLab failed on within its answer is said to be missing, and is no empty one", async () => {
  const there = world({
    accounts: () => [as("home", "gitlab.com")],
    answer: () =>
      ok({
        data: { currentUser: own([mrNode(1)], { review: null }) },
        errors: [{ message: "Timeout", path: ["currentUser", "review"] }],
      }),
  });
  const answer = await there.listed();
  assert.deepEqual(keysOf(answer), ["1"]);
  assert.deepEqual(codesOf(answer), ["unavailable"]);
  assert.equal(answer.problems[0]?.account, "home");
});

test("rows GitLab failed on are counted, and with all lists gone the last answer stands", async () => {
  let turn = 0;
  const failed = { message: "Timeout", path: ["currentUser"] };
  const there = world({
    accounts: () => [as("home", "gitlab.com")],
    answer: () => {
      turn += 1;
      const currentUser = own([mrNode(1)], {
        author: { nodes: [mrNode(1), null], pageInfo: { hasNextPage: false } },
      });
      return ok({
        data: { currentUser: turn === 1 ? currentUser : null },
        errors: [failed],
      });
    },
  });
  const first = await there.listed();
  assert.match(first.problems[0]?.message ?? "", /^1 more/u);
  const second = await there.listed({ ...MINE, fresh: true });
  assert.deepEqual(keysOf(second), ["1"]);
  assert.equal(second.late?.problem.code, "unavailable");
});

test("a project whose merge requests GitLab does not show is one it does not show", async () => {
  const there = world({
    accounts: () => [as("home", "gitlab.com")],
    answer: () => shopOf({ all: null }),
  });
  const answer = await there.listed({ ...MINE, places: ["acme/shop"] });
  assert.deepEqual(
    answer.problems.map(({ code, place }) => [code, place]),
    [["not_found", "acme/shop"]]
  );
});

test("somebody shut out gets nothing older again, not a moment later nor once GitLab fails", async () => {
  let status = 200;
  const there = world({
    accounts: () => [as("home", "gitlab.com")],
    answer: () => (status === 200 ? mine(mrNode(1)) : failing(status)),
  });
  await there.listed();
  status = 403;
  await there.listed({ ...MINE, fresh: true });
  const again = await there.listed();
  assert.deepEqual([keysOf(again), codesOf(again)], [[], ["forbidden"]]);
  status = 503;
  const later = await there.listed();
  assert.deepEqual([keysOf(later), codesOf(later)], [[], ["unavailable"]]);
  assert.equal(later.late, undefined);
});

test("an account that goes takes what it read with it, and so does another person under its name", async () => {
  let accounts = [as("home", "gitlab.com")];
  const there = world({
    accounts: () => accounts,
    answer: () => mine(mrNode(there.sent.length)),
  });
  await there.listed();
  accounts = [
    { ...as("home", "gitlab.com"), identity: { id: "8", name: "eve" } },
  ];
  const other = await there.listed();
  assert.deepEqual(keysOf(other), ["2"]);
  accounts = [as("home", "gitlab.com")];
  // Not the first answer, though it is young enough.
  const back = await there.listed();
  assert.deepEqual(keysOf(back), ["3"]);
});

test("what an account failed on names a project only when it was asked about one", async () => {
  const there = world({
    accounts: () => [as("home", "gitlab.com")],
    answer: () => failing(500),
  });
  const placesOf = async (input: ListInput) => {
    const { problems } = await there.listed(input);
    return problems.map(({ place }) => place);
  };
  assert.deepEqual(await placesOf(MINE), [undefined]);
  assert.deepEqual(await placesOf({ ...MINE, places: ["a/b"] }), ["a/b"]);
  assert.deepEqual(await placesOf({ ...MINE, places: ["a/b", "a/c"] }), [
    undefined,
  ]);
});

test("a limit without a time holds for a minute, for every question, and names no project of another", async () => {
  let isOver = false;
  const there = world({
    accounts: () => [as("home", "gitlab.com")],
    answer: () => (isOver ? mine(mrNode(1)) : failing(429)),
    withClock: true,
  });
  const first = await there.listed({ ...MINE, places: ["acme/secret"] });
  assert.deepEqual(codesOf(first), ["rate_limited"]);
  isOver = true;
  const waiting = await there.listed();
  const [held] = waiting.problems;
  assert.deepEqual(
    [held?.code, held?.place, held?.retry_at],
    ["rate_limited", undefined, undefined]
  );
  assert.equal(there.sent.length, 1);
  await there.later(61);
  const after = await there.listed();
  assert.deepEqual(keysOf(after), ["1"]);
});

test("a GitLab that hangs costs its 20 seconds once, however many accounts it has, and the other's rows are there", async () => {
  const there = world({
    accounts: () => [...two, as("work", "git.example.com")],
    answer: (sent) =>
      sent.account === "work" ? shopOf({ all: list([mrNode(1)]) }) : "hangs",
    withClock: true,
  });
  const places = ["gitlab.com/acme/shop", "git.example.com/acme/shop"];
  const asked = there.listed({ ...MINE, places });
  await there.later(21);
  const answer = await asked;
  assert.deepEqual(
    answer.items.map(({ host }) => host),
    ["git.example.com"]
  );
  assert.deepEqual(codesOf(answer), ["timeout", "timeout"]);
  // The second account there is not asked with no time left.
  assert.equal(there.sent.length, 2);
  assert.equal(new Set(there.sent.map(({ account }) => account)).size, 2);
});

test("one list that costs too much takes the checks from itself alone, and says so", async () => {
  const there = world({
    accounts: () => [as("home", "gitlab.com")],
    answer: (sent) => {
      const { query } = questionOf(sent);
      const isLong = query.includes("projects(");
      if (isLong && query.includes("headPipeline")) {
        return refusal("Query has complexity of 400");
      }
      return isLong ? shopOf({ all: list([mrNode(1)]) }) : mine(mrNode(2));
    },
  });
  const long = await there.listed({ ...MINE, places: ["acme/shop"] });
  assert.deepEqual(codesOf(long), ["unsupported"]);
  const usual = await there.listed();
  assert.deepEqual(codesOf(usual), []);
  assert.ok(questionOf(there.sent.at(-1)).query.includes("headPipeline"));
});

const Extent = Schema.Struct({
  createdAfter: Schema.optionalKey(Schema.String),
  first: Schema.Int,
});
/** GitLab's list of one project from `rows`, oldest first, as far as the question goes. */
const paged =
  (rows: readonly ReturnType<typeof mrNode>[]) =>
  (sent: Sent): Answer => {
    const { createdAfter = "", first } = Schema.decodeUnknownSync(Extent)(
      questionOf(sent).variables
    );
    // Without its second, as GitLab says a time.
    const fits = rows.filter(
      ({ createdAt }) => createdAt.slice(0, 19) >= createdAfter.slice(0, 19)
    );
    return shopOf({ all: list(fits.slice(0, first), fits.length > first) });
  };
const sameSecond = (count: number) =>
  Array.from({ length: count }, (_, index) =>
    mrNode(index + 1, { createdAt: "2026-12-01T10:00:00Z" })
  );
const OLDEST = { ...MINE, places: ["acme/shop"], sort: "oldest" } as const;

test("a second with more than a page of them is read to its end; past a hundred it says so", async () => {
  const rows = [
    ...sameSecond(70),
    mrNode(99, { createdAt: "2026-12-01T10:00:05Z" }),
  ];
  const there = world({
    accounts: () => [as("home", "gitlab.com")],
    answer: paged(rows),
  });
  const keysFrom = async (cursor?: string): Promise<string[]> => {
    const page = await there.listed({
      ...OLDEST,
      limit: 30,
      ...(cursor !== undefined && { cursor }),
    });
    assert.deepEqual(page.problems, []);
    const rest = page.next === undefined ? [] : await keysFrom(page.next);
    return [...keysOf(page), ...rest];
  };
  const keys = await keysFrom();
  assert.equal(new Set(keys).size, 71);
  assert.equal(keys.length, 71);
  const more = world({
    accounts: () => [as("home", "gitlab.com")],
    answer: paged(sameSecond(150)),
  });
  const first = await more.listed({ ...OLDEST, limit: 100 });
  const second = await more.listed({
    ...OLDEST,
    cursor: first.next ?? "",
    limit: 100,
  });
  assert.deepEqual(codesOf(second), ["unsupported"]);
  assert.match(second.problems[0]?.message ?? "", /same second/u);
});

test("rows that can't be shown keep nobody else's back", async () => {
  const {
    sourceBranch: _,
    title: __,
    ...odd
  } = mrNode(1, {
    updatedAt: "2026-12-02T11:00:00Z",
  });
  const there = world({
    accounts: () => [as("home", "gitlab.com")],
    answer: (sent) => {
      const isFirst = questionOf(sent).variables.updatedBefore === undefined;
      const review = isFirst ? list([odd], true) : list([]);
      return data({ currentUser: own([mrNode(2)], { review }) });
    },
  });
  const answer = await there.listed();
  assert.deepEqual(keysOf(answer), ["2"]);
  assert.match(answer.problems[0]?.message ?? "", /^1 more/u);
});

test("approved by somebody who was not asked is approved; needing nobody is not", async () => {
  const there = world({
    accounts: () => [as("home", "gitlab.com")],
    answer: () =>
      mine(
        mrNode(1, { anyApproval: nodes(person("eve")) }),
        mrNode(2, { anyApproval: nodes(), updatedAt: "2026-12-02T09:00:00Z" })
      ),
  });
  const { items } = await there.listed();
  assert.deepEqual(
    items.map(({ review }) => review?.state),
    ["approved", "none"]
  );
});
