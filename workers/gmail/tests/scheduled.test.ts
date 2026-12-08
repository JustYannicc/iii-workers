// Scheduled sends on the workflow engine, over iii-effect's in-memory state: the wait, the send,
// and what a send ends as. One worker lives through each test, as a process does.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect } from "effect";
import { call, waitFor } from "iii-effect";
import { stateGet, stateSet } from "iii-effect/state";
import type { Answer, Sent } from "signalbox-connect/testing";

import {
  cancelScheduled,
  createScheduled,
  InvalidTime,
  listScheduled,
  ScheduleNotFound,
} from "../src/contracts.ts";
import type { Scheduled } from "../src/contracts.ts";
import { gmail, ok, refused } from "./harness.ts";

const soon = (ms: number) => new Date(Date.now() + ms).toISOString();

const DRAFT = ok({ id: "r1", message: { id: "m9", threadId: "t9" } });

/** A worker whose drafts/send answers come from `sends`, in order. */
const scheduler = (sends: Answer[]) => {
  let next = 0;
  const harness = gmail((request: Sent) => {
    if (request.path.endsWith("/drafts/send")) {
      next += 1;
      return sends[next - 1] ?? refused(500, "no more answers");
    }
    return DRAFT;
  });
  return { ...harness, ...harness.runtime() };
};

const settled = async (
  run: ReturnType<typeof scheduler>["run"],
  id: string
): Promise<Scheduled> => {
  let row: Scheduled | undefined;
  await Effect.runPromise(
    waitFor(
      `scheduled send ${id} to finish`,
      Effect.promise(
        async () => await run(call(listScheduled, { all: true }))
      ).pipe(
        Effect.map((result) => {
          row =
            result._tag === "Success"
              ? result.success.scheduled.find((each) => each.id === id)
              : undefined;
          return (
            row !== undefined &&
            row.status !== "waiting" &&
            row.status !== "sending"
          );
        })
      )
    )
  );
  assert.ok(row !== undefined);
  return row;
};

await test("a draft scheduled for soon is sent at its time and listed as sent", async () => {
  const { dispose, run, sent } = scheduler([
    ok({ id: "m9", labelIds: ["SENT"], threadId: "t9" }),
  ]);
  const created = await run(
    call(createScheduled, {
      account: "work",
      draft_id: "r1",
      send_at: soon(300),
    })
  );
  assert.ok(created._tag === "Success");
  assert.equal(created.success.status, "waiting");
  assert.equal(
    sent.some((each) => each.path.endsWith("/drafts/send")),
    false,
    "nothing is sent before the time"
  );
  const row = await settled(run, created.success.id);
  assert.equal(row.status, "sent");
  assert.equal(row.message_id, "m9");
  const send = sent.find((each) => each.path.endsWith("/drafts/send"));
  assert.deepEqual(send?.body, { id: "r1" });
  assert.equal(send?.account, "work");
  const open = await run(call(listScheduled, {}));
  assert.ok(open._tag === "Success");
  assert.deepEqual(
    open.success.scheduled,
    [],
    "a sent one is listed only with all"
  );
  await dispose();
});

await test("a draft sent or deleted by hand first ends the run quietly as gone", async () => {
  const { dispose, run } = scheduler([
    refused(404, "Requested entity was not found."),
  ]);
  const created = await run(
    call(createScheduled, {
      account: "work",
      draft_id: "r1",
      send_at: soon(100),
    })
  );
  assert.ok(created._tag === "Success");
  const row = await settled(run, created.success.id);
  assert.equal(row.status, "gone");
  await dispose();
});

await test("any other refusal leaves it listed as failed with Gmail's status", async () => {
  const { dispose, run } = scheduler([refused(400, "Invalid To header")]);
  const created = await run(
    call(createScheduled, {
      account: "work",
      draft_id: "r1",
      send_at: soon(100),
    })
  );
  assert.ok(created._tag === "Success");
  const row = await settled(run, created.success.id);
  assert.equal(row.status, "failed");
  assert.equal(row.gmail_status, 400);
  assert.equal(row.failure, "ServiceRefused");
  const open = await run(call(listScheduled, { account: "work" }));
  assert.ok(open._tag === "Success");
  assert.deepEqual(
    open.success.scheduled.map((each) => each.id),
    [created.success.id]
  );
  await dispose();
});

await test("a lost answer is asked again, and a 404 after it means the draft went out", async () => {
  const { dispose, run, sent } = scheduler([
    ok({ unexpected: true }),
    refused(404, "Requested entity was not found."),
  ]);
  const created = await run(
    call(createScheduled, {
      account: "work",
      draft_id: "r1",
      send_at: soon(100),
    })
  );
  assert.ok(created._tag === "Success");
  const row = await settled(run, created.success.id);
  assert.equal(row.status, "sent");
  assert.equal(
    sent.filter((each) => each.path.endsWith("/drafts/send")).length,
    2
  );
  await dispose();
});

await test("a message composed here becomes a draft first, then waits", async () => {
  const { dispose, run, sent } = scheduler([]);
  const created = await run(
    call(createScheduled, {
      account: "work",
      body: "Happy holidays",
      send_at: soon(3_600_000),
      subject: "Hi",
      to: ["ada@example.com"],
    })
  );
  assert.ok(created._tag === "Success");
  assert.equal(created.success.draft_id, "r1");
  assert.equal(sent[0]?.path, "/gmail/v1/users/me/drafts");
  const cancelled = await run(
    call(cancelScheduled, { id: created.success.id })
  );
  assert.ok(cancelled._tag === "Success");
  assert.equal(cancelled.success.status, "cancelled");
  const open = await run(call(listScheduled, {}));
  assert.ok(open._tag === "Success");
  assert.deepEqual(open.success.scheduled, []);
  await dispose();
});

await test("a cancelled send is not sent at its time", async () => {
  const { dispose, run, sent } = scheduler([ok({ id: "m9", threadId: "t9" })]);
  const created = await run(
    call(createScheduled, {
      account: "work",
      draft_id: "r1",
      send_at: soon(400),
    })
  );
  assert.ok(created._tag === "Success");
  await run(call(cancelScheduled, { id: created.success.id }));
  // Past the time, and past a sweep's worth of slack.
  await Effect.runPromise(Effect.sleep("1 second"));
  assert.equal(
    sent.some((each) => each.path.endsWith("/drafts/send")),
    false
  );
  await dispose();
});

await test("a time without its offset, a draft that is gone, and an unknown id are refused", async () => {
  const { dispose, run } = gmail((request) =>
    request.path.endsWith("/drafts/gone") ? refused(404, "Not Found") : DRAFT
  ).runtime();
  const local = await run(
    call(createScheduled, {
      account: "work",
      draft_id: "r1",
      send_at: "2026-12-24T08:00:00",
    })
  );
  assert.ok(local._tag === "Failure" && local.failure instanceof InvalidTime);
  const gone = await run(
    call(createScheduled, {
      account: "work",
      draft_id: "gone",
      send_at: soon(1000),
    })
  );
  assert.ok(gone._tag === "Failure" && gone.failure._tag === "DraftNotFound");
  const unknown = await run(call(cancelScheduled, { id: "nope" }));
  assert.ok(
    unknown._tag === "Failure" && unknown.failure instanceof ScheduleNotFound
  );
  await dispose();
});

const SCOPE = "gmail.scheduled";

/** Change a row under the worker's feet, as another process or an earlier run would have. */
const edit = async (
  run: ReturnType<typeof scheduler>["run"],
  id: string,
  change: Record<string, unknown>
) =>
  await run(
    call(stateGet, { key: id, scope: SCOPE }).pipe(
      Effect.flatMap((row) =>
        call(stateSet, {
          key: id,
          scope: SCOPE,
          value: {
            ...(typeof row === "object" && row !== null ? row : {}),
            ...change,
          },
        })
      )
    )
  );

await test("a run replayed after a crash mid-send counts Gmail's 404 as sent, not gone", async () => {
  const { dispose, run } = scheduler([
    refused(404, "Requested entity was not found."),
  ]);
  const created = await run(
    call(createScheduled, {
      account: "work",
      draft_id: "r1",
      send_at: soon(300),
    })
  );
  assert.ok(created._tag === "Success");
  // An earlier run asked Gmail once and died before it could record the answer.
  await edit(run, created.success.id, { send_attempts: 1 });
  const row = await settled(run, created.success.id);
  assert.equal(row.status, "sent");
  assert.equal(row.send_attempts, 2);
  await dispose();
});

await test("a cancel that comes once the send has begun stops nothing and says so", async () => {
  const { dispose, run, sent } = scheduler([ok({ id: "m9", threadId: "t9" })]);
  const created = await run(
    call(createScheduled, {
      account: "work",
      draft_id: "r1",
      send_at: soon(300),
    })
  );
  assert.ok(created._tag === "Success");
  await edit(run, created.success.id, { status: "sending" });
  const cancelled = await run(
    call(cancelScheduled, { id: created.success.id })
  );
  assert.ok(cancelled._tag === "Success");
  assert.equal(cancelled.success.status, "sending");
  const row = await settled(run, created.success.id);
  assert.equal(row.status, "sent");
  assert.equal(
    sent.filter((each) => each.path.endsWith("/drafts/send")).length,
    1
  );
  await dispose();
});

await test("a failed send can be dismissed, and leaves the open list", async () => {
  const { dispose, run } = scheduler([refused(400, "Invalid To header")]);
  const created = await run(
    call(createScheduled, {
      account: "work",
      draft_id: "r1",
      send_at: soon(100),
    })
  );
  assert.ok(created._tag === "Success");
  await settled(run, created.success.id);
  const dismissed = await run(
    call(cancelScheduled, { id: created.success.id })
  );
  assert.ok(dismissed._tag === "Success");
  assert.equal(dismissed.success.status, "cancelled");
  const open = await run(call(listScheduled, {}));
  assert.ok(open._tag === "Success");
  assert.deepEqual(open.success.scheduled, []);
  await dispose();
});

await test("a send left sending ten minutes after it began may be dismissed; a fresh one may not", async () => {
  const { dispose, run } = scheduler([]);
  const created = await run(
    call(createScheduled, {
      account: "work",
      draft_id: "r1",
      send_at: soon(3_600_000),
    })
  );
  assert.ok(created._tag === "Success");
  const { id } = created.success;
  await edit(run, id, {
    sending_since: new Date().toISOString(),
    status: "sending",
  });
  const fresh = await run(call(cancelScheduled, { id }));
  assert.ok(fresh._tag === "Success");
  assert.equal(fresh.success.status, "sending");
  await edit(run, id, {
    sending_since: new Date(Date.now() - 11 * 60 * 1000).toISOString(),
  });
  const stale = await run(call(cancelScheduled, { id }));
  assert.ok(stale._tag === "Success");
  assert.equal(stale.success.status, "cancelled");
  await dispose();
});
