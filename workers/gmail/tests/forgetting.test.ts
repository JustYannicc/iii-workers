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

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const at = (ms: number) => new Date(Date.now() + ms).toISOString();
const DRAFT = ok({ id: "r1", message: { id: "m9", threadId: "t9" } });
const SENT = ok({ id: "m9", threadId: "t9" });

const Listed = Schema.Struct({ keys: Schema.Array(Schema.String) });
const asRow = Schema.decodeUnknownSync(
  Schema.Record(Schema.String, Schema.Json)
);

const world = (holding?: (sent: Sent) => Effect.Effect<void>) => {
  const connected = connectAccounts("gmail", "google");
  connected.add("work");
  connected.add("home");
  const harness = gmail(
    ({ path }: Sent) => (path.endsWith("/drafts/send") ? SENT : DRAFT),
    holding === undefined ? { connected } : { connected, holding }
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
  const w = world(({ path }) =>
    path.endsWith("/drafts/send") ? Deferred.await(answered) : Effect.void
  );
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
