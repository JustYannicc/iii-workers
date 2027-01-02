// One bridge that does not answer: the others are read all the same, its network is named, and an
// account or chat of it is said to be unreachable, never to be gone or empty.
import assert from "node:assert/strict";

import { call } from "iii-effect";
import { stateSet } from "iii-effect/state";
import { test } from "vitest";

import * as c from "../src/contracts.ts";
import { LOGIN, PHONE } from "./bridge.ts";
import { ALICE, GROUP, ROOM } from "./homeserver.ts";
import { world } from "./world.ts";
import type { World } from "./world.ts";

const SIGNAL = "signal:+4100000000";

/** WhatsApp signed in and answering, beside a second bridge that does not. */
const beside = async (secondBridge: true | "stalled", signedIn = true) => {
  const w = await world({ secondBridge, settings: { foundSeconds: 1 } });
  w.wa.logins.push({
    id: LOGIN,
    name: PHONE,
    state: { state_event: "CONNECTED" },
  });
  await w.keep("main");
  if (signedIn) {
    await w.keep("other", "+4100000000", "signal");
  }
  return w;
};

const listings = async (w: World) => {
  const accounts = await w.run(call(c.accounts, {}));
  const chats = await w.run(call(c.chats, {}));
  const found = await w.run(call(c.search, { query: "hello" }));
  assert.ok(accounts._tag === "Success", JSON.stringify(accounts));
  assert.ok(chats._tag === "Success", JSON.stringify(chats));
  assert.ok(found._tag === "Success", JSON.stringify(found));
  return {
    accounts: accounts.success,
    chats: chats.success,
    found: found.success,
  };
};

test.each([true, "stalled"] as const)(
  "a bridge that is down or hangs (%s) is named, and the others are read all the same",
  async (secondBridge) => {
    const w = await beside(secondBridge);
    const { accounts, chats, found } = await listings(w);
    assert.deepEqual(
      accounts.accounts.map(({ network }) => network),
      ["WhatsApp"]
    );
    assert.ok(chats.chats.some(({ id }) => id === ROOM));
    for (const { silent_networks } of [accounts, chats, found]) {
      assert.deepEqual(silent_networks, ["Signal"]);
    }
  }
);

test("a bridge nobody signed in to is not named: nothing of it can be missing", async () => {
  const w = await beside(true, false);
  const { accounts, chats, found } = await listings(w);
  for (const answer of [accounts, chats, found]) {
    assert.ok(!("silent_networks" in answer), JSON.stringify(answer));
  }
});

test("an account whose bridge does not answer is unreachable, and one never given out is still refused", async () => {
  const w = await beside(true);
  const silent = [
    await w.run(call(c.chats, { account: SIGNAL })),
    await w.run(call(c.search, { account: SIGNAL, query: "hello" })),
    await w.run(call(c.people, { account: SIGNAL, query: "Ada" })),
  ];
  for (const asked of silent) {
    assert.ok(asked._tag === "Failure", JSON.stringify(asked));
    assert.ok(
      asked.failure._tag === "BackendUnavailable",
      JSON.stringify(asked.failure)
    );
    assert.equal(asked.failure.reason, "Signal did not answer just now");
  }
  // A login no account keeps says nothing of itself, whether its bridge answers or not.
  const never = await w.run(call(c.chats, { account: "signal:+4199999999" }));
  assert.ok(never._tag === "Failure", JSON.stringify(never));
  assert.ok(
    never.failure._tag === "Refused" && never.failure.status === 404,
    JSON.stringify(never.failure)
  );
  // The one that answers names no other network when it is asked for alone.
  const own = await w.run(call(c.chats, { account: `whatsapp:${LOGIN}` }));
  assert.ok(own._tag === "Success", JSON.stringify(own));
  assert.ok(!("silent_networks" in own.success));
});

test("a chat whose bridge does not answer is unreachable, never gone, and is there again after", async () => {
  const w = await beside(true);
  w.wa.whoamiFails.now = true;
  const silent = [
    await w.run(call(c.chat, { chat: ROOM })),
    await w.run(call(c.list, { chat: ROOM })),
    await w.run(call(c.search, { chat: ROOM, query: "hello" })),
  ];
  for (const asked of silent) {
    assert.ok(asked._tag === "Failure", JSON.stringify(asked));
    assert.ok(
      asked.failure._tag === "BackendUnavailable",
      JSON.stringify(asked.failure)
    );
    assert.equal(asked.failure.reason, "WhatsApp did not answer just now");
  }
  const nowhere = await w.run(call(c.chat, { chat: "!nowhere:example.org" }));
  assert.ok(
    nowhere._tag === "Failure" &&
      nowhere.failure._tag === "Refused" &&
      nowhere.failure.status === 404,
    JSON.stringify(nowhere)
  );
  w.wa.whoamiFails.now = false;
  const again = await w.run(call(c.chat, { chat: ROOM }));
  assert.equal(again._tag, "Success", JSON.stringify(again));
});

test("when no bridge answers, the one signed in to is named and the other is not", async () => {
  const w = await beside(true, false);
  w.wa.whoamiFails.now = true;
  const { accounts, chats } = await listings(w);
  assert.deepEqual(accounts, { accounts: [], silent_networks: ["WhatsApp"] });
  assert.deepEqual(chats.chats, []);
  assert.deepEqual(chats.silent_networks, ["WhatsApp"]);
});

test("a listing that names an account goes by one answer of its bridge, so it is never empty for a second that did not come", async () => {
  const w = await beside(true);
  w.hs.arrive(ROOM, ALICE, { body: "the climbing plan", msgtype: "m.text" });
  let asked = 0;
  Object.defineProperty(w.wa.whoamiFails, "now", {
    get: () => {
      asked += 1;
      return asked > 1;
    },
  });
  const account = `whatsapp:${LOGIN}`;
  const chats = await w.run(call(c.chats, { account }));
  assert.ok(chats._tag === "Success", JSON.stringify(chats));
  assert.ok(chats.success.chats.some(({ id }) => id === ROOM));
  asked = 0;
  const found = await w.run(call(c.search, { account, query: "climbing" }));
  assert.ok(found._tag === "Success", JSON.stringify(found));
  assert.equal(found.success.messages.length, 1);
});

test("a room that names no account stays with the login that left, whether the bridge answers or not", async () => {
  const w = await beside(true);
  const bound = { key: "whatsapp", scope: "messages-bridges-unbound" };
  await w.run(call(stateSet, { ...bound, value: "another login's digest" }));
  const answering = await w.run(call(c.chat, { chat: ROOM }));
  w.wa.whoamiFails.now = true;
  const silent = await w.run(call(c.chat, { chat: ROOM }));
  for (const asked of [answering, silent]) {
    assert.ok(
      asked._tag === "Failure" &&
        asked.failure._tag === "Refused" &&
        asked.failure.status === 404,
      JSON.stringify(asked)
    );
  }
});

test("a room that names no account is not said to be there when two logins could hold it", async () => {
  const w = await beside(true);
  await w.keep("second", "41790000008");
  w.wa.whoamiFails.now = true;
  const asked = await w.run(call(c.chat, { chat: ROOM }));
  assert.ok(
    asked._tag === "Failure" &&
      asked.failure._tag === "Refused" &&
      asked.failure.status === 404,
    JSON.stringify(asked)
  );
});

const ACCOUNT = `whatsapp:${LOGIN}`;

/** WhatsApp alone, in `state`, or gone from its bridge when none is given. */
const signedInAs = async (state?: { error?: string; state_event: string }) => {
  const w = await world({ settings: { foundSeconds: 1 } });
  if (state !== undefined) {
    w.wa.logins.push({ id: LOGIN, name: PHONE, state });
  }
  await w.keep("main");
  return w;
};

test.each([
  "LOGGED_OUT",
  "BAD_CREDENTIALS",
  "UNKNOWN_ERROR",
  "TRANSIENT_DISCONNECT",
])(
  "an account in %s is named beside its old chats, also when it is asked for alone",
  async (state_event) => {
    const w = await signedInAs({ state_event });
    const { accounts, chats, found } = await listings(w);
    assert.ok(chats.chats.some(({ id }) => id === ROOM));
    const own = await w.run(call(c.chats, { account: ACCOUNT }));
    assert.ok(own._tag === "Success", JSON.stringify(own));
    const inRoom = await w.run(call(c.search, { chat: ROOM, query: "hello" }));
    assert.ok(inRoom._tag === "Success", JSON.stringify(inRoom));
    for (const answer of [
      accounts,
      chats,
      found,
      own.success,
      inRoom.success,
    ]) {
      assert.deepEqual(answer.unconnected_networks, ["WhatsApp"]);
      assert.ok(!("silent_networks" in answer));
    }
  }
);

test.each([{ state_event: "CONNECTED" }, { state_event: "BACKFILLING" }])(
  "an account in $state_event is not named",
  async (state) => {
    const { accounts, chats, found } = await listings(await signedInAs(state));
    for (const answer of [accounts, chats, found]) {
      assert.ok(!("unconnected_networks" in answer), JSON.stringify(answer));
    }
  }
);

test("an account gone from its bridge is named without its chats, and asked for alone it needs a new sign-in", async () => {
  const w = await signedInAs();
  const { accounts, chats, found } = await listings(w);
  assert.deepEqual([accounts.accounts, chats.chats], [[], []]);
  for (const answer of [accounts, chats, found]) {
    assert.deepEqual(answer.unconnected_networks, ["WhatsApp"]);
  }
  const asked = await w.run(call(c.chats, { account: ACCOUNT }));
  assert.ok(
    asked._tag === "Failure" && asked.failure._tag === "Refused",
    JSON.stringify(asked)
  );
  assert.equal(
    asked.failure.reason,
    "WhatsApp is signed out here: it needs a new sign-in"
  );
});

test("an account signed in while its bridge was being asked is not said to be signed out", async () => {
  const w = await world({ settings: { foundSeconds: 1 } });
  Object.defineProperty(w.wa.whoamiWait, "until", {
    get: async () => {
      await w.keep("main");
    },
  });
  const asked = await w.run(call(c.chats, {}));
  assert.ok(asked._tag === "Success", JSON.stringify(asked));
  assert.ok(!("unconnected_networks" in asked.success));
});

test("an inbox these networks do not have still says that the account is not connected", async () => {
  const w = await signedInAs({ state_event: "LOGGED_OUT" });
  const asked = await w.run(
    call(c.chats, { account: ACCOUNT, inbox: "archive" })
  );
  assert.ok(asked._tag === "Success", JSON.stringify(asked));
  assert.deepEqual(asked.success, {
    chats: [],
    has_more: false,
    unconnected_networks: ["WhatsApp"],
  });
});

test("a chat that gets a message while somebody pages comes at the end, whatever time the message bears", async () => {
  const w = await signedInAs({ state_event: "CONNECTED" });
  const said = (room: string, minute: number, body: string) =>
    w.hs.arriveAt(Date.UTC(2027, 0, 1, 10, minute), room, ALICE, {
      body,
      msgtype: "m.text",
    });
  w.hs.portal("!third:example.org", LOGIN, "Third");
  await w.acceptInvitations();
  said(ROOM, 30, "newest");
  said(GROUP, 20, "second");
  said("!third:example.org", 10, "oldest");
  const page = async (cursor?: string) => {
    const asked = await w.run(
      call(c.chats, {
        account: ACCOUNT,
        limit: 1,
        ...(cursor !== undefined && { cursor }),
      })
    );
    assert.ok(asked._tag === "Success", JSON.stringify(asked));
    return {
      ids: asked.success.chats.map(({ id }) => id),
      older: asked.success.older,
    };
  };
  const first = await page();
  const second = await page(first.older);
  assert.ok(first.older !== undefined && second.older !== undefined);
  // Late: its time lies between the two chats already given.
  said("!third:example.org", 25, "late");
  const third = await page(second.older);
  assert.deepEqual(
    [first.ids, second.ids, third.ids],
    [[ROOM], [GROUP], ["!third:example.org"]]
  );
  assert.equal(third.older, undefined);
});
