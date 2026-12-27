// A list after something happened: a change that Jira's search does not know yet, a site that fails between
// two pages, another person under the same name. And what a site is asked at all.
import assert from "node:assert/strict";

import type { Answer, Sent } from "connect/testing";
import { call } from "iii-effect";
import { test } from "vitest";

import { itemSources, listItems } from "../src/contracts.ts";
import { tell } from "../src/items/news.ts";
import {
  BOB,
  HOME,
  issue,
  JiraSite,
  jqlOf,
  minute,
  WORK,
  world,
} from "./items-world.ts";
import type { Reaching } from "./items-world.ts";

type There = ReturnType<typeof world>;
const listed = async (
  there: There,
  input: Partial<typeof listItems.input.Type> = {}
) => await there.run(call(listItems, { kind: "issue", ...input }));
const keys = ({ items }: Awaited<ReturnType<typeof listed>>) =>
  items.map(({ key }) => key);
const SEARCH = "/search/jql";
const hostsIn = (there: There) =>
  there.take().map(({ path }) => (path.includes(HOME) ? HOME : WORK));
const BOTH = {
  accounts: { home: { hosts: [HOME] }, work: { hosts: [WORK] } },
  sites: {
    [HOME]: new JiraSite([issue("SHOP-1")]),
    [WORK]: new JiraSite([issue("OPS-7")]),
  },
};

test("a key goes only to the site whose project is asked for, and once", async () => {
  const there = world(BOTH);
  const places = [`${HOME}/SHOP`, `${WORK}/OPS`];
  const answer = await listed(there, { places, search: "OPS-7" });
  assert.deepEqual([keys(answer), answer.problems], [["OPS-7"], []]);
  assert.deepEqual(hostsIn(there), [WORK]);
  // Without a project it goes to every site, as words do.
  assert.deepEqual(keys(await listed(there, { search: "OPS-7" })), ["OPS-7"]);
  assert.ok(hostsIn(there).includes(HOME));
});

test("a list asked right after a change is not kept, since Jira's search may be behind", async () => {
  const shop = issue("SHOP-1");
  let old: Answer | undefined;
  const site = new JiraSite([shop]);
  const there = world({
    instead: (_, { rest }) => (rest === SEARCH ? old : undefined),
    sites: { [HOME]: site },
  });
  old = site.search("home", "ada", {
    jql: 'key in ("SHOP-1") ORDER BY updated DESC',
    maxResults: 50,
  });
  await there.run(tell({ by: "worker", host: HOME, issues: ["SHOP-1"] }));
  await there.later(1);
  const before = await listed(there);
  // The page is told to look again once the search will know.
  assert.equal(before.refresh_after_ms, 59_000);
  old = undefined;
  shop.fields.summary = "Moved on";
  // For a moment it is good for every window, and no longer.
  there.take();
  await listed(there);
  assert.deepEqual(there.take(), []);
  await there.later(6);
  const after = await listed(there);
  assert.equal(after.items[0]?.title, "Moved on");
  assert.equal(there.take().length, 1);
  await there.later(60);
  await listed(there);
  assert.equal(there.take().length, 1);
  // By now it is one like any other.
  const usual = await listed(there);
  assert.deepEqual([usual.refresh_after_ms, there.take()], [120_000, []]);
});

const DOWN: Answer = { body: {}, status: 503 };
const BUSY: Answer = {
  body: {},
  headers: { "retry-after": "300" },
  status: 429,
};

test("what a site owes of a page on which it failed comes when that page is asked for again", async () => {
  let isDown = false;
  const there = world({
    ...BOTH,
    instead: (_, { host, rest }) =>
      isDown && host === HOME && rest === SEARCH ? DOWN : undefined,
    sites: {
      [HOME]: new JiraSite(
        // Two that are owed are newer than the other site's only one.
        [1, 2, 5, 6, 30].map((ago) =>
          issue(`SHOP-${ago}`, { updated: minute(-ago) })
        )
      ),
      [WORK]: new JiraSite([issue("OPS-7", { updated: minute(-20) })]),
    },
  });
  const first = await listed(there, { limit: 2 });
  const { next = "" } = first;
  isDown = true;
  const second = await listed(there, { cursor: next, limit: 10 });
  assert.deepEqual(
    [keys(second), second.problems.map(({ code }) => code)],
    [["OPS-7"], ["unavailable"]]
  );
  assert.equal(second.next, next);
  isDown = false;
  const again = await listed(there, { cursor: next, limit: 10 });
  assert.deepEqual(
    [keys(again), again.next],
    [["SHOP-5", "SHOP-6", "OPS-7", "SHOP-30"], undefined]
  );
});

const SAME = {
  accounts: { home: { hosts: [HOME] }, second: { hosts: [HOME] } },
  instead: ({ account }: Sent, { rest }: { rest: string }) =>
    account === "home" && rest === SEARCH && isHomeDown ? DOWN : undefined,
  sites: {
    [HOME]: new JiraSite([
      issue("SHOP-1", { updated: minute(-1) }),
      issue("SHOP-2", { updated: minute(-2) }),
    ]),
  },
};
let isHomeDown = false;

test("a list that another account gave whole is at its end, though one fails; of mine something is owed", async () => {
  for (const [mine, isOwed] of [
    [undefined, false],
    ["any", true],
  ] as const) {
    const there = world(SAME);
    const input = {
      limit: 1,
      places: ["SHOP"],
      ...(mine !== undefined && { mine }),
    };
    isHomeDown = false;
    // oxlint-disable-next-line no-await-in-loop -- each on a worker of its own, one after another.
    const { next = "" } = await listed(there, input);
    isHomeDown = true;
    // oxlint-disable-next-line no-await-in-loop -- as above.
    const second = await listed(there, { ...input, cursor: next });
    assert.deepEqual(keys(second), ["SHOP-2"]);
    assert.equal(second.next, isOwed ? next : undefined, String(mine));
  }
});

test("two sites that give an older answer each say why", async () => {
  let isDown = false;
  const there = world({
    ...BOTH,
    instead: (_, { host, rest }) => {
      if (!isDown || rest !== SEARCH) {
        return;
      }
      return host === HOME ? DOWN : BUSY;
    },
  });
  await listed(there);
  isDown = true;
  const answer = await listed(there, { fresh: true });
  assert.equal(answer.items.length, 2);
  assert.equal(answer.late?.problem.code, "unavailable");
  assert.deepEqual(
    answer.problems.map(({ account, code, retry_at }) => [
      account,
      code,
      retry_at,
    ]),
    [["work", "rate_limited", "2026-12-20T10:05:00.000Z"]]
  );
});

test("a saved filter with a project of another site says that nothing of it can be there", async () => {
  const there = world(BOTH);
  const { sources } = await there.run(call(itemSources, {}));
  const view = sources.find(({ host }) => host === HOME)?.views?.[0]?.id ?? "";
  there.take();
  const answer = await listed(there, { places: [`${WORK}/OPS`], view });
  assert.deepEqual(
    answer.problems.map(({ code, place }) => [code, place]),
    [["invalid", "OPS"]]
  );
  assert.deepEqual(there.take(), []);
});

test("a project on a site that is not among the chosen sources is said, and asked of nobody", async () => {
  const there = world(BOTH);
  const { sources } = await there.run(call(itemSources, {}));
  const home = sources.find(({ host }) => host === HOME)?.id ?? "";
  there.take();
  const answer = await listed(there, {
    places: [`${WORK}/OPS`, `${HOME}/SHOP`],
    sources: [home],
  });
  assert.deepEqual(keys(answer), ["SHOP-1"]);
  assert.deepEqual(
    answer.problems.map(({ code, place }) => [code, place]),
    [["invalid", "OPS"]]
  );
  assert.deepEqual(hostsIn(there), [HOME]);
});

test("somebody else who signs in under the same name gets nothing the one before had read", async () => {
  const ada: Reaching = { hosts: [HOME] };
  const accounts = { home: ada };
  const there = world({
    accounts,
    sites: {
      [HOME]: new JiraSite([
        issue("SHOP-1"),
        issue("SHOP-2", { reporter: BOB }),
      ]),
    },
  });
  assert.deepEqual(keys(await listed(there)), ["SHOP-1"]);
  accounts.home = { hosts: [HOME], me: "bob" };
  assert.deepEqual(keys(await listed(there)), ["SHOP-2"]);
  assert.equal(there.take().filter((sent) => jqlOf(sent) !== "").length, 2);
});
