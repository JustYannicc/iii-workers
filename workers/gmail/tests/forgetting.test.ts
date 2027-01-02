// What the worker keeps about scheduled sends and snoozes goes when the person removes the account,
// and a finished one after keepFinishedDays; nothing goes for an account only renamed, and a mail
// being sent is neither stopped nor sent twice. The worker lives through each test.
import assert from "node:assert/strict";

import { getAccount, request as askService } from "connect/contracts";
import { NotConnect } from "connect/removal-costs";
import { asSent } from "connect/testing";
import type { Answer, Sent } from "connect/testing";
import { Deferred, Effect, Schema } from "effect";
import { call, CallFailed, waitFor } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { sweepFunction } from "iii-effect-workflow";
import { ownerOf } from "removed-accounts";
import { connectAccounts } from "removed-accounts/testing";
import { test } from "vitest";

import {
  AccountChanged,
  accountRemovalCosts,
  beforeAccountRemoval,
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
import { DRAFT, SENDABLE } from "./drafts-there.ts";
import { once } from "./gate.ts";
import { gmail, ok, refused } from "./harness.ts";
import type { Options } from "./harness.ts";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const at = (ms: number) => new Date(Date.now() + ms).toISOString();
const SENT = ok({ id: "m9", threadId: "t9" });

const Listed = Schema.Struct({ keys: Schema.Array(Schema.String) });
const asRow = Schema.decodeUnknownSync(
  Schema.Record(Schema.String, Schema.Json)
);

const isSend = ({ path }: Sent) => path.endsWith("/drafts/send");
const isPutBack = ({ body, path }: Sent) =>
  path.endsWith("/batchModify") && JSON.stringify(body).includes("UNREAD");
/** The one conversation there is. */
const THREAD = ok({ id: "t1", messages: [{ id: "m1", threadId: "t1" }] });

/** What Gmail answers a request nobody asked anything special of. */
const usual = ({ path }: Sent) => {
  if (path.endsWith("/drafts/send")) {
    return SENT;
  }
  return path.includes("/threads/") ? THREAD : DRAFT;
};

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
    (request: Sent) => answer?.(request) ?? usual(request),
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
    change: Readonly<Record<string, typeof Schema.Json.Type>>
  ) => {
    const slot = { key: id, scope };
    const row = asRow(state("state::get", slot)?.value);
    state("state::set", { ...slot, value: { ...row, ...change } });
  };
  const clocks = () =>
    [...scopes].flatMap((scope) =>
      keysIn(scope).flatMap((key) =>
        key.startsWith("clock/") ? [{ key, scope }] : []
      )
    );
  return {
    connected,
    work,
    dispose,
    /** Makes these runs, planned for later, due now: whatever the time, their clocks fire here. */
    comeDue: async (waiting: number) => {
      await Effect.runPromise(
        waitFor("every run to wait", () => clocks().length === waiting)
      );
      for (const slot of clocks()) {
        const row = asRow(state("state::get", slot)?.value);
        state("state::set", { ...slot, value: { ...row, wakeUp: 0 } });
      }
      const swept = await run(call(sweepFunction("gmail"), {}));
      assert.ok(swept._tag === "Success");
    },
    /** A row like that one without its run, as a worker stopped between the two leaves it. */
    cutOff: (scope: string, id: string, change: Parameters<typeof edit>[2]) => {
      const row = asRow(state("state::get", { key: id, scope })?.value);
      const key = "00000000000000ff";
      const value = { ...row, id: key, ...change };
      state("state::set", { key, scope, value });
      return key;
    },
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
    /** What connect gets, the one worker that may ask some things. */
    asConnect: async <A, E>(effect: Effect.Effect<A, E, IIIWorker>) => {
      harness.speakAs("connect");
      const result = await run(effect);
      harness.speakAs("harness");
      return result;
    },
    /** A send of `account`, begun long enough ago that its creation is over. */
    schedule: async (account: string, ms: number) => {
      const made = await run(
        once(createScheduled, {
          ...SENDABLE,
          account,
          id: "r1",
          send_at: at(ms),
        })
      );
      assert.ok(made._tag === "Success");
      edit("gmail.scheduled", made.success.id, { scheduled_at: at(-HOUR) });
      return made.success.id;
    },
    sends: () =>
      sent.filter(({ path }) => path.endsWith("/drafts/send")).length,
    /** What the person was told, whether or not it arrived. */
    notices: () => harness.told.map(({ details = "" }) => details),
    takenBack: () => harness.takenBack,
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

test("a mail whose run never began, as after a crash, goes out at its time, once however often it is looked at", async () => {
  const w = world();
  const planned = await w.schedule("work", HOUR);
  const id = w.cutOff("gmail.scheduled", planned, { send_at: at(1500) });
  await Promise.all(
    [1, 2].map(async () => await w.run(call(onAccountRemoved, {})))
  );
  await Effect.runPromise(waitFor("the send", () => w.sends() === 1));
  await Effect.runPromise(
    waitFor(
      "the send to be recorded",
      Effect.promise(async () => {
        const rows = await w.scheduled();
        return rows.some((row) => row.id === id && row.status === "sent");
      })
    )
  );
  await w.run(call(onAccountRemoved, {}));
  assert.equal(w.sends(), 1);
  const after = await w.scheduled();
  assert.equal(after.find((row) => row.id === planned)?.status, "waiting");
  await w.dispose();
});

test("a mail whose run never began and whose time is long over is not sent: it is listed as failed, and the person is told once", async () => {
  const w = world();
  const planned = await w.schedule("work", HOUR);
  const id = w.cutOff("gmail.scheduled", planned, { send_at: at(-HOUR) });
  // Its own run is there, so it is left to it, whatever the time.
  w.edit("gmail.scheduled", planned, { send_at: at(-HOUR) });
  await w.run(call(onAccountRemoved, {}));
  await w.run(call(onAccountRemoved, {}));
  const rows = await w.scheduled();
  assert.equal(rows.find((row) => row.id === planned)?.status, "waiting");
  const late = rows.find((row) => row.id === id);
  assert.equal(late?.status, "failed");
  assert.equal(late?.failure, "NotBegun");
  assert.equal(w.sends(), 0);
  assert.equal(w.notices().length, 1);
  assert.match(w.notices()[0] ?? "", /found it only after its time/u);
  await w.dispose();
});

test("a snooze whose run never began comes back, however late", async () => {
  const w = world();
  const planned = await w.snooze("work", HOUR);
  const id = w.cutOff("gmail.snoozed", planned, { until: at(-DAY) });
  await w.run(call(onAccountRemoved, {}));
  await Effect.runPromise(
    waitFor(
      "the conversation to be back",
      Effect.promise(async () => {
        const rows = await w.snoozed();
        return rows.some((row) => row.id === id && row.status === "back");
      })
    )
  );
  assert.equal(w.putBacks(), 1);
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
  await w.schedule("work", HOUR);
  await w.snooze("work", HOUR);
  // The removal is missed, and the name is another account's before either is due.
  w.connected.remove("work");
  w.connected.add("work");
  await w.comeDue(2);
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

const asAsked = Schema.decodeUnknownSync(
  Schema.Struct({ account: Schema.String })
);

/** What connect said when asked whose each account is, and what Gmail was asked to change of it. */
const stepsByAccount = () => {
  const steps = new Map<string, string[]>();
  const note = (account: string, step: string) =>
    Effect.sync(() => {
      steps.set(account, [...(steps.get(account) ?? []), step]);
    });
  const intercept: NonNullable<Options["intercept"]> = (
    { functionId, payload },
    proceed
  ) => {
    if (functionId === getAccount.id) {
      const { account } = asAsked(payload);
      return proceed.pipe(
        Effect.tap(() => note(account, "known")),
        Effect.tapError(() => note(account, "refused"))
      );
    }
    if (functionId !== askService.id) {
      return proceed;
    }
    const sent = asSent(Schema.decodeUnknownSync(askService.input)(payload));
    return isSend(sent) || isPutBack(sent)
      ? note(asAsked(payload).account, "changed").pipe(Effect.andThen(proceed))
      : proceed;
  };
  return { intercept, of: (account: string) => steps.get(account) ?? [] };
};

/**
 * A mail and a snooze that come due while connect cannot say whose the accounts are. They are made
 * due only once it is silent, and it is back only once it refused both: an account each tells whose
 * question it was.
 */
const dueInSilence = async (
  silence: (
    connected: ReturnType<typeof world>["connected"],
    on: boolean
  ) => void
) => {
  const steps = stepsByAccount();
  const w = world({ betweenTries: 1000, intercept: steps.intercept });
  await w.schedule("work", HOUR);
  await w.snooze("home", HOUR);
  silence(w.connected, true);
  await w.comeDue(2);
  await Effect.runPromise(
    waitFor("connect to refuse both", () =>
      ["work", "home"].every((name) => steps.of(name).includes("refused"))
    )
  );
  assert.equal(w.sends() + w.putBacks(), 0);
  silence(w.connected, false);
  const [mail, snooze] = [await ended(w.scheduled), await ended(w.snoozed)];
  assert.equal(mail.status, "sent");
  assert.equal(mail.send_attempts, 1, "only a try that reached Gmail counts");
  assert.equal(snooze.status, "back");
  assert.equal(w.sends(), 1);
  assert.equal(w.putBacks(), 1);
  for (const name of ["work", "home"]) {
    const taken = steps.of(name);
    assert.equal(
      taken[taken.indexOf("changed") - 1],
      "known",
      "Gmail is asked only once connect said whose the account is"
    );
  }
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

/** A world whose person turns Gmail off and on for "work", as on Connections: the account stays. */
const switchable = () => {
  let off = false;
  const w = world({ isSignedOut: () => off });
  return {
    ...w,
    turn: (to: "off" | "on") => {
      off = to === "off";
      w.connected.change("work", { services: off ? [] : ["gmail"] });
    },
  };
};

test("a mail and a snooze that come due while Gmail is off fail at once, and turning it on again tries neither", async () => {
  const w = switchable();
  const mail = await w.schedule("work", HOUR);
  const snooze = await w.snooze("work", HOUR);
  w.turn("off");
  await w.comeDue(2);
  await Effect.runPromise(
    waitFor(
      "both runs to end",
      () => w.ranTo(mail, "failed") && w.ranTo(snooze, "failed")
    )
  );
  // Both runs are over, so nothing is left that could try again.
  w.turn("on");
  const rows = [...(await w.scheduled()), ...(await w.snoozed())];
  assert.deepEqual(
    rows.map(({ failure, status }) => ({ failure, status })),
    [
      { failure: "SignInRequired", status: "failed" },
      { failure: "SignInRequired", status: "failed" },
    ]
  );
  assert.equal(w.sends(), 0);
  assert.equal(w.putBacks(), 0);
  assert.equal(w.notices().length, 1, "the person is told of the mail");
  // The person can still have the conversation back by hand.
  const cancelled = await w.run(call(cancelSnoozed, { id: snooze }));
  assert.ok(cancelled._tag === "Success");
  assert.equal(w.putBacks(), 1);
  await w.dispose();
});

test("Gmail off and on again before they are due costs nothing: the mail goes out and the conversation comes back", async () => {
  const w = switchable();
  await w.schedule("work", HOUR);
  await w.snooze("work", HOUR);
  w.turn("off");
  // The account is still there, so nothing of it is deleted while Gmail is off.
  assert.deepEqual(await w.told("work"), {
    forgotten: 0,
    missing: 0,
    waiting: 0,
  });
  w.turn("on");
  await w.comeDue(2);
  const [mail, snooze] = [await ended(w.scheduled), await ended(w.snoozed)];
  assert.equal(mail.status, "sent");
  assert.equal(snooze.status, "back");
  assert.equal(w.sends(), 1);
  assert.equal(w.putBacks(), 1);
  await w.dispose();
});

test("a mail planned before a rename fails when it is due, whoever has the old name since", async () => {
  const w = world();
  await w.schedule("work", HOUR);
  w.connected.rename("work", "office");
  await w.comeDue(1);
  const alone = await ended(w.scheduled);
  assert.equal(alone.status, "failed");
  assert.equal(alone.failure, "AccountNotFound");
  await w.dispose();

  const taken = world();
  await taken.schedule("work", HOUR);
  taken.connected.rename("work", "office");
  taken.connected.add("work");
  await taken.comeDue(1);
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

test("a cancel nobody knows the end of is not said to be done, and stays listed", async () => {
  let isLost = true;
  const w = world({
    answer: (sent) =>
      isLost && isPutBack(sent) ? refused(503, "Try later") : undefined,
  });
  const id = await w.snooze("work", HOUR);
  const first = await w.run(call(cancelSnoozed, { id }));
  assert.ok(first._tag === "Failure");
  assert.equal(first.failure._tag, "ServiceUnavailable");
  const [listed] = await w.open();
  assert.equal(listed?.status, "failed");
  // However old it gets, it stays until it is put back.
  w.edit("gmail.snoozed", id, { finished_at: at(-400 * DAY) });
  await w.run(call(onAccountRemoved, {}));
  const still = await w.open();
  assert.equal(still.length, 1);
  isLost = false;
  const again = await w.run(call(cancelSnoozed, { id }));
  assert.ok(again._tag === "Success", JSON.stringify(again));
  assert.equal(again.success.status, "cancelled");
  assert.equal(w.putBacks(), 2);
  await w.dispose();
});

const NOT_FOUND = refused(404, "Requested entity was not found.");
const FORBIDDEN = refused(403, "Not here");
/**
 * A world in which `work` becomes another Google account right before Gmail gets the request counted
 * `nth` from when `begin` is called; that account has none of the drafts and conversations here, and
 * its mailbox answers so.
 */
const handedOver = (
  nth: number,
  { theirs = NOT_FOUND, ...options }: WorldOptions & { theirs?: Answer } = {}
) => {
  let count: number | undefined;
  const w = world({
    ...options,
    answer: (sent) => {
      if (count === undefined) {
        return options.answer?.(sent);
      }
      count += 1;
      if (count === nth) {
        w.connected.remove("work");
        w.connected.add("work");
      }
      return count >= nth ? theirs : options.answer?.(sent);
    },
  });
  return {
    ...w,
    begin: () => {
      count = 0;
    },
    seen: () => count ?? 0,
  };
};

const LOST = refused(503, "Try later");
test.each([
  // The look at the draft, then the send.
  [1, false, false],
  [2, false, false],
  // The send's answer is lost: then the four looks at the draft.
  [3, true, true],
  [4, true, true],
  [5, true, true],
  [6, true, true],
])(
  "a name that changes hands right before request %i makes no mail sent or gone that nobody knows of",
  async (nth, isLost, mayHaveGoneOut) => {
    const w = handedOver(nth, {
      answer: (sent) => (isLost && isSend(sent) ? LOST : undefined),
    });
    await w.schedule("work", 300);
    w.begin();
    const mail = await ended(w.scheduled);
    assert.ok(w.seen() >= nth);
    assert.equal(mail.status, "failed");
    assert.equal(mail.may_have_gone_out, mayHaveGoneOut);
    assert.equal(
      mail.failure,
      isLost ? "ServiceRefused" : "AccountChanged",
      JSON.stringify(mail)
    );
    await Effect.runPromise(
      waitFor("the person to be told", () => w.notices().length === 1)
    );
    const [notice = ""] = w.notices();
    assert.match(
      notice,
      mayHaveGoneOut
        ? /may have gone out: Gmail did not say/u
        : /because another Google account is connected under that name now/u
    );
    assert.doesNotMatch(notice, /refused/u);
    await w.dispose();
  }
);

test.each([1, 2])(
  "a refusal by the mailbox that has the name since request %i is not Gmail refusing the mail",
  async (nth) => {
    const w = handedOver(nth, { theirs: FORBIDDEN });
    await w.schedule("work", 300);
    w.begin();
    const mail = await ended(w.scheduled);
    assert.equal(w.seen(), nth);
    assert.equal(mail.failure, "AccountChanged");
    assert.equal(mail.gmail_status, undefined);
    assert.equal(mail.may_have_gone_out, false);
    await w.dispose();
  }
);

/** What another mailbox may answer when it is asked to put this conversation back. */
const THEIRS = [
  [1, NOT_FOUND],
  [1, FORBIDDEN],
  [2, NOT_FOUND],
  [2, FORBIDDEN],
  // Nothing on Google's page says that it refuses ids it does not have.
  [2, ok({})],
] as const;

test.each(THEIRS)(
  "a name that changes hands right before request %i of a snooze's end is not said to be back: %o",
  async (nth, theirs) => {
    const w = handedOver(nth, { theirs });
    await w.snooze("work", 600);
    w.begin();
    const row = await ended(w.snoozed);
    assert.equal(w.seen(), nth);
    assert.equal(row.status, "failed");
    assert.equal(row.failure, "AccountChanged");
    await w.dispose();
  }
);

test.each(THEIRS)(
  "a name that changes hands right before request %i of a cancel leaves the snooze listed: %o",
  async (nth, theirs) => {
    const w = handedOver(nth, { theirs });
    const id = await w.snooze("work", HOUR);
    w.begin();
    const cancelled = await w.run(call(cancelSnoozed, { id }));
    assert.ok(cancelled._tag === "Failure", JSON.stringify(cancelled));
    assert.ok(cancelled.failure instanceof AccountChanged);
    assert.equal(w.seen(), nth);
    const [listed] = await w.open();
    assert.equal(listed?.status, "failed");
    assert.equal(listed.failure, "AccountChanged");
    await w.dispose();
  }
);

test("the notice says why: the account was removed, or another one has its name", async () => {
  for (const [isTaken, why] of [
    [false, /because no account of that name is connected any more/u],
    [true, /because another Google account is connected under that name now/u],
  ] as const) {
    const w = world();
    // oxlint-disable-next-line no-await-in-loop -- one world after the other.
    await w.schedule("work", 300);
    w.connected.remove("work");
    if (isTaken) {
      w.connected.add("work");
    }
    // oxlint-disable-next-line no-await-in-loop -- one world after the other.
    await Effect.runPromise(
      waitFor("the person to be told", () => w.notices().length === 1)
    );
    assert.match(w.notices()[0] ?? "", why);
    assert.doesNotMatch(w.notices()[0] ?? "", /refused/u);
    // oxlint-disable-next-line no-await-in-loop -- one world after the other.
    await w.dispose();
  }
});

const NO_ANSWER = new CallFailed({
  code: "timeout",
  functionId: "notify::send",
  message: "No answer.",
});
const REFUSES = (sent: Sent) =>
  isSend(sent) ? refused(403, "Off") : undefined;

test("a send whose notices did not arrive goes only after all of them were given", async () => {
  const w = world({
    answer: REFUSES,
    keepFinishedDays: 1,
    refusesNotice: () => NO_ANSWER,
  });
  const id = await w.schedule("work", 300);
  await Effect.runPromise(
    waitFor("the notices to end", () => w.ranTo(id, "failed"))
  );
  assert.equal(w.notices().length, 5);
  w.edit("gmail.scheduled", id, { finished_at: at(-2 * DAY) });
  await w.run(call(onAccountRemoved, {}));
  assert.deepEqual(await w.scheduled(), []);
  assert.deepEqual(w.left(), []);
  await w.dispose();
});

test("a send still to be told of stays, and after a long time off the person hears of it before it goes", async () => {
  let isAway = true;
  const w = world({
    answer: REFUSES,
    betweenNotices: HOUR,
    keepFinishedDays: 1,
    refusesNotice: () => (isAway ? NO_ANSWER : undefined),
  });
  const id = await w.schedule("work", 300);
  await Effect.runPromise(
    waitFor("the first notice", () => w.notices().length === 1)
  );
  await ended(w.scheduled);
  const look = async (change: Parameters<typeof w.edit>[2]) => {
    w.edit("gmail.scheduled", id, change);
    await w.run(call(onAccountRemoved, {}));
    const rows = await w.scheduled();
    return [rows.length, w.notices().length];
  };
  await Effect.runPromise(
    waitFor(
      "the first notice to be noted",
      Effect.promise(async () => {
        const [row] = await w.scheduled();
        return row?.notices === 1;
      })
    )
  );
  // Its next notice is on its way.
  assert.deepEqual(await look({ finished_at: at(-2 * DAY) }), [1, 1]);
  // The worker was off for longer than every wait: the look gives the notice, which may fail again.
  const off = { finished_at: at(-40 * DAY), noticed_at: at(-40 * DAY) };
  assert.deepEqual(await look(off), [1, 2]);
  isAway = false;
  assert.deepEqual(await look(off), [0, 3]);
  assert.deepEqual(w.left(), []);
  await w.dispose();
});

test("a send whose notices were all given is told of no more, however long it is kept", async () => {
  const w = world({
    answer: REFUSES,
    keepFinishedDays: 90,
    refusesNotice: () => NO_ANSWER,
  });
  const id = await w.schedule("work", 300);
  await Effect.runPromise(
    waitFor("the notices to end", () => w.ranTo(id, "failed"))
  );
  for (let look = 0; look < 3; look += 1) {
    w.edit("gmail.scheduled", id, { noticed_at: at(-2 * DAY) });
    // oxlint-disable-next-line no-await-in-loop -- one look after the other.
    await w.run(call(onAccountRemoved, {}));
  }
  assert.equal(w.notices().length, 5);
  const [row] = await w.scheduled();
  assert.equal(row?.notices, 5);
  await w.dispose();
});

test("a notice of a send that is dismissed while it is on its way is taken back", async () => {
  const planned: string[] = [];
  const w = world({
    refusesNotice: () => {
      for (const id of planned) {
        w.edit("gmail.scheduled", id, { status: "cancelled" });
      }
    },
  });
  const id = await w.schedule("work", HOUR);
  planned.push(id);
  w.edit("gmail.scheduled", id, {
    failure: "ServiceRefused",
    finished_at: at(-HOUR),
    status: "failed",
  });
  await w.run(call(onAccountRemoved, {}));
  assert.deepEqual(w.takenBack(), [`scheduled/${id}`]);
  await w.dispose();
});

test("a notice that arrived stays so when another one, still on its way then, does not", async () => {
  const planned: string[] = [];
  const w = world({
    refusesNotice: () => {
      // The other one arrives, and is noted, before this one fails.
      for (const id of planned) {
        w.edit("gmail.scheduled", id, { notices: 1, person_told: true });
      }
      return NO_ANSWER;
    },
  });
  const id = await w.schedule("work", HOUR);
  planned.push(id);
  w.edit("gmail.scheduled", id, {
    failure: "ServiceRefused",
    finished_at: at(-HOUR),
    status: "failed",
  });
  await w.run(call(onAccountRemoved, {}));
  const [row] = await w.scheduled();
  assert.equal(row?.notices, 2);
  assert.equal(row.person_told, true);
  await w.dispose();
});

const MAYBE = /may have gone out: Gmail did not say/u;
test.each([
  // Its answers were lost: that version did not know.
  [{ failure: "ServiceUnavailable", send_attempts: 5 }, MAYBE],
  [{ failure: "ServiceRefused", gmail_status: 503, send_attempts: 5 }, MAYBE],
  // The first answer was lost, and the account was gone before the second try.
  [{ failure: "AccountNotFound", send_attempts: 1 }, MAYBE],
  // Gmail itself refused the draft, so it was still there.
  [
    { failure: "ServiceRefused", gmail_status: 400, send_attempts: 2 },
    /was not sent, because Gmail refused it/u,
  ],
  // Gmail was never asked.
  [{ failure: "ServiceUnavailable" }, /was not sent, because Gmail could not/u],
  [{ failure: "AccountNotFound" }, /was not sent, because no account/u],
])(
  "of a send an earlier version left as failed the person hears what is known: %o",
  async (left, says) => {
    const w = world();
    const id = await w.schedule("work", HOUR);
    w.edit("gmail.scheduled", id, {
      ...left,
      finished_at: at(-3 * DAY),
      status: "failed",
    });
    await w.run(call(onAccountRemoved, {}));
    assert.equal(w.notices().length, 1);
    assert.match(w.notices()[0] ?? "", says);
    await w.dispose();
  }
);

test.each([
  [true, /may have gone out: Gmail did not say/u],
  [false, /because it was cut short before Gmail was asked/u],
])(
  "a send cut short with nobody to end it is told of before it goes, asked of Gmail: %s",
  async (wasAsked, says) => {
    const w = world({ keepFinishedDays: 1 });
    const id = await w.schedule("work", HOUR);
    // As a worker leaves it that died while it sent, and whose run nobody takes up again.
    w.edit("gmail.scheduled", id, {
      may_have_gone_out: wasAsked,
      sending_since: at(-40 * DAY),
      status: "sending",
    });
    // Its run has to come to rest first: one under way ends by itself.
    await Effect.runPromise(
      waitFor(
        "the send to be ended",
        Effect.promise(async () => {
          await w.run(call(onAccountRemoved, {}));
          const [found] = await w.scheduled();
          return found?.status === "failed";
        })
      )
    );
    const [row] = await w.scheduled();
    assert.equal(row?.failure, "OutcomeUnknown");
    assert.equal(row.may_have_gone_out, wasAsked);
    assert.deepEqual(w.notices(), []);
    w.edit("gmail.scheduled", id, { finished_at: at(-2 * DAY) });
    await w.run(call(onAccountRemoved, {}));
    assert.equal(w.notices().length, 1);
    assert.match(w.notices()[0] ?? "", says);
    assert.deepEqual(await w.scheduled(), []);
    assert.equal(w.sends(), 0);
    await w.dispose();
  }
);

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
  let isThere = true;
  const w = world({
    answer: ({ path }) =>
      path.includes("/threads/") && !isThere
        ? refused(404, "Requested entity was not found.")
        : undefined,
  });
  const id = await w.snooze("work", 300);
  isThere = false;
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
  const w = world();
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
  const costs = await w.asConnect(call(accountRemovalCosts, about));
  assert.ok(costs._tag === "Success");
  const { counts } = costs.success;
  assert.deepEqual(counts, {
    conversations: 1,
    mails: 2,
    not_put_back: 3,
    untold: 0,
  });
  assert.deepEqual(
    service.service.removal_costs?.map(({ id }) => id).toSorted(),
    Object.keys(counts).toSorted(),
    "the description has words for every kind counted"
  );
  assert.deepEqual(
    service.service.removal_costs?.flatMap(({ id, off }) =>
      off === undefined ? [] : [id]
    ),
    ["mails", "conversations"],
    "a failed snooze is the same whether Gmail is on or off"
  );
  const rows = await w.scheduled();
  assert.equal(rows.length, 4, "asking changes nothing");
  await w.dispose();

  const other = world();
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

const NOTHING_LEFT = { conversations: 0, not_put_back: 0 };

/** What connect asks right before it removes the account "work", called this by now. */
const beforeRemoving = async (
  w: ReturnType<typeof world>,
  account = "work"
) => {
  const answered = await w.asConnect(
    call(beforeAccountRemoval, { ...aboutWork(w), account })
  );
  assert.ok(answered._tag === "Success", JSON.stringify(answered));
  return answered.success.counts;
};

test("right before an account goes, its snoozed conversations are put back, one that failed or was left stuck too, and nobody else's", async () => {
  const w = world();
  await w.snooze("work", HOUR);
  w.edit("gmail.snoozed", await w.snooze("work", HOUR), { status: "failed" });
  w.edit("gmail.snoozed", await w.snooze("work", HOUR), {
    returning_since: at(-HOUR),
    status: "returning",
  });
  const over = await w.snooze("work", HOUR);
  await w.run(call(cancelSnoozed, { id: over }));
  const others = await w.snooze("home", HOUR);
  const before = w.putBacks();
  assert.deepEqual(await beforeRemoving(w), NOTHING_LEFT);
  assert.equal(w.putBacks() - before, 3);
  const open = await w.open();
  assert.deepEqual(
    open.map(({ id }) => id),
    [others]
  );
  w.connected.remove("work");
  await w.told("work");
  const left = await w.snoozed();
  assert.deepEqual(
    left.map(({ id }) => id),
    [others]
  );
  await w.dispose();
});

test("a renamed account's conversations are put back under the name it has now", async () => {
  const asked: (string | undefined)[] = [];
  const w = world({
    holding: (sent) =>
      Effect.sync(() => {
        if (isPutBack(sent)) {
          asked.push(sent.account);
        }
      }),
  });
  await w.snooze("work", HOUR);
  w.connected.rename("work", "office");
  assert.deepEqual(await beforeRemoving(w, "office"), NOTHING_LEFT);
  assert.deepEqual(asked, ["office"]);
  await w.dispose();
});

test("one Gmail refuses is counted and holds up no other, and one it is only briefly unwell for is asked again", async () => {
  const answers = [refused(403, "Gmail is off"), refused(503, "Backend error")];
  const w = world({
    answer: (sent) => (isPutBack(sent) ? answers.shift() : undefined),
  });
  for (const ms of [HOUR, 2 * HOUR, 3 * HOUR]) {
    // oxlint-disable-next-line no-await-in-loop -- one after the other, as a person does
    await w.snooze("work", ms);
  }
  assert.deepEqual(await beforeRemoving(w), {
    conversations: 1,
    not_put_back: 0,
  });
  assert.equal(w.putBacks(), 4);
  const open = await w.open();
  assert.deepEqual(
    open.map(({ gmail_status, status }) => ({
      gmail_status,
      status,
    })),
    [{ gmail_status: 403, status: "failed" }]
  );
  await w.dispose();
});

test("one whose run's history cannot be read is put back like the others", async () => {
  const w = world();
  w.spoilHistoryOf(await w.snooze("work", HOUR));
  await w.snooze("work", HOUR);
  assert.deepEqual(await beforeRemoving(w), NOTHING_LEFT);
  assert.equal(w.putBacks(), 2);
  assert.deepEqual(await w.open(), []);
  await w.dispose();
});

test("one that its own run is putting back at that moment is waited for, not put back twice", async () => {
  const back = puttingBack();
  const w = world({ holding: back.holding });
  await w.snooze("work", HOUR);
  await w.comeDue(1);
  await Effect.runPromise(
    waitFor("Gmail to be asked", () => back.asked() === 1)
  );
  let answered = false;
  const answering = beforeRemoving(w).then((counts) => {
    answered = true;
    return counts;
  });
  // The other function of the same worker answers meanwhile; this one waits for the run.
  await w.open();
  await w.open();
  assert.equal(answered, false);
  await Effect.runPromise(Deferred.succeed(back.answered, undefined));
  assert.deepEqual(await answering, NOTHING_LEFT);
  assert.equal(w.putBacks(), 1);
  await w.dispose();
});

test("a Gmail that never answers is not waited for, what it was asked for is counted, and a second try is made", async () => {
  let isHanging = true;
  const w = world({
    holding: (sent) =>
      isHanging && isPutBack(sent) ? Effect.never : Effect.void,
    within: "300 millis",
  });
  w.edit("gmail.snoozed", await w.snooze("work", HOUR), { status: "failed" });
  await w.snooze("work", HOUR);
  assert.deepEqual(await beforeRemoving(w), {
    conversations: 1,
    not_put_back: 1,
  });
  // The account is still there, as when its removal did not go through: they are listed, and free.
  const open = await w.open();
  assert.deepEqual(
    open.map(({ failure, status }) => ({ failure, status })),
    [
      { failure: "OutcomeUnknown", status: "failed" },
      { failure: "OutcomeUnknown", status: "failed" },
    ]
  );
  isHanging = false;
  assert.deepEqual(await beforeRemoving(w), NOTHING_LEFT);
  assert.deepEqual(await w.open(), []);
  await w.dispose();
});

test("however many cannot finish, each of the others is tried and goes back", async () => {
  const w = world({
    // Whatever is asked for a conversation called "bad", Gmail is unwell for.
    answer: (sent) =>
      sent.path.includes("/threads/bad")
        ? refused(500, "Backend error")
        : undefined,
    within: "600 millis",
  });
  for (let count = 0; count < 6; count += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one after the other, as a person does
    const stuck = await w.snooze("work", HOUR);
    w.edit("gmail.snoozed", stuck, {
      returning_since: at(0),
      status: "returning",
    });
    // oxlint-disable-next-line no-await-in-loop -- the same
    const unwell = await w.snooze("work", HOUR);
    w.edit("gmail.snoozed", unwell, { thread_id: "bad" });
  }
  const good = await w.snooze("work", 2 * HOUR);
  assert.deepEqual(await beforeRemoving(w), {
    conversations: 12,
    not_put_back: 0,
  });
  const all = await w.snoozed();
  assert.equal(all.find(({ id }) => id === good)?.status, "cancelled");
  await w.dispose();
});

test("a slow Gmail is given its time: each conversation is asked for once, and goes back", async () => {
  const w = world({ holding: () => Effect.sleep("700 millis") });
  await w.snooze("work", HOUR);
  await w.snooze("work", HOUR);
  assert.deepEqual(await beforeRemoving(w), NOTHING_LEFT);
  assert.equal(w.putBacks(), 2);
  const rows = await w.snoozed();
  assert.deepEqual(
    rows.map(({ status }) => status),
    ["cancelled", "cancelled"]
  );
  await w.dispose();
});

test("one still being created is put back after its conversation was archived, never before", async () => {
  const archiving = Deferred.makeUnsafe<undefined>();
  let isAsked = false;
  const w = world({
    holding: (sent) => {
      if (!sent.path.endsWith("/batchModify") || isPutBack(sent)) {
        return Effect.void;
      }
      isAsked = true;
      return Deferred.await(archiving);
    },
  });
  const creating = w.run(
    call(createSnoozed, { account: "work", thread_id: "t1", until: at(HOUR) })
  );
  await Effect.runPromise(waitFor("the archive to be asked", () => isAsked));
  const answering = beforeRemoving(w);
  await w.open();
  assert.equal(w.putBacks(), 0);
  await Effect.runPromise(Deferred.succeed(archiving, undefined));
  await creating;
  assert.deepEqual(await answering, NOTHING_LEFT);
  assert.equal(w.putBacks(), 1);
  await w.dispose();
});

test("a snooze whose archive never went out leaves nothing behind", async () => {
  const w = world({
    findsNobody: ({ path }) => path.endsWith("/batchModify"),
  });
  const made = await w.run(
    call(createSnoozed, { account: "work", thread_id: "t1", until: at(HOUR) })
  );
  assert.equal(made._tag, "Failure");
  assert.deepEqual(await w.snoozed(), []);
  await w.dispose();
});

test("a waiting snooze that does not say whose it is makes it no count, and only connect may ask", async () => {
  const w = world();
  w.drop("gmail.snoozed", await w.snooze("home", HOUR), "owner");
  await w.snooze("work", HOUR);
  assert.deepEqual(await beforeRemoving(w), { not_put_back: 0 });
  assert.equal(w.putBacks(), 1);
  const about = { ...aboutWork(w), account: "work" };
  await w.dispose();

  const other = world();
  await other.snooze("work", HOUR);
  const denied = await other.run(call(beforeAccountRemoval, about));
  assert.ok(denied._tag === "Failure");
  assert.ok(denied.failure instanceof NotConnect);
  assert.equal(other.putBacks(), 0);
  await other.dispose();
});

test("an old failed snooze that does not say whose it is hides nothing, since no removal ends it", async () => {
  const w = world();
  const old = await w.snooze("home", HOUR);
  const stuck = await w.snooze("home", HOUR);
  w.edit("gmail.snoozed", old, { status: "failed" });
  w.edit("gmail.snoozed", stuck, { status: "returning" });
  w.drop("gmail.snoozed", old, "owner");
  w.drop("gmail.snoozed", stuck, "owner");
  w.edit("gmail.snoozed", await w.snooze("work", HOUR), { status: "failed" });
  const costs = await w.asConnect(call(accountRemovalCosts, aboutWork(w)));
  assert.ok(costs._tag === "Success");
  assert.deepEqual(costs.success.counts, {
    conversations: 0,
    mails: 0,
    not_put_back: 1,
    untold: 0,
  });
  await w.dispose();
});

test("an account whose id connect had to make again is known by when it was connected", async () => {
  const w = world();
  await w.schedule("work", HOUR);
  const costs = await w.asConnect(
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
  const w = world();
  const mail = await w.schedule("home", HOUR);
  await w.schedule("work", HOUR);
  await w.snooze("work", HOUR);
  w.drop("gmail.scheduled", mail, "owner");
  const costs = await w.asConnect(call(accountRemovalCosts, aboutWork(w)));
  assert.ok(costs._tag === "Success");
  assert.deepEqual(costs.success.counts, {
    conversations: 1,
    not_put_back: 0,
    untold: 0,
  });
  // Once it is over it ends with no account, and hides nothing.
  w.edit("gmail.scheduled", mail, { status: "sent" });
  const after = await w.asConnect(call(accountRemovalCosts, aboutWork(w)));
  assert.ok(after._tag === "Success");
  assert.equal(after.success.counts.mails, 1);
  await w.dispose();
});

test("connect is told of mails that did not go out and that the person has not heard of", async () => {
  const w = world();
  const make = async (
    account: string,
    change: Parameters<typeof w.edit>[2]
  ) => {
    const id = await w.schedule(account, HOUR);
    w.edit("gmail.scheduled", id, change);
    return id;
  };
  const failed = { finished_at: at(0), status: "failed" };
  await make("work", { ...failed, person_told: false });
  await make("work", { finished_at: at(0), status: "changed" });
  // Cut short while it was sent, and one Gmail is asked for right now.
  await make("work", { sending_since: at(-HOUR), status: "sending" });
  await make("work", { sending_since: at(0), status: "sending" });
  // The person knows, dismissed it, or it is another account's, or nobody's a removal would end.
  await make("work", { ...failed, person_told: true });
  await make("work", { finished_at: at(0), status: "cancelled" });
  await make("home", failed);
  w.drop("gmail.scheduled", await make("work", failed), "owner");
  const costs = await w.asConnect(call(accountRemovalCosts, aboutWork(w)));
  assert.ok(costs._tag === "Success", JSON.stringify(costs));
  assert.deepEqual(costs.success.counts, {
    conversations: 0,
    mails: 0,
    not_put_back: 0,
    untold: 3,
  });
  await w.dispose();
});
