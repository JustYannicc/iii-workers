// What the worker keeps about scheduled sends and snoozes goes when the person removes the account,
// and a finished one after keepFinishedDays; nothing goes for an account only renamed, and a mail
// being sent is neither stopped nor sent twice. The worker lives through each test.
import assert from "node:assert/strict";

import type { Sent } from "connect/testing";
import { Deferred, Effect, Schema } from "effect";
import { call, waitFor } from "iii-effect";
import { connectAccounts } from "removed-accounts/testing";
import { test } from "vitest";

import {
  cancelScheduled,
  createScheduled,
  createSnoozed,
  listScheduled,
  listSnoozed,
  onAccountRemoved,
} from "../src/contracts.ts";
import { gmail, ok } from "./harness.ts";
import type { Options } from "./harness.ts";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const at = (ms: number) => new Date(Date.now() + ms).toISOString();
const DRAFT = ok({ id: "r1", message: { id: "m9", threadId: "t9" } });
const SENT = ok({ id: "m9", threadId: "t9" });

const Listed = Schema.Struct({ keys: Schema.Array(Schema.String) });
const asRow = Schema.decodeUnknownSync(
  Schema.Record(Schema.String, Schema.Json)
);

const world = (options: Omit<Options, "connected"> = {}) => {
  const connected = connectAccounts("gmail", "google");
  connected.add("work");
  connected.add("home");
  const harness = gmail(
    ({ path }: Sent) => (path.endsWith("/drafts/send") ? SENT : DRAFT),
    { ...options, connected }
  );
  // Every scope the worker wrote, so a run's history is seen wherever the journal put it.
  const scopes = new Set<string>();
  const { dispose, run } = harness.runtime((scope) => {
    scopes.add(scope);
  });
  const { sent, state } = harness;
  const keysIn = (scope: string) =>
    Schema.decodeUnknownSync(Listed)(
      state("state::list_keys", { scope })?.value
    ).keys;
  const edit = (
    scope: string,
    id: string,
    change: Readonly<Record<string, string>>
  ) => {
    const slot = { key: id, scope };
    const row = asRow(state("state::get", slot)?.value);
    state("state::set", { ...slot, value: { ...row, ...change } });
  };
  return {
    connected,
    dispose,
    /** Takes one field off a row, as a version without it wrote it. */
    drop: (scope: string, id: string, field: string) => {
      const slot = { key: id, scope };
      const { [field]: _, ...rest } = asRow(state("state::get", slot)?.value);
      state("state::set", { ...slot, value: rest });
    },
    /** Makes the run's own record one this version cannot decode. */
    spoilHistoryOf: (id: string) => {
      for (const scope of scopes) {
        const slot = { key: "exec", scope };
        const exec = state("state::get", slot)?.value;
        if (JSON.stringify(exec ?? null).includes(id)) {
          state("state::set", { ...slot, value: { ...asRow(exec), id: 1 } });
        }
      }
    },
    edit,
    /** Every key left in state, as `scope key`. */
    left: () =>
      [...scopes].flatMap((scope) =>
        keysIn(scope).map((key) => `${scope} ${key}`)
      ),
    run,
    /** A send of `account`, begun long enough ago that its creation is over. */
    schedule: async (account: string, ms: number) => {
      const made = await run(
        call(createScheduled, { account, draft_id: "r1", send_at: at(ms) })
      );
      assert.ok(made._tag === "Success");
      edit("gmail.scheduled", made.success.id, { scheduled_at: at(-HOUR) });
      return made.success.id;
    },
    sends: () =>
      sent.filter(({ path }) => path.endsWith("/drafts/send")).length,
    snooze: async (account: string, ms: number) => {
      const made = await run(
        call(createSnoozed, { account, thread_id: "t1", until: at(ms) })
      );
      assert.ok(made._tag === "Success");
      edit("gmail.snoozed", made.success.id, { snoozed_at: at(-HOUR) });
      return made.success.id;
    },
    scheduled: async () => {
      const listed = await run(call(listScheduled, { all: true }));
      assert.ok(listed._tag === "Success");
      return listed.success.scheduled;
    },
    snoozed: async () => {
      const listed = await run(call(listSnoozed, { all: true }));
      assert.ok(listed._tag === "Success");
      return listed.success.snoozed;
    },
    told: async (account: string) => {
      const looked = await run(
        call(onAccountRemoved, {
          input: { account, service: "google", status: "removed" },
        })
      );
      assert.ok(looked._tag === "Success");
      return looked.success;
    },
  };
};

test("removing an account stops its waiting sends and snoozes and leaves nothing of them, the history included", async () => {
  const w = world();
  await w.schedule("work", HOUR);
  await w.snooze("work", HOUR);
  w.connected.remove("work");
  assert.deepEqual(await w.told("work"), {
    forgotten: 1,
    missing: 0,
    waiting: 0,
  });
  assert.deepEqual(w.left(), []);
  assert.equal(w.sends(), 0);
  await w.dispose();
});

test("another account's rows stay, and its send still goes out", async () => {
  const w = world();
  await w.schedule("work", HOUR);
  const mine = await w.schedule("home", 1500);
  w.connected.remove("work");
  await w.told("work");
  await Effect.runPromise(
    waitFor("the other account's send", () => w.sends() === 1)
  );
  const rows = await w.scheduled();
  assert.deepEqual(
    rows.map(({ id }) => id),
    [mine]
  );
  await w.dispose();
});

test("a renamed account keeps its sends and snoozes", async () => {
  const w = world();
  await w.schedule("work", HOUR);
  await w.snooze("work", HOUR);
  w.connected.rename("work", "office");
  await w.told("work");
  const [scheduled, snoozed] = [await w.scheduled(), await w.snoozed()];
  assert.deepEqual(
    [...scheduled, ...snoozed].map(({ status }) => status),
    ["waiting", "waiting"]
  );
  await w.dispose();
});

test("a mail Gmail is being asked to send as its account is removed goes out once, is never called cancelled, and goes afterwards", async () => {
  const answered = Deferred.makeUnsafe<undefined>();
  const w = world({
    holding: ({ path }) =>
      path.endsWith("/drafts/send") ? Deferred.await(answered) : Effect.void,
  });
  await w.schedule("work", 300);
  await Effect.runPromise(waitFor("Gmail to be asked", () => w.sends() === 1));
  w.connected.remove("work");
  assert.deepEqual(await w.told("work"), {
    forgotten: 0,
    missing: 0,
    waiting: 1,
  });
  const [during] = await w.scheduled();
  assert.equal(during?.status, "sending");

  await Effect.runPromise(Deferred.succeed(answered, undefined));
  await Effect.runPromise(
    waitFor(
      "the send to be recorded",
      Effect.promise(async () => {
        const [row] = await w.scheduled();
        return row?.status === "sent";
      })
    )
  );
  const after = await w.told("work");
  assert.equal(after.forgotten, 1);
  assert.deepEqual(w.left(), []);
  assert.equal(w.sends(), 1);
  await w.dispose();
});

test("a finished one goes after keepFinishedDays, and a recent one is listed as before", async () => {
  const w = world();
  const old = await w.schedule("work", HOUR);
  const recent = await w.schedule("work", HOUR);
  const waiting = await w.schedule("work", HOUR);
  await w.run(call(cancelScheduled, { id: old }));
  await w.run(call(cancelScheduled, { id: recent }));
  w.edit("gmail.scheduled", old, { finished_at: at(-31 * DAY) });
  w.edit("gmail.scheduled", recent, { finished_at: at(-29 * DAY) });
  const looked = await w.run(call(onAccountRemoved, {}));
  assert.ok(looked._tag === "Success");
  const rows = await w.scheduled();
  assert.deepEqual(
    rows.map(({ id }) => id).toSorted(),
    [recent, waiting].toSorted()
  );
  await w.dispose();
});

test("before the settings are read nothing old is deleted, since the default may be shorter than what the person chose", async () => {
  const w = world({ settingsUnread: true });
  const old = await w.schedule("work", HOUR);
  await w.run(call(cancelScheduled, { id: old }));
  w.edit("gmail.scheduled", old, { finished_at: at(-100 * DAY) });
  const looked = await w.run(call(onAccountRemoved, {}));
  assert.ok(looked._tag === "Success");
  const rows = await w.scheduled();
  assert.deepEqual(
    rows.map(({ id }) => id),
    [old]
  );
  await w.dispose();
});

/** Gmail holding its answer to the request that puts a conversation back. */
const puttingBack = () => {
  const answered = Deferred.makeUnsafe<undefined>();
  let asked = 0;
  const holding = ({ body, path }: Sent) => {
    const back =
      path.endsWith("/modify") && JSON.stringify(body).includes("UNREAD");
    asked += back ? 1 : 0;
    return back ? Deferred.await(answered) : Effect.void;
  };
  return { answered, asked: () => asked, holding };
};

test("a snooze being put back is not interrupted, however long ago it was due and whether its row says since when", async () => {
  const back = puttingBack();
  const w = world({ holding: back.holding });
  const id = await w.snooze("work", 300);
  await Effect.runPromise(
    waitFor("Gmail to be asked", () => back.asked() === 1)
  );
  // Due long ago, as after days with the worker away, and claimed by a version that noted no time.
  w.edit("gmail.snoozed", id, { until: at(-90 * DAY) });
  w.drop("gmail.snoozed", id, "returning_since");
  w.connected.remove("work");
  const during = await w.told("work");
  assert.deepEqual(during, { forgotten: 0, missing: 0, waiting: 1 });
  const [row] = await w.snoozed();
  assert.equal(row?.status, "returning");
  assert.ok(row.returning_since !== undefined, "its time is noted from now on");

  await Effect.runPromise(Deferred.succeed(back.answered, undefined));
  await Effect.runPromise(
    waitFor(
      "the conversation to be back",
      Effect.promise(async () => {
        const [now] = await w.snoozed();
        return now?.status === "back";
      })
    )
  );
  const after = await w.told("work");
  assert.equal(after.forgotten, 1);
  assert.deepEqual(w.left(), []);
  await w.dispose();
});

test("a failed snooze stays however old it is, and goes with its account", async () => {
  const w = world();
  const id = await w.snooze("work", HOUR);
  w.edit("gmail.snoozed", id, {
    finished_at: at(-100 * DAY),
    status: "failed",
  });
  await w.run(call(onAccountRemoved, {}));
  const kept = await w.snoozed();
  assert.equal(kept.length, 1);
  w.connected.remove("work");
  const gone = await w.told("work");
  assert.equal(gone.forgotten, 1);
  assert.deepEqual(w.left(), []);
  await w.dispose();
});

test("an old row whose history cannot be read holds up neither another old row nor a removed account", async () => {
  const w = world();
  const bad = await w.schedule("home", HOUR);
  const old = await w.schedule("home", HOUR);
  await w.schedule("work", HOUR);
  for (const id of [bad, old]) {
    // oxlint-disable-next-line no-await-in-loop -- one after the other, as a person does
    await w.run(call(cancelScheduled, { id }));
    w.edit("gmail.scheduled", id, { finished_at: at(-40 * DAY) });
  }
  w.spoilHistoryOf(bad);
  w.connected.remove("work");
  const looked = await w.told("work");
  assert.equal(looked.forgotten, 1);
  const rows = await w.scheduled();
  assert.deepEqual(
    rows.map(({ id }) => id),
    [bad]
  );
  await w.dispose();
});
