// Several accounts of one network, each its own login at the bridge, against stand-ins: each is an
// account of the hub, each chat is its own login's (the bridge splits portals per login, naming
// each room's receiver), and each raises its own messages. A room that names no receiver could be
// any of them while the network keeps more than one login, so it is no account's: neither listed
// nor raised.
import assert from "node:assert/strict";

import type { Effect } from "effect";
import { call, eventText } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { test } from "vitest";

import * as c from "../src/contracts.ts";
import { LOGIN, PHONE } from "./bridge.ts";
import { ALICE, GROUP, ROOM } from "./homeserver.ts";
import { world } from "./world.ts";
import type { World } from "./world.ts";

/** The person's numbers, each a login at the bridge, the first the stand-in's own. */
const NUMBERS = [
  { account: "work", login: LOGIN, phone: PHONE },
  { account: "home", login: "41790000077", phone: "+41 79 000 00 77" },
  { account: "spare", login: "41790000088", phone: "+41 79 000 00 88" },
];

const byText = (a: string, b: string) => a.localeCompare(b);

const ok = async <A, E>(w: World, effect: Effect.Effect<A, E, IIIWorker>) => {
  const result = await w.run(effect);
  assert.ok(result._tag === "Success", `failed: ${JSON.stringify(result)}`);
  return result.success;
};

/** `count` of the person's numbers signed in through connect, each with a chat of its own. */
const keptSideBySide = async (count: number) => {
  const w = await world();
  const numbers = NUMBERS.slice(0, count);
  for (const each of numbers) {
    w.wa.logins.push({
      id: each.login,
      name: each.phone,
      state: { state_event: "CONNECTED" },
    });
    w.hs.portal(`!chat-${each.account}:example.org`, each.login, each.account);
  }
  await Promise.all(
    numbers.map(async (each) => {
      await w.keep(each.account, each.login);
    })
  );
  return { numbers, w };
};

for (const count of [2, 3]) {
  test(`${count} accounts of one network kept side by side: each listed, each chat its own, each raising its own messages`, async () => {
    const { numbers, w } = await keptSideBySide(count);
    const { accounts } = await ok(w, call(c.accounts, {}));
    assert.deepEqual(
      accounts
        .map((each) => [each.id, each.status])
        .map((pair) => pair.join(" "))
        .toSorted(byText),
      numbers
        .map((each) => [`whatsapp:${each.login}`, "connected"])
        .map((pair) => pair.join(" "))
        .toSorted(byText)
    );
    const { chats } = await ok(w, call(c.chats, {}));
    assert.deepEqual(
      chats
        .map((each) => [each.id, each.account])
        .map((pair) => pair.join(" "))
        .toSorted(byText),
      numbers
        .map((each) => [
          `!chat-${each.account}:example.org`,
          `whatsapp:${each.login}`,
        ])
        .map((pair) => pair.join(" "))
        .toSorted(byText)
    );

    await ok(w, call(c.look, {}));
    for (const each of numbers) {
      w.hs.arrive(`!chat-${each.account}:example.org`, ALICE, {
        body: `to ${each.account}`,
        msgtype: "m.text",
      });
    }
    const looked = await ok(w, call(c.look, {}));
    assert.equal(looked.raised, count);
    assert.deepEqual(
      w.handed
        .map((each) => [each.chat, each.account])
        .map((pair) => pair.join(" "))
        .toSorted(byText),
      numbers
        .map((each) => [
          `!chat-${each.account}:example.org`,
          `whatsapp:${each.login}`,
        ])
        .map((pair) => pair.join(" "))
        .toSorted(byText)
    );
  });
}

test("a room that names no receiver is no account's while the network keeps two logins: neither listed nor raised", async () => {
  const { w } = await keptSideBySide(2);
  // The stand-in's own rooms carry bridge info without a receiver, as a bridge without split portals.
  const { chats } = await ok(w, call(c.chats, {}));
  assert.ok(!chats.some((each) => each.id === ROOM || each.id === GROUP));
  const refused = await w.run(call(c.chat, { chat: ROOM }));
  assert.equal(refused._tag, "Failure");

  await ok(w, call(c.look, {}));
  w.hs.arrive(ROOM, ALICE, { body: "whose is this?", msgtype: "m.text" });
  w.hs.arrive(GROUP, ALICE, { body: "nobody's", msgtype: "m.text" });
  const looked = await ok(w, call(c.look, {}));
  assert.equal(looked.raised, 0);
  assert.deepEqual(w.handed, []);
});

test("each account of a network keeps its own line: a message sent between two keep times is raised for the earlier account alone", async () => {
  const w = await world();
  const [work, home] = NUMBERS;
  assert.ok(work !== undefined && home !== undefined);
  for (const each of [work, home]) {
    w.wa.logins.push({
      id: each.login,
      name: each.phone,
      state: { state_event: "CONNECTED" },
    });
    w.hs.portal(`!chat-${each.account}:example.org`, each.login, each.account);
  }
  await w.keep(
    work.account,
    work.login,
    "whatsapp",
    "2026-12-01T09:00:00.000Z"
  );
  await w.keep(
    home.account,
    home.login,
    "whatsapp",
    "2026-12-01T11:00:00.000Z"
  );
  await ok(w, call(c.look, {}));
  const between = Date.parse("2026-12-01T10:00:00.000Z");
  for (const each of [work, home]) {
    w.hs.arriveAt(between, `!chat-${each.account}:example.org`, ALICE, {
      body: "between the two",
      msgtype: "m.text",
    });
  }
  const looked = await ok(w, call(c.look, {}));
  assert.deepEqual([looked.raised, looked.older], [1, 1]);
  assert.deepEqual(
    w.handed.map((each) => each.account),
    [`whatsapp:${work.login}`]
  );
});

test("each account names its own number, as the hub's approval line says which one a write is sent from", async () => {
  const { numbers, w } = await keptSideBySide(2);
  const { accounts } = await ok(w, call(c.accounts, {}));
  assert.deepEqual(
    accounts
      .map((each) => `${each.id} ${each.self?.name ?? "none"}`)
      .toSorted(byText),
    numbers
      .map((each) => `whatsapp:${each.login} ${each.phone}`)
      .toSorted(byText)
  );
  // The numbers stay off the wide events.
  for (const each of numbers) {
    assert.ok(!eventText(w.events).includes(each.phone));
  }
});
