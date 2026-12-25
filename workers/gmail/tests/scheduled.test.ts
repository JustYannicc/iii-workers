// Scheduled sends on the workflow engine, over iii-effect's in-memory state: the wait, the send,
// and what a send ends as. One worker lives through each test, as a process does.
import assert from "node:assert/strict";

import type { Answer, Sent } from "connect/testing";
import { Effect, Layer } from "effect";
import { call, memoryState, testLayer, waitFor } from "iii-effect";
import { withJournalScopes } from "iii-effect-workflow/testing";
import { test } from "vitest";

import {
  cancelScheduled,
  createScheduled,
  listScheduled,
  NotWhatWasApproved,
  ScheduleNotFound,
} from "../src/contracts.ts";
import type { Scheduled } from "../src/contracts.ts";
import { rowsIn, scheduleJournal } from "../src/rows.ts";
import { Scheduled as ScheduledRow } from "../src/scheduled-contracts.ts";
import { DRAFT, draftOf, SENDABLE } from "./drafts-there.ts";
import { once } from "./gate.ts";
import { gmail, ok, refused } from "./harness.ts";

const soon = (ms: number) => new Date(Date.now() + ms).toISOString();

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

const SCOPE = "gmail.scheduled";

/** Change a row under the worker's feet, as another process or an earlier run would have. */
const edit = (
  state: ReturnType<typeof scheduler>["state"],
  id: string,
  change: Record<string, unknown>
) => {
  const slot = { key: id, scope: SCOPE };
  const row = state("state::get", slot)?.value;
  assert.ok(typeof row === "object" && row !== null);
  state("state::set", { ...slot, value: { ...row, ...change } });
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

/** Waits until the person was told of a send that did not go out. */
const noticed = async (
  run: ReturnType<typeof scheduler>["run"],
  id: string
) => {
  await Effect.runPromise(
    waitFor(
      `the notice of ${id}`,
      Effect.promise(
        async () => await run(call(listScheduled, { all: true }))
      ).pipe(
        Effect.map(
          (result) =>
            result._tag === "Success" &&
            result.success.scheduled.some(
              (each) => each.id === id && each.person_told === true
            )
        )
      )
    )
  );
};

test("a draft scheduled for soon is sent at its time and listed as sent", async () => {
  const { dispose, run, sent } = scheduler([
    ok({ id: "m9", labelIds: ["SENT"], threadId: "t9" }),
  ]);
  const created = await run(
    once(createScheduled, {
      ...SENDABLE,
      account: "work",
      id: "r1",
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

test("a draft sent or deleted by hand first ends the run quietly as gone", async () => {
  const { dispose, run } = scheduler([
    refused(404, "Requested entity was not found."),
  ]);
  const created = await run(
    once(createScheduled, {
      ...SENDABLE,
      account: "work",
      id: "r1",
      send_at: soon(100),
    })
  );
  assert.ok(created._tag === "Success");
  const row = await settled(run, created.success.id);
  assert.equal(row.status, "gone");
  await dispose();
});

test("any other refusal leaves it listed as failed with Gmail's status", async () => {
  const { dispose, run, told } = scheduler([refused(400, "Invalid To header")]);
  const created = await run(
    once(createScheduled, {
      ...SENDABLE,
      account: "work",
      id: "r1",
      send_at: soon(100),
    })
  );
  assert.ok(created._tag === "Success");
  const row = await settled(run, created.success.id);
  assert.equal(row.status, "failed");
  assert.equal(row.gmail_status, 400);
  assert.equal(row.failure, "ServiceRefused");
  await noticed(run, row.id);
  assert.deepEqual(
    told.map(({ title }) => title),
    ["A scheduled mail was not sent"]
  );
  assert.match(told[0]?.details ?? "", /because Gmail refused it/u);
  const open = await run(call(listScheduled, { account: "work" }));
  assert.ok(open._tag === "Success");
  assert.deepEqual(
    open.success.scheduled.map((each) => each.id),
    [created.success.id]
  );
  await dispose();
});

/** A worker whose draft can be replaced, as the person or another call would. */
const editable = () => {
  let message = "m9";
  const harness = gmail((request: Sent) =>
    request.path.endsWith("/drafts/send")
      ? ok({ id: "m10", threadId: "t9" })
      : ok(draftOf({ message }))
  );
  return {
    ...harness,
    ...harness.runtime(),
    replace: () => {
      message = "m11";
    },
  };
};

test("a draft changed after the approval is not sent, and the send says so", async () => {
  const { dispose, replace, run, sent, told } = editable();
  const created = await run(
    once(createScheduled, {
      ...SENDABLE,
      account: "work",
      id: "r1",
      send_at: soon(300),
    })
  );
  assert.ok(created._tag === "Success", JSON.stringify(created));
  assert.equal(created.success.draft_message_id, "m9");
  replace();
  const row = await settled(run, created.success.id);
  assert.equal(row.status, "changed");
  await noticed(run, row.id);
  assert.equal(told.length, 1);
  assert.match(
    told[0]?.details ?? "",
    /because its draft changed after you approved it/u
  );
  assert.doesNotMatch(JSON.stringify(told), /example|Hi|holidays/u);
  assert.equal(
    sent.some((each) => each.path.endsWith("/drafts/send")),
    false
  );
  const open = await run(call(listScheduled, {}));
  assert.ok(open._tag === "Success");
  assert.equal(open.success.scheduled.length, 1);
  const dismissed = await run(call(cancelScheduled, { id: row.id }));
  assert.ok(dismissed._tag === "Success");
  assert.equal(dismissed.success.status, "cancelled");
  await dispose();
});

test("a draft that is not as the person read it is not scheduled", async () => {
  const { dispose, run, sent } = editable();
  const created = await run(
    once(createScheduled, {
      ...SENDABLE,
      account: "work",
      id: "r1",
      send_at: soon(300),
      to: ["cy@example.com"],
    })
  );
  assert.ok(
    created._tag === "Failure" && created.failure instanceof NotWhatWasApproved
  );
  assert.equal(sent.length, 1);
  await dispose();
});

test("a send scheduled before the worker kept the draft's message does not go out", async () => {
  const { dispose, run, sent, state, told } = editable();
  const created = await run(
    once(createScheduled, {
      ...SENDABLE,
      account: "work",
      id: "r1",
      send_at: soon(400),
    })
  );
  assert.ok(created._tag === "Success");
  edit(state, created.success.id, { draft_message_id: undefined });
  const row = await settled(run, created.success.id);
  assert.equal(row.status, "changed");
  await noticed(run, row.id);
  assert.equal(told.length, 1);
  assert.match(
    told[0]?.details ?? "",
    /because it was scheduled before an update/u
  );
  assert.doesNotMatch(JSON.stringify(told), /example|Hi|holidays/u);
  assert.equal(
    sent.filter((each) => each.path.endsWith("/drafts/send")).length,
    0
  );
  await dispose();
});

test("a cancelled send is not sent at its time", async () => {
  const { dispose, run, sent } = scheduler([ok({ id: "m9", threadId: "t9" })]);
  const created = await run(
    once(createScheduled, {
      ...SENDABLE,
      account: "work",
      id: "r1",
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

test("a draft that is gone and an unknown id are refused", async () => {
  const { dispose, run } = gmail((request) =>
    request.path.endsWith("/drafts/gone") ? refused(404, "Not Found") : DRAFT
  ).runtime();
  const gone = await run(
    once(createScheduled, {
      ...SENDABLE,
      account: "work",
      id: "gone",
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

test("scheduled row calls share the claim for the worker lifetime", async () => {
  const state = withJournalScopes(memoryState());
  let claims = 0;
  const rows = rowsIn(SCOPE, ScheduledRow);
  const worker = testLayer({
    name: "gmail",
    state: (id, payload) => {
      if (id === "state::claim-namespace") {
        claims += 1;
      }
      return state(id, payload);
    },
  });
  await Effect.runPromise(
    rows
      .get("absent")
      .pipe(
        Effect.andThen(rows.list({ open: () => true })),
        Effect.provide(scheduleJournal.pipe(Layer.provide(worker)))
      )
  );
  assert.equal(claims, 1);
});

test("a cancel that comes once the send has begun stops nothing and says so", async () => {
  const { dispose, run, sent, state } = scheduler([
    ok({ id: "m9", threadId: "t9" }),
  ]);
  const created = await run(
    once(createScheduled, {
      ...SENDABLE,
      account: "work",
      id: "r1",
      send_at: soon(300),
    })
  );
  assert.ok(created._tag === "Success");
  edit(state, created.success.id, { status: "sending" });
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

test("a failed send can be dismissed, and leaves the open list with its notice", async () => {
  const { dispose, run, takenBack } = scheduler([
    refused(400, "Invalid To header"),
  ]);
  const created = await run(
    once(createScheduled, {
      ...SENDABLE,
      account: "work",
      id: "r1",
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
  assert.ok(takenBack.includes(`scheduled/${created.success.id}`));
  await dispose();
});

test("a send left sending ten minutes after it began may be dismissed; a fresh one may not", async () => {
  const { dispose, run, state } = scheduler([]);
  const created = await run(
    once(createScheduled, {
      ...SENDABLE,
      account: "work",
      id: "r1",
      send_at: soon(3_600_000),
    })
  );
  assert.ok(created._tag === "Success");
  const { id } = created.success;
  edit(state, id, {
    sending_since: new Date().toISOString(),
    status: "sending",
  });
  const fresh = await run(call(cancelScheduled, { id }));
  assert.ok(fresh._tag === "Success");
  assert.equal(fresh.success.status, "sending");
  edit(state, id, {
    sending_since: new Date(Date.now() - 11 * 60 * 1000).toISOString(),
  });
  const stale = await run(call(cancelScheduled, { id }));
  assert.ok(stale._tag === "Success");
  assert.equal(stale.success.status, "cancelled");
  await dispose();
});

test("a look at the draft that failed is no try: a draft deleted after it is gone, not sent", async () => {
  let looks = 0;
  const harness = gmail((request: Sent) => {
    if (request.query?.format !== "minimal") {
      return DRAFT;
    }
    looks += 1;
    return refused(looks === 1 ? 503 : 404, "Backend Error");
  });
  const { dispose, run } = harness.runtime();
  const created = await run(
    once(createScheduled, {
      ...SENDABLE,
      account: "work",
      id: "r1",
      send_at: soon(100),
    })
  );
  assert.ok(created._tag === "Success", JSON.stringify(created));
  const row = await settled(run, created.success.id);
  assert.equal(row.status, "gone");
  assert.equal(row.send_attempts, undefined);
  assert.deepEqual(harness.told, []);
  await dispose();
});
