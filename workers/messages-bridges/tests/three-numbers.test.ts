import assert from "node:assert/strict";

import {
  getAccount,
  listAccounts,
  stepsCancel,
  stepsRename,
} from "connect/contracts";
import {
  accountLook,
  doThis,
  rowLook,
  stepAccount,
} from "connect/testing/steps";
import { Effect, Option } from "effect";
import { call } from "iii-effect";
import { accountsList, chatsGet } from "messages/contracts";
import { test } from "vitest";

import { reportHealth } from "../src/health.ts";
import { recordAtStart } from "../src/sign-in-state.ts";
import {
  byAccount,
  club,
  connections,
  personal,
  service,
  work,
} from "./connections.ts";
import { GROUP, ROOM } from "./homeserver.ts";

const numbers = [personal, work, club];
const connected = numbers
  .map(({ account, phone }) => ({
    account,
    name: phone,
    title: account,
    reason: undefined,
    status: "connected",
  }))
  .toSorted(byAccount);

test("three WhatsApp scans keep each page name with its own number and Messages id", async () => {
  const { addThree, browser, messages, rows } = await connections();
  await addThree();
  assert.deepEqual(await rows(), connected);
  // Worker-driven sign-ins are listed with the ordinary accounts, read from the steps store,
  // by their names alone: the general list carries no number.
  const accounts = ["club", "personal", "work"].map((account) => ({
    account,
    display_name: account,
    service,
    status: "connected",
  }));
  assert.deepEqual(await browser.runPromise(call(listAccounts, { service })), {
    accounts,
  });
  const selected = await Promise.all(
    accounts.map(
      async ({ account }) =>
        await browser.runPromise(call(getAccount, { account, service }))
    )
  );
  assert.deepEqual(selected, accounts);
  const listed = await messages.runPromise(call(accountsList, {}));
  assert.deepEqual(listed.unanswered, []);
  assert.deepEqual(
    listed.accounts
      .toSorted((a, b) => a.id.localeCompare(b.id))
      .map(({ id, network, self, status }) => [
        id,
        network,
        self?.name,
        status,
      ]),
    numbers.map(({ login, phone }) => [
      `bridges:whatsapp:${login}`,
      "WhatsApp",
      phone,
      "connected",
    ])
  );
});

test("renaming work on the Connections page changes only its title and Messages still sends by id", async () => {
  const { addThree, bridge, browser, hub, messages, rows, w } =
    await connections();
  await addThree();
  const before = await messages.runPromise(call(accountsList, {}));
  const id = `bridges:whatsapp:${work.login}`;
  assert.ok(before.accounts.some((account) => account.id === id));
  assert.deepEqual(
    await browser.runPromise(
      call(stepsRename, { account: work.account, service, title: "Work phone" })
    ),
    { renamed: true }
  );
  assert.deepEqual(
    await rows(),
    connected.map((row) =>
      row.account === work.account ? { ...row, title: "Work phone" } : row
    )
  );
  await Promise.all(
    numbers.map(async ({ account, login }) => {
      const saved = await browser.runPromise(stepAccount(service, account));
      const kept = await bridge.runPromise(recordAtStart({ account, service }));
      assert.equal(Option.getOrUndefined(saved)?.identity.id, login);
      assert.equal(Option.getOrUndefined(kept)?.login, login);
    })
  );
  assert.deepEqual(await messages.runPromise(call(accountsList, {})), before);
  const chat = `bridges:${GROUP}`;
  const { shown } = await messages.runPromise(call(chatsGet, { chat }));
  const send = hub.approvedSend({
    ...shown,
    chat,
    from: id,
    text: "after rename",
  });
  await messages.runPromise(send);
  assert.deepEqual(
    w.hs.all().map((event) => event.room_id),
    [GROUP]
  );
});

test("an unscanned QR is a page step, not a saved account; a logout changes just its own row", async () => {
  const { add, bridge, browser, qr, rows, serviceRow, w } = await connections();
  await add(personal);
  await add(work);
  const loggedOut = w.wa.logins.find(({ id }) => id === work.login);
  assert.ok(loggedOut);
  loggedOut.state.state_event = "LOGGED_OUT";
  await bridge.runPromise(reportHealth);
  const waiting = await qr(club.account);
  const row = await serviceRow();
  assert.equal(rowLook(row, waiting.phase).label, "Waiting for you");
  assert.equal(
    doThis(waiting.phase, row.name),
    "Scan this QR code with WhatsApp on your phone."
  );
  assert.deepEqual(
    row.accounts
      .toSorted(byAccount)
      .map((account) => accountLook(account, true).label),
    ["Connected", "Needs sign-in"]
  );
  const kept = [
    {
      account: personal.account,
      name: personal.phone,
      title: personal.account,
      reason: undefined,
      status: "connected",
    },
    {
      account: work.account,
      name: work.phone,
      title: work.account,
      status: "needs_sign_in",
      reason: "WhatsApp signed this account out. Sign in again.",
    },
  ];
  assert.deepEqual(await rows(), kept);
  assert.deepEqual(await browser.runPromise(call(stepsCancel, waiting.next)), {
    cancelled: true,
  });
  assert.deepEqual(await rows(), kept);
  await add(club);
  const third = w.wa.logins.find(({ id }) => id === club.login);
  assert.ok(third);
  third.state.state_event = "BAD_CREDENTIALS";
  await bridge.runPromise(reportHealth);
  const retry = await qr(club.account);
  const beforeCancel = await rows();
  assert.deepEqual(beforeCancel, [
    {
      account: club.account,
      name: club.phone,
      title: club.account,
      status: "needs_sign_in",
      reason: "WhatsApp signed this account out. Sign in again.",
    },
    ...kept,
  ]);
  assert.deepEqual(await browser.runPromise(call(stepsCancel, retry.next)), {
    cancelled: true,
  });
  assert.deepEqual(await rows(), beforeCancel);
});

test("Connect shows why a second number needs separate rooms before it offers another QR", async () => {
  const { add, start, w } = await connections(false);
  await add(personal);
  const before = w.wa.recorded.length;
  assert.deepEqual(await start(work.account), {
    refused: {
      why: "This server is not set up for a second WhatsApp number yet.",
    },
  });
  assert.deepEqual(
    w.wa.recorded.slice(before).map(({ path }) => path),
    ["/whoami"]
  );
});

test("Connect shows the bridge login limit without starting another QR", async () => {
  const { add, start, w } = await connections();
  w.wa.permissions.maxLogins = 1;
  await add(work);
  assert.deepEqual(await start(club.account), {
    refused: {
      why: "WhatsApp has reached its account limit. Remove an existing account first.",
    },
  });
  assert.equal(w.wa.processes.size, 0);
});

test("a duplicate scan keeps the original name and Connect shows the Linked devices instructions", async () => {
  const { add, scan, rows } = await connections();
  await add(work);
  const before = await rows();
  assert.deepEqual(await scan({ ...work, account: club.account }), {
    refused: {
      why: "That WhatsApp number is already connected here as work. It now runs on the device you just linked. In WhatsApp on your phone, open Linked devices and remove the older of the two entries for this server.",
    },
  });
  assert.deepEqual(await rows(), before);
});

test("an approved send uses work's room and cannot follow it to another number", async () => {
  const { addThree, hub, messages, w } = await connections();
  await addThree();
  w.hs.setPortal(ROOM, "whatsapp", personal.login);
  const other = await messages.runPromise(
    call(chatsGet, { chat: `bridges:${ROOM}` })
  );
  assert.equal(other.chat.account, `bridges:whatsapp:${personal.login}`);
  const chat = `bridges:${GROUP}`;
  const { shown } = await messages.runPromise(call(chatsGet, { chat }));
  assert.equal(shown.from, `${work.phone} (bridges:whatsapp:${work.login})`);
  const input = { ...shown, chat, text: "sample" };
  const sent = await messages.runPromise(hub.approvedSend(input));
  assert.equal(sent.chat, chat);
  assert.deepEqual(
    w.hs.all().map((event) => event.room_id),
    [GROUP]
  );
  const changed = hub.approvedSend({ ...input, text: "another sample" });
  w.hs.setPortal(GROUP, "whatsapp", personal.login);
  const failure = await messages.runPromise(Effect.flip(changed));
  assert.ok(failure._tag === "NotWhatWasShown");
  assert.equal(failure.field, "from");
  assert.equal(failure.shown, `bridges:whatsapp:${work.login}`);
  assert.equal(failure.actual, `bridges:whatsapp:${personal.login}`);
  const writes = w.hs.recorded.filter(
    ({ method, path }) => method !== "GET" && path.includes("/rooms/")
  );
  assert.equal(writes.length, 1);
  const [only] = writes;
  assert.ok(only);
  assert.ok(
    only.path.startsWith(
      `/_matrix/client/v3/rooms/${encodeURIComponent(GROUP)}/send/m.room.message/`
    )
  );
  assert.deepEqual(only.body, { body: "sample", msgtype: "m.text" });
});
