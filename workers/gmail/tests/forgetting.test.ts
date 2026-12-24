// What the worker keeps about scheduled sends and snoozes goes when the person removes the account,
// and a finished one after keepFinishedDays; nothing goes for an account only renamed, and a mail
// being sent is neither stopped nor sent twice. The worker lives through each test.
import assert from "node:assert/strict";

import { NotConnect } from "connect/removal-costs";
import type { Sent } from "connect/testing";
import { Deferred, Effect, Schema } from "effect";
import { call, waitFor } from "iii-effect";
import { ownerOf } from "removed-accounts";
import { connectAccounts } from "removed-accounts/testing";
import { test } from "vitest";

import {
  AccountChanged,
  accountRemovalCosts,
  cancelScheduled,
  cancelSnoozed,
  createScheduled,
  createSnoozed,
  listScheduled,
  listSnoozed,
  messageChanged,
  messageReceived,
  onAccountRemoved,
} from "../src/contracts.ts";
import { service } from "../src/service.ts";
import { gmail, ok, refused } from "./harness.ts";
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

const isPutBack = ({ body, path }: Sent) =>
  path.endsWith("/modify") && JSON.stringify(body).includes("UNREAD");

interface WorldOptions extends Omit<Options, "connected"> {
  /** Gmail's answer to a request; none given, it takes it. */
  readonly answer?: (sent: Sent) => ReturnType<typeof ok> | undefined;
}

/** One of the two records changes() keeps for a mailbox: its cursor, or what is due behind it. */
interface WatchRecord {
  readonly cursor?: string;
  readonly cursor_version?: number;
  readonly owner?: ReturnType<typeof ownerOf>;
  readonly version: number;
}

const world = ({ answer, ...options }: WorldOptions = {}) => {
  const connected = connectAccounts("gmail", "google");
  const work = connected.add("work");
  const home = connected.add("home");
  const harness = gmail(
    (request: Sent) =>
      answer?.(request) ??
      (request.path.endsWith("/drafts/send") ? SENT : DRAFT),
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
    work,
    dispose,
    /** Takes one field off a row, as a version without it wrote it. */
    drop: (scope: string, id: string, field: string) => {
      const slot = { key: id, scope };
      const { [field]: _, ...rest } = asRow(state("state::get", slot)?.value);
      state("state::set", { ...slot, value: rest });
    },
    /** Whether the run of a row has ended, answering this. */
    ranTo: (id: string, end: string) =>
      [...scopes].some((scope) => {
        const exec = JSON.stringify(
          state("state::get", { key: "exec", scope })?.value ?? null
        );
        return exec.includes(id) && exec.includes(`"${end}"`);
      }),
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
    home,
    /** A record of what a mailbox is watched with, as changes() keeps it. */
    keep: (key: string, value: WatchRecord) => {
      state("state::set", { key, scope: "changes", value });
    },
    watches: () => keysIn("changes"),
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
    /** How often Gmail was asked to put a conversation back. */
    putBacks: () => sent.filter(isPutBack).length,
    /** What the lists show without being asked for all. */
    open: async () => {
      const listed = await run(call(listSnoozed, {}));
      assert.ok(listed._tag === "Success");
      return listed.success.snoozed;
    },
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

test("how far a removed account's mail was read goes too, for both events, and the other account's stays", async () => {
  const w = world();
  for (const [name, owner] of Object.entries({ home: w.home, work: w.work })) {
    for (const event of [messageReceived.id, messageChanged.id]) {
      w.keep(`${event}/${name}`, {
        cursor: "where it was read to",
        owner: ownerOf(owner),
        version: 1,
      });
      w.keep(`${event}/${name}#due`, { cursor_version: 1, version: 1 });
    }
  }
  w.connected.remove("work");
  assert.deepEqual(await w.told("work"), {
    forgotten: 1,
    missing: 0,
    waiting: 0,
  });
  assert.deepEqual(
    w.watches().toSorted(),
    [messageChanged.id, messageReceived.id].flatMap((event) => [
      `${event}/home`,
      `${event}/home#due`,
    ])
  );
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
  const holding = (sent: Sent) => {
    const back = isPutBack(sent);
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
  // Even past its ten minutes: its run is still under way.
  w.edit("gmail.snoozed", id, { returning_since: at(-HOUR) });
  await w.told("work");
  const [still] = await w.snoozed();
  assert.equal(still?.status, "returning");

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

/** A row once it says how it ended. */
const ended = async <A extends { readonly status: string }>(
  read: () => Promise<readonly A[]>
) => {
  let row: A | undefined;
  await Effect.runPromise(
    waitFor(
      "the row to end",
      Effect.promise(async () => {
        [row] = await read();
        return row !== undefined && !row.status.endsWith("ing");
      })
    )
  );
  assert.ok(row !== undefined);
  return row;
};

test("an account signed in under a removed one's name sends nothing that one had planned, and puts nothing back", async () => {
  const w = world();
  await w.schedule("work", 600);
  await w.snooze("work", 600);
  // The removal is missed, and the name is another account's before either is due.
  w.connected.remove("work");
  w.connected.add("work");
  const [mail, snooze] = [await ended(w.scheduled), await ended(w.snoozed)];
  assert.equal(mail.status, "failed");
  assert.equal(mail.failure, "AccountChanged");
  assert.equal(mail.send_attempts, undefined);
  assert.equal(snooze.status, "failed");
  assert.equal(snooze.failure, "AccountChanged");
  assert.equal(w.sends(), 0);
  assert.equal(w.putBacks(), 0);

  const cancelled = await w.run(call(cancelSnoozed, { id: snooze.id }));
  assert.ok(cancelled._tag === "Failure");
  assert.ok(cancelled.failure instanceof AccountChanged);
  assert.equal(w.putBacks(), 0);
  const open = await w.open();
  assert.deepEqual(
    open.map(({ status }) => status),
    ["failed"]
  );
  await w.dispose();
});

/** A mail and a snooze that come due while connect cannot say whose the account is. */
const dueInSilence = async (
  silence: (
    connected: ReturnType<typeof world>["connected"],
    on: boolean
  ) => void
) => {
  const w = world();
  await w.schedule("work", 300);
  await w.snooze("work", 300);
  silence(w.connected, true);
  await Effect.runPromise(Effect.sleep("1 second"));
  assert.equal(w.sends() + w.putBacks(), 0);
  silence(w.connected, false);
  const [mail, snooze] = [await ended(w.scheduled), await ended(w.snoozed)];
  assert.equal(mail.status, "sent");
  assert.equal(mail.send_attempts, 1, "only a try that reached Gmail counts");
  assert.equal(snooze.status, "back");
  assert.equal(w.sends(), 1);
  assert.equal(w.putBacks(), 1);
  await w.dispose();
};

test("connect not answering when a mail and a snooze are due is no other account: they go on once connect is back", async () => {
  await dueInSilence((connected, on) => {
    connected.setAway(on);
  });
});

test("connect not knowing Gmail yet when they are due, as after its restart, is asked again too", async () => {
  await dueInSilence((connected, on) => {
    connected.setRegistered(!on);
  });
});

test("a mail planned before a rename fails when it is due, whoever has the old name since", async () => {
  const w = world();
  await w.schedule("work", 600);
  w.connected.rename("work", "office");
  const alone = await ended(w.scheduled);
  assert.equal(alone.status, "failed");
  assert.equal(alone.failure, "AccountNotFound");
  await w.dispose();

  const taken = world();
  await taken.schedule("work", 600);
  taken.connected.rename("work", "office");
  taken.connected.add("work");
  const row = await ended(taken.scheduled);
  assert.equal(row.failure, "AccountChanged");
  assert.equal(w.sends() + taken.sends(), 0);
  await taken.dispose();
});

test("a cancel Gmail refuses leaves the snooze listed as failed, to be cancelled again", async () => {
  let refusing = true;
  const w = world({
    answer: (sent) =>
      refusing && isPutBack(sent) ? refused(403, "Gmail is off") : undefined,
  });
  const id = await w.snooze("work", HOUR);
  const first = await w.run(call(cancelSnoozed, { id }));
  assert.ok(first._tag === "Failure");
  assert.equal(first.failure._tag, "ServiceRefused");
  const [listed] = await w.open();
  assert.equal(listed?.status, "failed");
  assert.equal(listed.gmail_status, 403);
  assert.ok(listed.finished_at !== undefined);

  refusing = false;
  const again = await w.run(call(cancelSnoozed, { id }));
  assert.ok(again._tag === "Success");
  assert.equal(again.success.status, "cancelled");
  assert.equal(again.success.failure, undefined);
  assert.deepEqual(await w.open(), []);
  await w.dispose();
});

test("a snooze stuck while it was put back is listed as failed after ten minutes, and never expires", async () => {
  const w = world();
  const id = await w.snooze("work", HOUR);
  const look = async () => {
    const looked = await w.run(call(onAccountRemoved, {}));
    assert.ok(looked._tag === "Success");
  };
  // From a version that noted no time: its ten minutes begin now.
  w.edit("gmail.snoozed", id, { status: "returning" });
  await look();
  const [noted] = await w.snoozed();
  assert.equal(noted?.status, "returning");
  assert.ok(noted.returning_since !== undefined);

  w.edit("gmail.snoozed", id, { returning_since: at(-90 * DAY) });
  await look();
  await look();
  const [listed] = await w.open();
  assert.equal(listed?.status, "failed");
  assert.equal(listed.failure, "OutcomeUnknown");
  w.edit("gmail.snoozed", id, { finished_at: at(-90 * DAY) });
  await look();
  const cancelled = await w.run(call(cancelSnoozed, { id }));
  assert.ok(cancelled._tag === "Success");
  assert.equal(cancelled.success.status, "cancelled");
  assert.equal(w.putBacks(), 1);
  await w.dispose();
});

test("a failed snooze being put back by a cancel is not deleted with its account in the middle of it", async () => {
  const back = puttingBack();
  const w = world({ holding: back.holding });
  const id = await w.snooze("work", HOUR);
  w.edit("gmail.snoozed", id, { finished_at: at(-HOUR), status: "failed" });
  const cancelling = w.run(call(cancelSnoozed, { id }));
  await Effect.runPromise(
    waitFor("Gmail to be asked", () => back.asked() === 1)
  );
  w.connected.remove("work");
  assert.deepEqual(await w.told("work"), {
    forgotten: 0,
    missing: 0,
    waiting: 1,
  });
  const [during] = await w.snoozed();
  assert.equal(during?.status, "returning");
  assert.equal(during.finished_at, undefined);
  await Effect.runPromise(Deferred.succeed(back.answered, undefined));
  const cancelled = await cancelling;
  assert.ok(cancelled._tag === "Success");
  assert.equal(cancelled.success.status, "cancelled");
  await w.dispose();
});

test("a snooze whose conversation Gmail no longer has can be dismissed", async () => {
  const w = world({
    answer: (sent) =>
      isPutBack(sent)
        ? refused(404, "Requested entity was not found.")
        : undefined,
  });
  const id = await w.snooze("work", 300);
  const failed = await ended(w.snoozed);
  assert.equal(failed.status, "failed");
  assert.equal(failed.gmail_status, 404);
  const cancelled = await w.run(call(cancelSnoozed, { id }));
  assert.ok(cancelled._tag === "Success");
  assert.equal(cancelled.success.status, "cancelled");
  assert.equal(cancelled.success.gmail_status, undefined);
  assert.deepEqual(await w.open(), []);
  await w.dispose();
});

test("a run that wakes just after a cancel claimed its snooze leaves it to the cancel", async () => {
  const w = world();
  const id = await w.snooze("work", 600);
  // The cancel's claim is made, and it has not stopped the run yet.
  w.edit("gmail.snoozed", id, { returning_by: "cancel", status: "returning" });
  await Effect.runPromise(
    waitFor("the run to end", () => w.ranTo(id, "cancelled"))
  );
  assert.equal(w.putBacks(), 0);
  const [row] = await w.snoozed();
  assert.equal(row?.status, "returning");
  await w.dispose();
});

test("a run that finds its own earlier claim goes on, one from before claims were signed included", async () => {
  const w = world();
  const signed = await w.snooze("work", 600);
  const unsigned = await w.snooze("work", 600);
  w.edit("gmail.snoozed", signed, { returning_by: "run", status: "returning" });
  w.edit("gmail.snoozed", unsigned, { status: "returning" });
  await Effect.runPromise(
    waitFor(
      "both to be back",
      () => w.ranTo(signed, "back") && w.ranTo(unsigned, "back")
    )
  );
  assert.equal(w.putBacks(), 2);
  await w.dispose();
});

test("connect is told what removing an account would stop, only what waits and only that account's; nobody else is", async () => {
  const w = world({ caller: "connect" });
  await w.schedule("work", HOUR);
  await w.schedule("work", 2 * HOUR);
  const done = await w.schedule("work", HOUR);
  await w.run(call(cancelScheduled, { id: done }));
  await w.schedule("home", HOUR);
  await w.snooze("work", HOUR);
  // Failed, and stuck with a time and without one: none says the conversation is back.
  for (const change of [
    { status: "failed" },
    { returning_since: at(-HOUR), status: "returning" },
    { status: "returning" },
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- one after the other, as a person does
    w.edit("gmail.snoozed", await w.snooze("work", HOUR), change);
  }
  // Being put back right now, and another account's.
  w.edit("gmail.snoozed", await w.snooze("work", HOUR), {
    returning_since: at(0),
    status: "returning",
  });
  w.edit("gmail.snoozed", await w.snooze("home", HOUR), { status: "failed" });
  const { account_id, connected_at } = w.work;
  const about = { account_id, connected_at };
  const costs = await w.run(call(accountRemovalCosts, about));
  assert.ok(costs._tag === "Success");
  const { counts } = costs.success;
  assert.deepEqual(counts, { conversations: 1, mails: 2, not_put_back: 3 });
  assert.deepEqual(
    service.service.removal_costs?.map(({ id }) => id).toSorted(),
    Object.keys(counts).toSorted(),
    "the description has words for every kind counted"
  );
  const rows = await w.scheduled();
  assert.equal(rows.length, 4, "asking changes nothing");
  await w.dispose();

  const other = world({ caller: "harness" });
  const denied = await other.run(call(accountRemovalCosts, about));
  assert.ok(denied._tag === "Failure");
  assert.ok(denied.failure instanceof NotConnect);
  await other.dispose();
});

/** What connect asks about the account "work" with. */
const aboutWork = ({ work }: ReturnType<typeof world>) => ({
  account_id: work.account_id,
  connected_at: work.connected_at,
});

test("an old failed snooze that does not say whose it is hides nothing, since no removal ends it", async () => {
  const w = world({ caller: "connect" });
  const old = await w.snooze("home", HOUR);
  const stuck = await w.snooze("home", HOUR);
  w.edit("gmail.snoozed", old, { status: "failed" });
  w.edit("gmail.snoozed", stuck, { status: "returning" });
  w.drop("gmail.snoozed", old, "owner");
  w.drop("gmail.snoozed", stuck, "owner");
  w.edit("gmail.snoozed", await w.snooze("work", HOUR), { status: "failed" });
  const costs = await w.run(call(accountRemovalCosts, aboutWork(w)));
  assert.ok(costs._tag === "Success");
  assert.deepEqual(costs.success.counts, {
    conversations: 0,
    mails: 0,
    not_put_back: 1,
  });
  await w.dispose();
});

test("an account whose id connect had to make again is known by when it was connected", async () => {
  const w = world({ caller: "connect" });
  await w.schedule("work", HOUR);
  const costs = await w.run(
    call(accountRemovalCosts, {
      ...aboutWork(w),
      account_id: "00000000-0000-4000-8000-00000000ffff",
    })
  );
  assert.ok(costs._tag === "Success");
  assert.equal(costs.success.counts.mails, 1);
  await w.dispose();
});

test("a kind with a row that does not say whose it is is not counted, and the others are", async () => {
  const w = world({ caller: "connect" });
  const mail = await w.schedule("home", HOUR);
  await w.schedule("work", HOUR);
  await w.snooze("work", HOUR);
  w.drop("gmail.scheduled", mail, "owner");
  const costs = await w.run(call(accountRemovalCosts, aboutWork(w)));
  assert.ok(costs._tag === "Success");
  assert.deepEqual(costs.success.counts, { conversations: 1, not_put_back: 0 });
  // Once it is over it ends with no account, and hides nothing.
  w.edit("gmail.scheduled", mail, { status: "sent" });
  const after = await w.run(call(accountRemovalCosts, aboutWork(w)));
  assert.ok(after._tag === "Success");
  assert.equal(after.success.counts.mails, 1);
  await w.dispose();
});
