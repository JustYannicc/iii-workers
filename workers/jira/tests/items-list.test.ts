// One list over several accounts and sites: whom it asks, what it says of what is missing, and how it
// goes on from page to page.
import assert from "node:assert/strict";

import { call } from "iii-effect";
import { test } from "vitest";

import { itemSources, listItems } from "../src/contracts.ts";
import {
  ADA,
  BOB,
  HOME,
  issue,
  JiraSite,
  jqlOf,
  minute,
  ok,
  person,
  WORK,
  world,
} from "./items-world.ts";
import type { Issue } from "./items-world.ts";

const TWO = {
  accounts: {
    home: { hosts: [HOME] },
    work: { hosts: [WORK], me: "bob" },
  },
  sites: {
    [HOME]: new JiraSite([issue("SHOP-1"), issue("SHOP-2", {}, "done")]),
    [WORK]: new JiraSite([
      issue("OPS-7", { assignee: BOB, updated: minute(-5) }),
      issue("OPS-8", { reporter: BOB, updated: minute(-20) }),
      issue("OPS-9"),
    ]),
  },
};
const ISSUES = { kind: "issue" } as const;
type There = ReturnType<typeof world>;
const listed = async (
  there: There,
  input: Partial<typeof listItems.input.Type> = {}
) => await there.run(call(listItems, { ...ISSUES, ...input }));
const keys = ({ items }: Awaited<ReturnType<typeof listed>>) =>
  items.map(({ key }) => key);

test("what is mine on every site is one list, with one request for each", async () => {
  const there = world(TWO);
  const answer = await listed(there);
  assert.deepEqual(keys(answer), ["OPS-7", "SHOP-1", "OPS-8"]);
  assert.deepEqual(answer.problems, []);
  assert.deepEqual(answer.items[0], {
    account: "work",
    assignees: [{ id: "bob", name: "Bob Example" }],
    author: { id: "ada", name: "Ada Example" },
    created_at: "2026-12-20T09:00:00.000Z",
    fields: [
      { name: "Type", value: "Bug" },
      { name: "Priority", value: "High" },
    ],
    host: WORK,
    id: "issue:work.atlassian.net/ops#ops-7",
    key: "OPS-7",
    kind: "issue",
    label: "OPS-7",
    labels: [],
    provider: "jira",
    ref: "10007",
    scope: "OPS",
    state: { category: "open", name: "In Review" },
    title: "The till of OPS-7",
    updated_at: "2026-12-20T09:55:00.000Z",
    url: "https://work.atlassian.net/browse/OPS-7",
    waits_for: null,
  });
  assert.equal(there.take().length, 2);
  // Another window with the same question asks Jira nothing.
  await listed(there);
  assert.deepEqual(there.take(), []);
});

test("a source is a site as one account sees it, with the person's saved filters", async () => {
  const there = world({
    ...TWO,
    accounts: { home: { hosts: [HOME, WORK] }, work: { hosts: [WORK] } },
  });
  const { problems, sources } = await there.run(call(itemSources, {}));
  assert.deepEqual(problems, []);
  assert.deepEqual(
    sources.map(({ account, host, name }) => [account, host, name]),
    [
      ["home", HOME, HOME],
      ["home", WORK, `${WORK} (home)`],
      ["work", WORK, `${WORK} (work)`],
    ]
  );
  assert.equal(new Set(sources.map(({ id }) => id)).size, 3);
  const [first] = sources;
  assert.deepEqual(
    first?.views?.map(({ name }) => name),
    ["Tills"]
  );
  assert.equal(first?.me, "ada");
  // Kept for five minutes.
  there.take();
  await there.run(call(itemSources, {}));
  assert.deepEqual(there.take(), []);
});

test("an account that waits for a person is a line, and the others are listed", async () => {
  const there = world({
    ...TWO,
    accounts: {
      home: { hosts: [HOME] },
      work: { hosts: [WORK], status: "needs_sign_in" },
    },
  });
  const answer = await listed(there);
  assert.deepEqual(keys(answer), ["SHOP-1"]);
  assert.deepEqual(answer.problems, [
    {
      account: "work",
      code: "not_signed_in",
      message: "The Jira account work waits for a person to sign in again.",
      sign_in_url: "https://engine.example.com/connect/start?account=work",
    },
  ]);
  const { problems, sources } = await there.run(call(itemSources, {}));
  assert.equal(sources.length, 1);
  assert.equal(problems[0]?.code, "not_signed_in");
  // Its site could have a project of that name too: nobody is told of it.
  there.take();
  const bare = await listed(there, { places: ["SHOP"] });
  assert.deepEqual(
    bare.problems.map(({ code }) => code),
    ["not_signed_in", "invalid"]
  );
  assert.deepEqual(there.take(), []);
  // Of an account that was not asked for nothing is said.
  const only = await listed(there, { sources: [sources[0]?.id ?? ""] });
  assert.deepEqual([keys(only), only.problems], [["SHOP-1"], []]);
  // Its source from before is no mistake of the page's.
  const gone = await listed(there, { sources: ["0123456789abcdef"] });
  assert.deepEqual([keys(gone), gone.problems.length], [[], 1]);
});

test("no site hears of another's project", async () => {
  const there = world(TWO);
  const answer = await listed(there, {
    places: [
      `${HOME}/SHOP`,
      "OPS",
      "other.atlassian.net/SECRET",
      `${WORK}/a/b`,
      `${WORK}/OPS" OR project = "X`,
    ],
  });
  assert.deepEqual(keys(answer), ["SHOP-1"]);
  assert.deepEqual(
    answer.problems.map(({ code, place }) => [code, place]),
    [
      // It could be on either.
      ["invalid", "OPS"],
      ["invalid", "other.atlassian.net/SECRET"],
      ["invalid", `${WORK}/a/b`],
      ["invalid", `${WORK}/OPS" OR project = "X`],
    ]
  );
  const [only, ...others] = there.take();
  assert.ok(only !== undefined && others.length === 0);
  assert.match(only.path, /cloud-home/u);
  assert.match(jqlOf(only), /^project in \("SHOP"\) AND statusCategory/u);
  // Chosen on one site, a place on the other has no rows, and is asked of nobody.
  const { sources } = await there.run(call(itemSources, {}));
  const home = sources.find(({ host }) => host === HOME);
  assert.ok(home);
  there.take();
  const elsewhere = await listed(there, {
    places: [`${WORK}/OPS`],
    sources: [home.id],
  });
  assert.deepEqual([keys(elsewhere), there.take()], [[], []]);
});

const SHARED = {
  accounts: { home: { hosts: [HOME] }, work: { hosts: [HOME], me: "bob" } },
  sites: {
    [HOME]: new JiraSite(
      [issue("SHOP-1"), issue("SHOP-2", { reporter: BOB }), issue("OPS-3")],
      { home: ["OPS"], work: [] }
    ),
  },
};

test("a project one account is not shown is asked of the next, and costs the others nothing", async () => {
  const there = world(SHARED);
  const answer = await listed(there, { places: ["SHOP", "OPS", "GONE"] });
  assert.deepEqual(keys(answer).toSorted(), ["OPS-3", "SHOP-1", "SHOP-2"]);
  assert.deepEqual(answer.problems, [
    {
      account: "home",
      code: "not_found",
      message: "Not found, or no connected account can see it: GONE.",
      place: "GONE",
      source: answer.problems[0]?.source,
    },
  ]);
  // Refused as a whole, sorted out in one request, and asked again: at each account.
  assert.deepEqual(
    there.take().map(({ account, path }) => [account, path.split("/3/")[1]]),
    ["home", "work"].flatMap((account) => [
      [account, "search/jql"],
      [account, "jql/parse"],
      [account, "search/jql"],
    ])
  );
});

test("mine in chosen projects is asked of every account there", async () => {
  const there = world(SHARED);
  const answer = await listed(there, { mine: "author", places: ["SHOP"] });
  assert.deepEqual(keys(answer).toSorted(), ["SHOP-1", "SHOP-2"]);
});

test("a site that fails or hangs is a line while the others' rows are there", async () => {
  const there = world({
    ...TWO,
    instead: (_, { host, rest }) =>
      host === WORK && rest === "/search/jql" ? "hangs" : undefined,
  });
  const asked = listed(there);
  await there.later(21);
  const answer = await asked;
  assert.deepEqual(keys(answer), ["SHOP-1"]);
  assert.deepEqual(
    answer.problems.map(({ account, code }) => [account, code]),
    [["work", "timeout"]]
  );
});

test("too many requests hold for that account and site, with the last answer meanwhile", async () => {
  let isBusy = false;
  const there = world({
    ...TWO,
    accounts: { home: { hosts: [HOME, WORK] } },
    instead: (_, { host }) =>
      isBusy && host === HOME
        ? { body: {}, headers: { "retry-after": "300" }, status: 429 }
        : undefined,
  });
  await listed(there);
  isBusy = true;
  await there.later(1);
  const answer = await listed(there, { fresh: true });
  // Both are there, and one of them is from before.
  assert.deepEqual(keys(answer).toSorted(), ["OPS-7", "OPS-9", "SHOP-1"]);
  assert.equal(answer.late?.problem.code, "rate_limited");
  assert.equal(answer.late.since, "2026-12-20T10:00:00.000Z");
  assert.equal(answer.late.problem.retry_at, "2026-12-20T10:05:01.000Z");
  there.take();
  // Another question of that site waits too, and says until when. The other site is asked.
  const closed = await listed(there, { state: "closed" });
  assert.deepEqual(
    closed.problems.map(({ code, retry_at }) => [code, retry_at]),
    [["rate_limited", "2026-12-20T10:05:01.000Z"]]
  );
  assert.deepEqual(
    there.take().map(({ path }) => path.includes("cloud-work")),
    [true]
  );
});

test("whoever lost a site gets nothing older, also not later", async () => {
  let status = 200;
  const there = world({
    sites: { [HOME]: new JiraSite([issue("SHOP-1")]) },
    instead: (_, { rest }) =>
      status !== 200 && rest === "/search/jql"
        ? { body: {}, status }
        : undefined,
  });
  await listed(there);
  for (const [now, code] of [
    [403, "forbidden"],
    [503, "unavailable"],
  ] as const) {
    status = now;
    // oxlint-disable-next-line no-await-in-loop -- each comes after the one before.
    const answer = await listed(there, { fresh: true });
    assert.deepEqual(
      [keys(answer), answer.problems.map((one) => one.code), answer.late],
      [[], [code], undefined]
    );
  }
});

test("a page ends at a time: nothing comes twice or is lost while others change", async () => {
  // More than a page changed in one minute, as after a bulk change.
  const bulk: Issue[] = Array.from({ length: 9 }, (_, index) =>
    issue(`SHOP-${index + 1}`, { updated: minute(-10, index) })
  );
  const site = new JiraSite([
    ...bulk,
    issue("SHOP-20", { updated: minute(-30) }),
    issue("SHOP-21", { updated: minute(-1) }),
  ]);
  const there = world({ sites: { [HOME]: site } });
  const seen: string[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 9; page += 1) {
    // oxlint-disable-next-line no-await-in-loop -- each page goes on from the one before.
    const answer = await listed(there, {
      limit: 3,
      ...(cursor !== undefined && { cursor }),
    });
    seen.push(...keys(answer));
    cursor = answer.next;
    if (cursor === undefined) {
      break;
    }
    // Somebody changes one that was given already: it moves to the front, and nobody out of the way.

    if (page === 1) {
      const given = site.issues.find(({ key }) => key === seen[1]);
      assert.ok(given);
      given.fields.updated = minute(0);
    }
  }
  assert.deepEqual(seen, [
    "SHOP-21",
    ...bulk.map(({ key }) => key).toReversed(),
    "SHOP-20",
  ]);
});

test("a row that can't be read is said, and the others are there", async () => {
  const odd = issue("SHOP-2", { status: null });
  const there = world({
    sites: { [HOME]: new JiraSite([issue("SHOP-1"), odd]) },
  });
  const answer = await listed(there, { places: ["SHOP"], state: "all" });
  assert.deepEqual(keys(answer), ["SHOP-1"]);
  assert.match(answer.problems[0]?.message ?? "", /^1 more could not be read/u);
});

test("a saved filter is run by its number, on its own site alone", async () => {
  const there = world(TWO);
  const { sources } = await there.run(call(itemSources, {}));
  const view = sources.find(({ host }) => host === WORK)?.views?.[0]?.id;
  assert.ok(view !== undefined);
  there.take();
  const answer = await listed(there, { view });
  // Closed ones too: which are in it is the filter's to say.
  const [asked, ...others] = there.take();
  assert.ok(asked !== undefined && others.length === 0);
  assert.equal(jqlOf(asked), "filter = 77 ORDER BY updated DESC, key DESC");
  assert.deepEqual(keys(answer), ["OPS-7", "OPS-9", "OPS-8"]);
  for (const wrong of ["77", "0123456789abcdef:77", `${view} OR project = X`]) {
    // oxlint-disable-next-line no-await-in-loop -- one after another, for a readable failure.
    await assert.rejects(listed(there, { view: wrong }), /invalid: /u);
  }
});

test("an issue is found by its key and by its number, and one that is not there is no failure", async () => {
  const there = world(TWO);
  const open = { mine: "any", state: "all" } as const;
  assert.deepEqual(keys(await listed(there, { ...open, search: "shop-2" })), [
    "SHOP-2",
  ]);
  const numbered = await listed(there, {
    places: [`${HOME}/SHOP`, `${WORK}/OPS`],
    search: "#7",
    state: "all",
  });
  assert.deepEqual([keys(numbered), numbered.problems], [["OPS-7"], []]);
});

test("a question Jira does not take for another reason is said, not shown as empty", async () => {
  const there = world({
    sites: TWO.sites,
    instead: (sent, { rest }) =>
      rest === "/search/jql" && jqlOf(sent).includes("nobody")
        ? { body: {}, status: 400 }
        : undefined,
  });
  const answer = await listed(there, { filters: { author: "nobody" } });
  assert.deepEqual(
    [keys(answer), answer.problems.map(({ code }) => code)],
    [[], ["invalid"]]
  );
});

test("a person who hid their name has no id for a name", async () => {
  const there = world({
    sites: {
      [HOME]: new JiraSite([
        issue("SHOP-1", { assignee: person("5b10a284"), reporter: ADA }),
      ]),
    },
  });
  const {
    items: [row],
  } = await listed(there);
  assert.deepEqual(row?.assignees, [{ id: "5b10a284", name: "Hidden name" }]);
});

test("without an answer from connect the list says so", async () => {
  const there = world({
    sites: TWO.sites,
    instead: (_, { rest }) =>
      rest.startsWith("/oauth") ? { body: {}, status: 503 } : ok([]),
  });
  const answer = await listed(there);
  assert.deepEqual(
    [answer.items, answer.problems.map(({ code }) => code)],
    [[], ["unavailable"]]
  );
});
