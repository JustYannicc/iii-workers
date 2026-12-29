// How linked tickets stand: which site is asked, what a status becomes, and when the call fails
// instead of leaving a ticket out.
import assert from "node:assert/strict";

import { call } from "iii-effect";
import { test } from "vitest";

import { readLinkedItems } from "../src/contracts.ts";
import { ok, worker } from "./worker.ts";

const HOST = "example.atlassian.net";

const ticket = (key: string, over: Readonly<Record<string, string>> = {}) => ({
  host: HOST,
  id: key,
  key,
  kind: "issue",
  scope: "PROJ",
  ...over,
});

/** A worker whose site has these tickets. */
const withTickets = (
  tickets: readonly {
    readonly key: string;
    readonly category?: string;
    readonly resolution?: string;
    readonly status?: string;
    readonly summary?: string;
  }[],
  options: Parameters<typeof worker>[0] = {}
) => {
  const made = worker(options);
  for (const each of tickets) {
    const { category = "new", key, resolution, status = "To Do" } = each;
    made.jira.issues.set(key, {
      comments: [],
      fields: {
        resolution: resolution === undefined ? null : { name: resolution },
        status: { name: status, statusCategory: { key: category } },
        summary: each.summary ?? "Fix the till",
      },
      id: `9${key.split("-")[1]}`,
      key,
    });
  }
  return made;
};

const bulk = (sent: readonly { readonly path: string }[]) =>
  sent.filter(({ path }) => path.endsWith("/issue/bulkfetch"));

test("tickets of a site are read together, and one that isn't there is left out", async () => {
  const { readingPosts, run, sent } = withTickets([
    { key: "PROJ-71", status: "In Review", summary: " Fix\nthe till " },
    { category: "done", key: "PROJ-72", status: "Shipped" },
  ]);
  const { items, unread } = ok(
    await run(
      call(readLinkedItems, {
        items: [
          ticket("proj-72", { host: "Example.atlassian.net" }),
          ticket("PROJ-999"),
          ticket("PROJ-71"),
          // Of another kind, and no key.
          ticket("PROJ-71", { id: "x", kind: "pull_request" }),
          ticket("71", { id: "y" }),
        ],
      })
    )
  );
  // Each of them reads, which connect cannot see of a POST.
  assert.ok(readingPosts.length > 0);
  assert.deepEqual(
    readingPosts,
    bulk(sent).map(({ path }) => path)
  );
  assert.deepEqual(items, [
    {
      id: "proj-72",
      state: { category: "closed", name: "Shipped" },
      title: "Fix the till",
    },
    {
      id: "PROJ-71",
      state: { category: "open", name: "In Review" },
      title: "Fix the till",
    },
  ]);
  assert.deepEqual(unread, []);
  // All of them, then the one that didn't come: it could have been moved.
  assert.deepEqual(
    bulk(sent).map(({ path }) => path),
    Array.from(
      { length: 2 },
      () => "/ex/jira/cloud-1/rest/api/3/issue/bulkfetch"
    )
  );
});

test("a ticket closed without the work being done says so", async () => {
  const { run } = withTickets([
    { category: "done", key: "PROJ-1", resolution: "Won't Do", status: "Done" },
    { category: "done", key: "PROJ-2", resolution: "Duplicate" },
    { category: "done", key: "PROJ-3", resolution: "Done", status: "Done" },
    // A resolution that stayed on a ticket that was opened again.
    { key: "PROJ-4", resolution: "Won't Do", status: "To Do" },
  ]);
  const keys = ["PROJ-1", "PROJ-2", "PROJ-3", "PROJ-4"];
  const { items } = ok(
    await run(call(readLinkedItems, { items: keys.map((key) => ticket(key)) }))
  );
  assert.deepEqual(
    items.map(({ state }) => `${state.category}, ${state.name}`),
    ["closed, Not planned", "closed, Duplicate", "closed, Done", "open, To Do"]
  );
});

test("a moved ticket still answers to the key it was linked by", async () => {
  const { jira, run, sent } = withTickets([
    { key: "PROJ-9", summary: "Stayed" },
    { key: "OPS-3", summary: "Moved" },
    { key: "OPS-1", summary: "Moved too" },
  ]);
  for (const [old, now] of [
    ["PROJ-7", "OPS-3"],
    ["PROJ-8", "OPS-1"],
  ] as const) {
    const moved = jira.issues.get(now);
    assert.ok(moved);
    jira.issues.set(old, moved);
  }
  // The new key of the first is linked too, which Jira answers once.
  const keys = ["PROJ-7", "OPS-3", "PROJ-8", "PROJ-9", "PROJ-999"];
  const { items } = ok(
    await run(call(readLinkedItems, { items: keys.map((key) => ticket(key)) }))
  );
  assert.deepEqual(
    items.map(({ id, title }) => `${id} ${title}`),
    ["PROJ-7 Moved", "OPS-3 Moved", "PROJ-8 Moved too", "PROJ-9 Stayed"]
  );
  // All at once, the three that weren't there, then each of those by its key.
  assert.equal(bulk(sent).length, 5);
});

test("a ticket Jira fails on is unread, and costs the others nothing", async () => {
  const keys = ["PROJ-1", "PROJ-2", "PROJ-3"];
  const read = async (...away: string[]) => {
    const { jira, run } = withTickets([{ key: "PROJ-1" }, { key: "OPS-3" }]);
    const moved = jira.issues.get("OPS-3");
    assert.ok(moved);
    jira.issues.set("PROJ-3", moved);
    for (const each of away) {
      jira.away.add(each);
    }
    const { items, unread } = ok(
      await run(
        call(readLinkedItems, { items: keys.map((key) => ticket(key)) })
      )
    );
    return { items: items.map(({ id }) => id), unread };
  };
  // Nobody could look whether they were moved.
  assert.deepEqual(await read("PROJ-2 PROJ-3"), {
    items: ["PROJ-1"],
    unread: ["PROJ-2", "PROJ-3"],
  });
  assert.deepEqual(await read("PROJ-2"), {
    items: ["PROJ-1", "PROJ-3"],
    unread: ["PROJ-2"],
  });
});

test("a site no account reaches is never asked", async () => {
  const elsewhere = ticket("PROJ-1", { host: "other.atlassian.net" });
  const made = withTickets([{ key: "PROJ-1" }]);
  const signedIn = ok(
    await made.run(
      call(readLinkedItems, {
        items: [
          elsewhere,
          { ...ticket("PROJ-2"), kind: "pull_request" },
          ticket("PROJ"),
        ],
      })
    )
  );
  assert.deepEqual(signedIn.items, []);
  assert.deepEqual(
    signedIn.refused.map(({ reason }) => reason),
    ["other_host", "invalid_kind", "invalid_key"]
  );
  assert.deepEqual(bulk(made.sent), []);
  // A token names no sites: only the one the setting names is known to be its own.
  const token = withTickets([{ key: "PROJ-1" }], {
    default_site: HOST,
    token: true,
  });
  const answered = ok(
    await token.run(
      call(readLinkedItems, { items: [ticket("PROJ-1"), elsewhere] })
    )
  );
  assert.deepEqual(
    answered.items.map(({ id }) => id),
    ["PROJ-1"]
  );
  assert.equal(bulk(token.sent).length, 1);
  // It may well reach that site, so the answer says what would show it.
  const unnamed = withTickets([{ key: "PROJ-1" }], { token: true });
  const [why] = ok(
    await unnamed.run(call(readLinkedItems, { items: [ticket("PROJ-1")] }))
  ).refused;
  assert.equal(why?.reason, "other_host");
  assert.match(why.message, /sign in again.*`default_site`/u);
});

test("without any answer the call fails", async () => {
  const { connectAnswers, run } = withTickets([{ key: "PROJ-1" }]);
  connectAnswers.down = true;
  const result = await run(
    call(readLinkedItems, { items: [ticket("PROJ-1")] })
  );
  assert.ok(result._tag === "Failure");
});
