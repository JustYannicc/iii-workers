// How a list is read on (src/changed-since.ts), through the merge request event: long lists, equal
// change times, a list that changes while it is read, and changes that turn up late. Every change
// comes, and none for ever.
import assert from "node:assert/strict";

import { withConnect } from "connect/testing";
import { Effect, Schema } from "effect";
import { call, defineFunction, implement, serve } from "iii-effect";
import { onTestFinished, test } from "vitest";

import { changedSince, Place } from "../src/changed-since.ts";
import { Failure, MergeRequestChanged } from "../src/contracts.ts";
import { below, projectAt } from "../src/requests.ts";
import { service } from "../src/service.ts";
import { eventsWorld } from "./events-world.ts";
import type { WorldOptions } from "./events-world.ts";

const world = (options?: WorldOptions) => {
  const made = eventsWorld(options);
  onTestFinished(made.dispose);
  return made;
};
const eventIn = Schema.decodeUnknownSync(MergeRequestChanged);
const iidsOf = (events: readonly unknown[]) =>
  events.map((event) => eventIn(event).iid).toSorted((a, b) => a - b);
const range = (length: number) => Array.from({ length }, (_, n) => n);
const HOUR = 3600;

test("more changes than a page holds are read on by their time, one request a look, each once", async () => {
  const { add, look, lookOn, sent, take } = world();
  const gitlab = add("work");
  await look("mergeRequests");
  const made = range(80).map(() => {
    gitlab.later(60);
    return gitlab.mergeRequest();
  });
  const before = sent.length;
  await lookOn("mergeRequests");
  assert.deepEqual(
    iidsOf(take()),
    made.map(({ iid }) => iid)
  );
  assert.ok(sent.slice(before).every(({ query }) => query?.page === undefined));
  await look("mergeRequests");
  assert.deepEqual(take(), []);
});

test("changes of one and the same time, more than a page holds, all come, once", async () => {
  const { add, look, lookOn, take } = world();
  const gitlab = add("work");
  await look("mergeRequests");
  gitlab.later(60);
  const made = range(70).map(() => gitlab.mergeRequest());
  gitlab.later(60);
  const after = gitlab.mergeRequest();
  await lookOn("mergeRequests");
  assert.deepEqual(
    iidsOf(take()),
    [...made, after].map(({ iid }) => iid)
  );
  await lookOn("mergeRequests");
  assert.deepEqual(take(), []);
});

test("one changing while a page number walks through equal times moves none past the walk", async () => {
  const { add, look, take } = world();
  const gitlab = add("work");
  await look("mergeRequests");
  gitlab.later(60);
  const made = range(70).map(() => gitlab.mergeRequest());
  gitlab.later(1);
  let more = true;
  for (let looks = 0; more && looks < 60; looks += 1) {
    // One of the first page's leaves the others a place further up, each time.
    const moving = made[looks];
    if (moving !== undefined && looks < 6) {
      gitlab.touch(moving);
    }
    // oxlint-disable-next-line no-await-in-loop -- each look goes on from the one before.
    ({ more } = await look("mergeRequests"));
  }
  assert.equal(more, false);
  assert.deepEqual(
    [...new Set(iidsOf(take()))],
    made.map(({ iid }) => iid)
  );
});

test("a change that turns up after a later one was read is not missed", async () => {
  const { add, look, take } = world();
  const gitlab = add("work");
  gitlab.later(HOUR);
  await look("mergeRequests");
  gitlab.later(60);
  const late = gitlab.mergeRequest();
  gitlab.remove(late);
  gitlab.later(30);
  const first = gitlab.mergeRequest();
  await look("mergeRequests");
  // Saved by a transaction that ended only now, with the time it began.
  const appeared = gitlab.mergeRequest({
    created_at: late.created_at,
    updated_at: late.updated_at,
  });
  gitlab.later(60);
  await look("mergeRequests");
  assert.deepEqual(iidsOf(take()), [first.iid, appeared.iid]);
});

test("a page GitLab shows nothing of does not stop the list", async () => {
  const { add, look, lookOn, take } = world({
    // GitLab leaves out what the account may not read after it has cut the page.
    instead: ({ query }) =>
      query?.scope === "created_by_me" &&
      query.sort === "asc" &&
      query.page === undefined
        ? {
            body: [],
            headers: { "x-next-page": "2", "x-per-page": "25" },
            status: 200,
          }
        : undefined,
  });
  const gitlab = add("work");
  await look("mergeRequests");
  gitlab.later(60);
  const made = range(30).map(() => gitlab.mergeRequest());
  await lookOn("mergeRequests");
  // The first page's own stay hidden; the second page's come.
  assert.deepEqual(
    iidsOf(take()),
    made.slice(25).map(({ iid }) => iid)
  );
});

test("what was read stays small once its minutes are over", async () => {
  const { add, look, lookOn, state } = world();
  const gitlab = add("work");
  await look("mergeRequests");
  range(60).map(() => gitlab.mergeRequest());
  await lookOn("mergeRequests");
  gitlab.later(HOUR);
  await lookOn("mergeRequests");
  const Kept = Schema.Struct({
    cursor: Schema.fromJsonString(Schema.Struct({ place: Place })),
  });
  const { cursor } = Schema.decodeUnknownSync(Kept)(
    state("state::get", {
      key: "gitlab::on-merge-request-changed/work",
      scope: "changes",
    })?.value
  );
  assert.deepEqual(cursor.place.seen, {});
});

const project = {
  account: "work",
  item: Schema.Struct({ iid: Schema.Int }),
  lists: [{ ...below(projectAt("42"), "/issues"), name: "issues" }],
  perPage: 50,
};
// A caller of its own, such as a page's: it keeps the place however it likes.
const lookAtProject = defineFunction({
  description: "One look at a project's issues, for the test.",
  error: Failure,
  id: "test-worker::look",
  input: Schema.Struct({ place: Schema.optionalKey(Place) }),
  output: Schema.Struct({ iids: Schema.Array(Schema.Int), place: Place }),
});

test("any list of GitLab's that has change times can be read so, such as one project's", async () => {
  let updated_at = "2026-12-20T10:00:00.000Z";
  const { run, sent } = withConnect(
    serve(
      implement(lookAtProject, ({ place }) =>
        changedSince(project, place).pipe(
          Effect.map((look) => ({
            iids: look.changed.map(({ item }) => item.iid),
            place: look.place,
          }))
        )
      )
    ),
    () => ({
      body: [{ id: 1, iid: 3, state: "opened", updated_at }],
      headers: { date: "Sun, 20 Dec 2026 10:30:00 GMT" },
      status: 200,
    }),
    { service: service.service }
  );
  const first = await run(call(lookAtProject, {}));
  assert.ok(first._tag === "Success");
  assert.deepEqual(first.success.iids, []);
  updated_at = "2026-12-20T11:00:00.000Z";
  const second = await run(call(lookAtProject, { place: first.success.place }));
  assert.ok(second._tag === "Success");
  assert.deepEqual(second.success.iids, [3]);
  assert.equal(sent.at(-1)?.path, "/api/v4/projects/42/issues");
  assert.equal(sent.at(-1)?.query?.updated_after, "2026-12-20T10:28:00.000Z");
});
