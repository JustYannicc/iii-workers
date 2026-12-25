// Pipelines the account started that finished, from GitLab's list across projects to the event.
import assert from "node:assert/strict";

import { Effect, Schema } from "effect";
import { call } from "iii-effect";
import { onTestFinished, test } from "vitest";

import { PipelineFinished } from "../src/contracts.ts";
import { pipelineEvents } from "../src/events.ts";
import { eventsWorld } from "./events-world.ts";
import type { WorldOptions } from "./events-world.ts";
import { WORDS } from "./fake-gitlab.ts";

const world = (options?: WorldOptions) => {
  const made = eventsWorld(options);
  onTestFinished(made.dispose);
  return made;
};
const eventIn = Schema.decodeUnknownSync(PipelineFinished);
const range = (length: number) => Array.from({ length }, (_, n) => n);
const MINUTE = 60;

test("a pipeline is an event once it is over, and again when it ran again", async () => {
  const { add, kept, look, raised, sent, take } = world();
  const gitlab = add("work");
  gitlab.finish(gitlab.pipeline(), "failed");
  const running = gitlab.pipeline({
    merge_request: { iid: 12, title: WORDS },
  });
  gitlab.pipeline({ user: 8 });
  await look("pipelines");
  await look("pipelines");
  assert.deepEqual(take(), []);

  gitlab.later(MINUTE);
  gitlab.finish(running, "failed");
  const failed = gitlab.at();
  gitlab.finish(gitlab.pipeline(), "success");
  gitlab.finish(gitlab.pipeline(), "canceled");
  // Never ran, and waits for a person: neither is an end.
  gitlab.pipeline({ status: "skipped" });
  gitlab.pipeline({ status: "manual" });
  await look("pipelines");
  await look("pipelines");
  assert.ok(!JSON.stringify(raised).includes(WORDS));
  assert.ok(!kept().includes(WORDS));
  const events = take();
  assert.deepEqual(events.map((event) => eventIn(event).kind).toSorted(), [
    "canceled",
    "failed",
    "succeeded",
  ]);
  assert.deepEqual(
    events.find((event) => eventIn(event).kind === "failed"),
    {
      account: "work",
      at: failed,
      event_id: `work/pipeline-${running.id}/${failed}`,
      kind: "failed",
      merge_request_iid: 12,
      pipeline_id: running.id,
      project: "42",
    }
  );

  gitlab.later(MINUTE);
  Object.assign(running, { finished_at: null, status: "running" });
  await look("pipelines");
  gitlab.later(MINUTE);
  gitlab.finish(running, "success");
  await look("pipelines");
  // Run again and over between two looks.
  gitlab.later(MINUTE);
  gitlab.finish(running, "failed");
  await look("pipelines");
  assert.deepEqual(
    take().map((event) => eventIn(event).kind),
    ["succeeded", "failed"]
  );
  assert.deepEqual(sent.at(-1)?.query, { per_page: "100" });
});

test("one that comes back into view long after it finished is no event", async () => {
  const { add, look, take } = world();
  const gitlab = add("work");
  await look("pipelines");
  gitlab.later(24 * 60 * MINUTE);
  await look("pipelines");
  gitlab.later(MINUTE);
  gitlab.pipeline({
    finished_at: "2026-12-20T11:00:00.000Z",
    id: 1,
    status: "success",
  });
  await look("pipelines");
  assert.deepEqual(take(), []);
});

test("after an absence a look reads back to where the last one was, and says when that is too far", async () => {
  const { add, look, lookOn, sent, take } = world();
  const gitlab = add("work");
  gitlab.finish(gitlab.pipeline(), "success");
  await look("pipelines");
  const finishSome = (count: number) => {
    gitlab.later(MINUTE);
    for (const _ of range(count)) {
      gitlab.finish(gitlab.pipeline(), "success");
    }
  };
  finishSome(150);
  await lookOn("pipelines");
  assert.equal(take().length, 150);
  assert.ok(sent.some(({ query }) => query?.cursor !== undefined));

  finishSome(350);
  const { looks } = await look("pipelines");
  assert.deepEqual(looks?.[0]?.said, ["beyond_newest"]);
  await lookOn("pipelines");
  assert.equal(take().length, 300);
});

test("without a finish time, as in GitLab 19.3, its last change stands in, once", async () => {
  const { add, look, take } = world();
  const gitlab = add("work");
  const old = gitlab.pipeline();
  delete old.finished_at;
  await look("pipelines");
  gitlab.later(MINUTE);
  old.status = "success";
  old.updated_at = gitlab.at();
  await look("pipelines");
  gitlab.later(MINUTE);
  old.updated_at = gitlab.at();
  await look("pipelines");
  assert.equal(take().length, 1);
});

test("an upgrade from GitLab 19.3 reports no old pipeline again, and one that ran again still", async () => {
  const { add, look, take } = world();
  const gitlab = add("work");
  const old = range(20).map(() => gitlab.pipeline({ status: "failed" }));
  const finished = new Date(Date.parse(gitlab.at()) - 40).toISOString();
  for (const each of old) {
    delete each.finished_at;
  }
  await look("pipelines");
  gitlab.later(24 * 60 * MINUTE);
  for (const each of old) {
    each.finished_at = finished;
  }
  await look("pipelines");
  assert.deepEqual(take(), []);
  gitlab.later(MINUTE);
  const [again] = old;
  assert.ok(again);
  gitlab.finish(again, "success");
  await look("pipelines");
  assert.deepEqual(
    take().map((event) => eventIn(event).pipeline_id),
    [again.id]
  );
});

test("a GitLab without the list says so and is asked again in half an hour", async () => {
  const { add, run } = world({
    instead: () => ({ body: { error: "404 Not Found" }, status: 404 }),
  });
  add("work");
  const failure = await run(Effect.flip(call(pipelineEvents.spec, {})));
  assert.ok(failure._tag === "PollFailed");
  assert.equal(failure.retry_after_ms, 1_800_000);
  assert.match(failure.reason, /19\.3/u);
});

test("an odd pipeline is said and passed over", async () => {
  const { add, look, take } = world({
    instead: ({ path }) =>
      path === "/api/v4/pipelines"
        ? {
            body: [
              { id: 5, project_id: "x", status: "success" },
              {
                finished_at: "2026-12-20T10:00:00.000+00:00",
                id: 6,
                merge_request: { iid: "x" },
                project_id: 42,
                status: "success",
              },
            ],
            headers: { date: "Sun, 20 Dec 2026 10:01:00 GMT" },
            status: 200,
          }
        : undefined,
  });
  add("work");
  const { looks } = await look("pipelines");
  assert.deepEqual(looks?.[0]?.codes, ["unreadable", "starting_point"]);
  assert.deepEqual(take(), []);
});
