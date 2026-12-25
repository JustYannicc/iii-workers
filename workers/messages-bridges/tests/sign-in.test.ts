// Signing WhatsApp in as connect drives it, against a stand-in bridge's provisioning API: a QR code
// with its expiry, a new one when the bridge rotates it, done once scanned; a pairing code after
// the phone number; refused when the bridge gives up; forget logs the login out. A network keeps
// several accounts, each its own login; a live login is refused before any login starts, a number
// another name keeps is refused at done and never logged out, and a dead login is replaced at done. A login a
// sign-in started and abandoned is ended by its id in that flow; any other login no name keeps,
// one left by a logout without an answer or a worker that stopped included, is found and listed,
// never ended. A logout without an answer is not a sign-out. Only connect may call the steps, and nothing a person typed or was
// shown reaches a wide event.
import assert from "node:assert/strict";

import { MOST_QR_BYTES } from "connect/worker-steps";
import { Effect, Layer, Option, Schema } from "effect";
import { TestClock } from "effect/testing";
import { eventText, call } from "iii-effect";
import { stateGet, stateKeys, stateSet, stateTake } from "iii-effect/state";
import { onTestFinished, test, vi } from "vitest";

import { accountCheck, cancel, forget, step } from "../src/contracts.ts";
import { resolved } from "../src/networks/network.ts";
import { sweeping } from "../src/sign-in-registry.ts";
import { shownFor } from "../src/sign-in-show.ts";
import type { SignIn } from "../src/sign-in-show.ts";
import { bridgeForRow } from "../src/sign-in.ts";
import { LOGIN, PAIRING, PHONE } from "./bridge.ts";
import { cancelled } from "./cancelling.ts";
import { BRIDGE_SECRET, MATRIX_TOKEN, world } from "./world.ts";
import type { World } from "./world.ts";

const WHATSAPP = "messages-bridges-whatsapp";

const fromConnect = async (
  w: World,
  input: Parameters<typeof call<typeof step.input.Type, unknown, unknown>>[1]
) => {
  const result = await w.run(call(step, input), "connect");
  assert.ok(
    result._tag === "Success",
    `the step failed: ${JSON.stringify(result)}`
  );
  return result.success;
};

const secondsFromNow = (at: string) => (Date.parse(at) - Date.now()) / 1000;

/** Waits until the bridge holds a wait for what it shows. */
const heldAtBridge = async (w: World) => {
  await vi.waitFor(
    () => {
      assert.equal(w.wa.held().length, 1);
    },
    { timeout: 10_000 }
  );
  return w.wa.held()[0] ?? "";
};

test("a QR code with its expiry, the next one when the bridge rotates it, then done with the login's identity", async () => {
  const w = await world();
  const first = await fromConnect(w, {
    account: "personal",
    service: WHATSAPP,
  });
  assert.ok("show" in first && first.show === "qr");
  assert.equal(first.data, "QR-1-1");
  assert.ok(Math.abs(secondsFromNow(first.expires_at) - 60) < 5);
  // A code typed on the phone is offered beside it, as connect's contract says, by input alone.
  assert.deepEqual(first.instead, {
    input: { use: "code" },
    label: "Use a code instead",
  });
  const id = first.sign_in_id;

  // Asked again before anything changed: the same code, while the bridge waits in the background.
  const again = await fromConnect(w, {
    account: "personal",
    service: WHATSAPP,
    sign_in_id: id,
  });
  assert.deepEqual(again, first);
  const process = await heldAtBridge(w);

  w.wa.rotate(process, "QR-1-2");
  const rotated = await fromConnect(w, {
    account: "personal",
    service: WHATSAPP,
    sign_in_id: id,
  });
  assert.ok("show" in rotated && rotated.show === "qr");
  assert.equal(rotated.data, "QR-1-2");
  assert.ok(Math.abs(secondsFromNow(rotated.expires_at) - 20) < 5);

  await fromConnect(w, {
    account: "personal",
    service: WHATSAPP,
    sign_in_id: id,
  });
  w.wa.scan(await heldAtBridge(w));
  const done = await fromConnect(w, {
    account: "personal",
    service: WHATSAPP,
    sign_in_id: id,
  });
  assert.deepEqual(done, { done: { id: LOGIN, name: PHONE } });

  const text = eventText(w.events);
  for (const secret of [
    "QR-1-1",
    "QR-1-2",
    PHONE,
    MATRIX_TOKEN,
    BRIDGE_SECRET,
  ]) {
    assert.ok(!text.includes(secret), `${secret} reached a wide event`);
  }
  assert.ok(
    w.wa.recorded.every((each) => !JSON.stringify(each).includes(BRIDGE_SECRET))
  );
});

test("a pairing code: the phone number asked first, then the code to type", async () => {
  const w = await world();
  const asked = await fromConnect(w, {
    account: "personal",
    service: WHATSAPP,
    input: { use: "code" },
  });
  assert.ok("ask" in asked);
  assert.deepEqual(asked.ask, [
    {
      kind: "phone",
      label: "Phone number, with its country code",
      name: "phone-number",
    },
  ]);
  const shown = await fromConnect(w, {
    account: "personal",
    service: WHATSAPP,
    input: { "phone-number": PHONE },
    sign_in_id: asked.sign_in_id,
  });
  assert.ok("show" in shown && shown.show === "code");
  assert.equal(shown.code, PAIRING);
  assert.ok(Math.abs(secondsFromNow(shown.expires_at) - 180) < 5);
  assert.deepEqual(
    w.wa.recorded
      .filter((each) => each.path.startsWith("/login/"))
      .map((each) => [each.path, each.body]),
    [
      ["/login/flows", undefined],
      ["/login/start/phone", {}],
      [
        "/login/step/proc1/fi.mau.whatsapp.login.phone/user_input",
        { phone_number: PHONE },
      ],
    ]
  );
  const text = eventText(w.events);
  assert.ok(!text.includes(PHONE) && !text.includes(PAIRING));
});

test("asking for a code in place of the QR stops the QR's login at the bridge", async () => {
  const w = await world();
  const qr = await fromConnect(w, { account: "personal", service: WHATSAPP });
  assert.ok("sign_in_id" in qr);
  const asked = await fromConnect(w, {
    account: "personal",
    service: WHATSAPP,
    input: { use: "code" },
    sign_in_id: qr.sign_in_id,
  });
  assert.ok("ask" in asked && asked.sign_in_id === qr.sign_in_id);
  assert.ok(w.wa.recorded.some((each) => each.path === "/login/cancel/proc1"));
});

test("the bridge giving up is refused in plain words, and the sign-in is gone", async () => {
  const w = await world();
  const first = await fromConnect(w, {
    account: "personal",
    service: WHATSAPP,
  });
  assert.ok("sign_in_id" in first);
  await fromConnect(w, {
    account: "personal",
    service: WHATSAPP,
    sign_in_id: first.sign_in_id,
  });
  w.wa.timeOut(await heldAtBridge(w));
  const refused = await fromConnect(w, {
    account: "personal",
    service: WHATSAPP,
    sign_in_id: first.sign_in_id,
  });
  assert.ok("refused" in refused);
  assert.match(
    refused.refused.why,
    /^WhatsApp did not take the sign-in: it ran out of time or was stopped\.$/u
  );
  const gone = await fromConnect(w, {
    account: "personal",
    service: WHATSAPP,
    sign_in_id: first.sign_in_id,
  });
  assert.ok("refused" in gone);
  assert.match(gone.refused.why, /this sign-in ended; start again/u);
});

test("cancel stops a sign-in at the bridge; forget logs the account's login out", async () => {
  const w = await world();
  const first = await fromConnect(w, {
    account: "personal",
    service: WHATSAPP,
  });
  assert.ok("sign_in_id" in first);
  const answered = await w.run(
    call(cancel, {
      account: "personal",
      service: WHATSAPP,
      sign_in_id: first.sign_in_id,
    }),
    "connect"
  );
  assert.ok(answered._tag === "Success");
  assert.deepEqual(answered.success, { cancelled: true });
  assert.ok(w.wa.recorded.some((each) => each.path === "/login/cancel/proc1"));

  const second = await fromConnect(w, { account: "work", service: WHATSAPP });
  assert.ok("sign_in_id" in second);
  await fromConnect(w, {
    account: "work",
    service: WHATSAPP,
    sign_in_id: second.sign_in_id,
  });
  w.wa.scan(await heldAtBridge(w));
  await fromConnect(w, {
    account: "work",
    service: WHATSAPP,
    sign_in_id: second.sign_in_id,
  });
  assert.equal(w.wa.logins.length, 1);

  const forgotten = await w.run(
    call(forget, { account: "work", service: WHATSAPP }),
    "connect"
  );
  assert.ok(forgotten._tag === "Success");
  assert.deepEqual(forgotten.success, { forgotten: true });
  assert.equal(w.wa.logins.length, 0);
  assert.ok(w.wa.recorded.some((each) => each.path === `/logout/${LOGIN}`));
  const twice = await w.run(
    call(forget, { account: "work", service: WHATSAPP }),
    "connect"
  );
  assert.ok(twice._tag === "Success");
  assert.deepEqual(twice.success, { forgotten: false });
});

test("only connect calls the steps", async () => {
  const w = await world();
  const results = await Promise.all(
    ["messages", "harness"].map(
      async (caller) =>
        await w.run(
          call(step, { account: "personal", service: WHATSAPP }),
          caller
        )
    )
  );
  for (const result of results) {
    assert.ok(result._tag === "Failure");
    assert.equal(result.failure._tag, "NotConnect");
  }
  assert.deepEqual(w.wa.recorded, []);
});

test("each row's service picks its own network's bridge; a service with none is refused", async () => {
  const w = await world({ secondBridge: true });
  const refused = await fromConnect(w, {
    account: "personal",
    service: "messages-bridges-telegram",
  });
  assert.deepEqual(refused, {
    refused: { why: "This network can't be signed in on this machine." },
  });
  assert.deepEqual(w.wa.recorded, []);
  const shown = await fromConnect(w, {
    account: "personal",
    service: WHATSAPP,
  });
  assert.ok("show" in shown && shown.show === "qr");
  const whatsapp = {
    network: "whatsapp",
    secret: "secret://A",
    url: "http://127.0.0.1:1",
  };
  const signal = {
    network: "signal",
    secret: "secret://B",
    url: "http://127.0.0.1:2",
  };
  assert.equal(
    bridgeForRow([whatsapp, signal], "messages-bridges-signal"),
    signal
  );
  assert.equal(
    bridgeForRow([whatsapp, signal], "messages-bridges-whatsapp"),
    whatsapp
  );
  assert.equal(
    bridgeForRow([whatsapp, signal], "messages-bridges-x"),
    undefined
  );
});

test("a sign-in another row started is not this row's", async () => {
  const w = await world();
  const first = await fromConnect(w, {
    account: "personal",
    service: WHATSAPP,
  });
  assert.ok("sign_in_id" in first);
  const other = await fromConnect(w, {
    account: "personal",
    service: "messages-bridges-signal",
    sign_in_id: first.sign_in_id,
  });
  assert.deepEqual(other, {
    refused: { why: "this sign-in ended; start again." },
  });
});

test("a step connect cannot draw stops the login at the bridge once, and the sign-in is not replayed", async () => {
  const w = await world();
  w.wa.startWith((process) => ({
    cookies: { fields: [], url: "https://example.org/login" },
    login_id: process,
    step_id: "cookies",
    type: "cookies",
  }));
  const ended = await fromConnect(w, {
    account: "personal",
    service: WHATSAPP,
  });
  assert.ok("refused" in ended);
  assert.match(ended.refused.why, /browser/u);
  const cancels = () =>
    w.wa.recorded.filter((each) => each.path === "/login/cancel/proc1").length;
  assert.equal(cancels(), 1);
  const before = w.wa.recorded.length;
  // The sign-in id was never shown, so a step naming any id is refused without reaching the bridge.
  const again = await fromConnect(w, {
    account: "personal",
    service: WHATSAPP,
    sign_in_id: "proc1",
  });
  assert.deepEqual(again, {
    refused: { why: "this sign-in ended; start again." },
  });
  assert.equal(w.wa.recorded.length, before);
});

test("a bridge's refusal stops the login once, and a later step of it reaches the bridge no more", async () => {
  const w = await world();
  const first = await fromConnect(w, {
    account: "personal",
    service: WHATSAPP,
  });
  assert.ok("sign_in_id" in first);
  await fromConnect(w, {
    account: "personal",
    service: WHATSAPP,
    sign_in_id: first.sign_in_id,
  });
  w.wa.timeOut(await heldAtBridge(w));
  await fromConnect(w, {
    account: "personal",
    service: WHATSAPP,
    sign_in_id: first.sign_in_id,
  });
  const before = w.wa.recorded.length;
  await fromConnect(w, {
    account: "personal",
    service: WHATSAPP,
    sign_in_id: first.sign_in_id,
  });
  assert.equal(w.wa.recorded.length, before);
  assert.equal(
    w.wa.recorded.filter((each) => each.path.startsWith("/login/cancel/"))
      .length,
    1
  );
});

test("a choice is asked as text with its choices named, and only one of them is taken", async () => {
  const w = await world();
  w.wa.startWith((process) => ({
    login_id: process,
    step_id: "choose",
    type: "user_input",
    user_input: {
      fields: [
        {
          id: "phone_number",
          name: "How",
          options: ["sms", "call"],
          type: "select",
        },
      ],
    },
  }));
  const asked = await fromConnect(w, {
    account: "personal",
    service: WHATSAPP,
  });
  assert.ok("ask" in asked);
  assert.deepEqual(asked.ask, [
    {
      kind: "text",
      label: "Phone number, with its country code: one of sms, call",
      name: "phone-number",
    },
  ]);
  const again = await fromConnect(w, {
    account: "personal",
    input: { "phone-number": "fax" },
    service: WHATSAPP,
    sign_in_id: asked.sign_in_id,
  });
  assert.ok("ask" in again);
  assert.ok(!w.wa.recorded.some((each) => each.path.includes("/user_input")));
  await fromConnect(w, {
    account: "personal",
    input: { "phone-number": "sms" },
    service: WHATSAPP,
    sign_in_id: asked.sign_in_id,
  });
  assert.deepEqual(
    w.wa.recorded.find((each) => each.path.includes("/user_input"))?.body,
    { phone_number: "sms" }
  );
});

/** A login step asking one field of that name. */
const askedFor = (name: string) => ({
  login_id: "p",
  step_id: "s",
  type: "user_input",
  user_input: { fields: [{ id: "pin", name, type: "password" }] },
});

test("a network's module may refuse a field before it is shown, ending the sign-in", () => {
  const sign: SignIn = {
    account: "personal",
    atStart: Option.none(),
    bridge: undefined,
    codes: 0,
    fields: new Map(),
    made: new Set(),
    service: "messages-bridges-x",
    shown: undefined,
    startedAt: 0,
    step: undefined,
    waiting: undefined,
  };
  const network = resolved("x", {
    flow: () => "login",
    label: "X",
    network: "x",
    refuseField: (field) =>
      field.name === "Create your PIN code"
        ? "X wants a new PIN here, which this page does not set yet"
        : undefined,
  });
  assert.deepEqual(
    shownFor("id", sign, askedFor("Create your PIN code"), network),
    { end: "X wants a new PIN here, which this page does not set yet" }
  );
  assert.deepEqual(shownFor("id", sign, askedFor("Passcode"), network), {
    answer: {
      ask: [{ kind: "password", label: "Passcode", name: "pin" }],
      sign_in_id: "id",
    },
  });
});

/** Signs `account` in by its QR code; the person scanning is `login` at the network. */
const signIn = async (
  w: World,
  account: string,
  login = LOGIN,
  name = PHONE
) => {
  const first = await fromConnect(w, { account, service: WHATSAPP });
  assert.ok("sign_in_id" in first, JSON.stringify(first));
  await fromConnect(w, {
    account,
    service: WHATSAPP,
    sign_in_id: first.sign_in_id,
  });
  w.wa.scan(await heldAtBridge(w), login, name);
  return await fromConnect(w, {
    account,
    service: WHATSAPP,
    sign_in_id: first.sign_in_id,
  });
};

/**
 * What became of the account whose number was linked again: by done, the bridge has already put
 * the new device's session in that login's place (bridgev2/userlogin.go L195-262, whatsapp
 * login.go L406-424), and the device linked before stays in the phone's list.
 */
const RELINKED =
  "It now runs on the device you just linked. In WhatsApp on your phone, open Linked devices and remove the older of the two entries for this server.";

const ACCOUNTS = "messages-bridges-accounts";

const Kept = Schema.Struct({ login: Schema.String, network: Schema.String });

/** What is kept for each of the network's accounts, by name. */
const keptAccounts = async (w: World) => {
  const keys = await w.run(call(stateKeys, { scope: ACCOUNTS }));
  assert.ok(keys._tag === "Success");
  const pairs = await Promise.all(
    keys.success.keys.toSorted().map(async (key) => {
      const value = await w.run(call(stateGet, { key, scope: ACCOUNTS }));
      assert.ok(value._tag === "Success");
      return [key, Schema.decodeUnknownSync(Kept)(value.success)] as const;
    })
  );
  return Object.fromEntries(pairs);
};

/** Two more of the person's numbers, each a login of its own at the bridge. */
const SECOND = { login: "41790000077", phone: "+41 79 000 00 77" };
const THIRD = { login: "41790000088", phone: "+41 79 000 00 88" };

test("a network keeps several accounts side by side, each its own login, named in done by its own number", async () => {
  const w = await world({ receiver: LOGIN });
  assert.deepEqual(await signIn(w, "work"), {
    done: { id: LOGIN, name: PHONE },
  });
  assert.deepEqual(await signIn(w, "home", SECOND.login, SECOND.phone), {
    done: { id: SECOND.login, name: SECOND.phone },
  });
  assert.deepEqual(await signIn(w, "spare", THIRD.login, THIRD.phone), {
    done: { id: THIRD.login, name: THIRD.phone },
  });
  assert.deepEqual(await keptAccounts(w), {
    [`${WHATSAPP}/home`]: { login: SECOND.login, network: "whatsapp" },
    [`${WHATSAPP}/spare`]: { login: THIRD.login, network: "whatsapp" },
    [`${WHATSAPP}/work`]: { login: LOGIN, network: "whatsapp" },
  });
  // Nothing was logged out: each sign-in brought its own login.
  assert.deepEqual(
    w.wa.recorded.filter((each) => each.path.startsWith("/logout/")),
    []
  );
});

test("removing one of a network's accounts ends its login alone; the others stay kept and signed in", async () => {
  const w = await world({ receiver: LOGIN });
  await signIn(w, "work");
  await signIn(w, "home", SECOND.login, SECOND.phone);
  await signIn(w, "spare", THIRD.login, THIRD.phone);
  const forgotten = await w.run(
    call(forget, { account: "home", service: WHATSAPP }),
    "connect"
  );
  assert.ok(forgotten._tag === "Success", JSON.stringify(forgotten));
  assert.deepEqual(forgotten.success, { forgotten: true });
  assert.deepEqual(await keptAccounts(w), {
    [`${WHATSAPP}/spare`]: { login: THIRD.login, network: "whatsapp" },
    [`${WHATSAPP}/work`]: { login: LOGIN, network: "whatsapp" },
  });
  assert.deepEqual(
    w.wa.recorded
      .filter((each) => each.path.startsWith("/logout/"))
      .map((each) => each.path),
    [`/logout/${SECOND.login}`]
  );
});

test("a number another account already keeps, signed in under a second name, is refused naming that account, and never logged out", async () => {
  const w = await world({ receiver: LOGIN });
  await signIn(w, "work");
  const before = await keptAccounts(w);
  assert.deepEqual(await signIn(w, "home"), {
    refused: {
      why: `That WhatsApp number is already connected here as work. ${RELINKED}`,
    },
  });
  // The same login: it stays as it is, kept by its first name and signed in at the bridge.
  assert.deepEqual(await keptAccounts(w), before);
  assert.deepEqual(
    w.wa.recorded.filter((each) => each.path.startsWith("/logout/")),
    []
  );
  assert.deepEqual(
    w.wa.logins.map((each) => `${each.id} ${each.state.state_event}`),
    [`${LOGIN} CONNECTED`]
  );
});

/** The bridge's logins for the worker's user, each with its state. */
const loginsAt = (w: World) =>
  w.wa.logins.map((each) => `${each.id} ${each.state.state_event}`);

const OTHER = "41790000099";

/** The logouts the bridge was asked for, in order. */
const logoutsAt = (w: World) =>
  w.wa.recorded
    .filter((each) => each.path.startsWith("/logout/"))
    .map((each) => each.path);

test("signing in again under a name whose login is live is refused before any login starts; nothing is ended", async () => {
  const w = await world();
  await signIn(w, "main");
  const before = await keptAccounts(w);
  const asked = w.wa.recorded.length;

  const again = await fromConnect(w, { account: "main", service: WHATSAPP });
  assert.deepEqual(again, {
    refused: {
      why: "this WhatsApp account is signed in and working; it needs no new sign-in.",
    },
  });
  // Only the bridge's report of its logins was read: no login started, nothing logged out.
  assert.deepEqual(
    w.wa.recorded.slice(asked).map((each) => `${each.method} ${each.path}`),
    ["GET /whoami"]
  );
  assert.deepEqual(await keptAccounts(w), before);
  assert.deepEqual(loginsAt(w), [`${LOGIN} CONNECTED`]);
});

/** What the bridge says of a phone WhatsApp has not seen for twelve days (phoneping.go). */
const UNSEEN = {
  error: "wa-phone-offline",
  state_event: "TRANSIENT_DISCONNECT",
  timestamp: Date.parse("2026-12-20T08:00:00.000Z") / 1000,
};

test("a login WhatsApp is about to unlink is linked again by the same phone: the name keeps it and nothing is logged out", async () => {
  const w = await world();
  await signIn(w, "main");
  const [login] = w.wa.logins;
  assert.ok(login !== undefined);
  login.state = UNSEEN;
  assert.deepEqual(await signIn(w, "main"), {
    done: { id: LOGIN, name: PHONE },
  });
  assert.deepEqual(await keptAccounts(w), {
    [`${WHATSAPP}/main`]: { login: LOGIN, network: "whatsapp" },
  });
  assert.equal(
    w.wa.recorded.some((each) => each.path.startsWith("/logout/")),
    false
  );
});

test("another phone never takes the place of a login WhatsApp is about to unlink: it is refused, and the old one stays", async () => {
  const w = await world({ receiver: LOGIN });
  await signIn(w, "main");
  const [login] = w.wa.logins;
  assert.ok(login !== undefined);
  login.state = UNSEEN;
  const other = await signIn(w, "main", OTHER);
  assert.deepEqual(other, {
    refused: {
      why: "That was another WhatsApp number. The one connected here still works and stays; remove it first to use another.",
    },
  });
  assert.deepEqual(await keptAccounts(w), {
    [`${WHATSAPP}/main`]: { login: LOGIN, network: "whatsapp" },
  });
  assert.ok(w.wa.logins.some(({ id }) => id === LOGIN));
  assert.deepEqual(
    w.wa.recorded
      .filter((each) => each.path.startsWith("/logout/"))
      .map((each) => each.path),
    [`/logout/${OTHER}`]
  );
});

test("a name whose login needs the person signs in again as another login: the old one is ended at done, and forget then ends the new one", async () => {
  const w = await world({ receiver: LOGIN });
  await signIn(w, "main");
  const [old] = w.wa.logins;
  assert.ok(old !== undefined);
  old.state = { state_event: "LOGGED_OUT" };

  // Signed in again, but with another phone: the name takes the new login, the old one is ended.
  assert.deepEqual(await signIn(w, "main", OTHER), {
    done: { id: OTHER, name: PHONE },
  });
  assert.deepEqual(loginsAt(w), [`${OTHER} CONNECTED`]);
  assert.deepEqual(await keptAccounts(w), {
    [`${WHATSAPP}/main`]: { login: OTHER, network: "whatsapp" },
  });

  // Connect refuses the new identity under this name and forgets it: nothing is left at the bridge.
  const forgotten = await w.run(
    call(forget, { account: "main", service: WHATSAPP }),
    "connect"
  );
  assert.ok(forgotten._tag === "Success");
  assert.deepEqual(forgotten.success, { forgotten: true });
  assert.deepEqual(loginsAt(w), []);
  assert.deepEqual(await keptAccounts(w), {});
  assert.deepEqual(
    w.wa.recorded
      .filter((each) => each.path.startsWith("/logout/"))
      .map((each) => each.path),
    [`/logout/${LOGIN}`, `/logout/${OTHER}`]
  );
});

test("a logout the bridge refuses or does not answer is not a sign-out: forget fails and the name stays kept for a retry", async () => {
  const w = await world();
  await signIn(w, "main");
  const kept = await keptAccounts(w);
  const notSignedOut = async (status: number) => {
    w.wa.logoutFails.status = status;
    const failed = await w.run(
      call(forget, { account: "main", service: WHATSAPP }),
      "connect"
    );
    assert.ok(
      failed._tag === "Failure" && failed.failure._tag === "StepUnavailable",
      JSON.stringify(failed)
    );
    assert.deepEqual(await keptAccounts(w), kept);
    assert.deepEqual(loginsAt(w), [`${LOGIN} CONNECTED`]);
  };
  // Refused outright, and not answered (the bridge in trouble).
  await notSignedOut(403);
  await notSignedOut(503);
  w.wa.logoutFails.status = undefined;
  const retried = await w.run(
    call(forget, { account: "main", service: WHATSAPP }),
    "connect"
  );
  assert.ok(retried._tag === "Success");
  assert.deepEqual(retried.success, { forgotten: true });
  assert.deepEqual(loginsAt(w), []);
  assert.deepEqual(await keptAccounts(w), {});
});

test("a finished login iii's state cannot keep is ended at the bridge before the failure is answered", async () => {
  const w = await world();
  const first = await fromConnect(w, { account: "main", service: WHATSAPP });
  assert.ok("sign_in_id" in first);
  await fromConnect(w, {
    account: "main",
    service: WHATSAPP,
    sign_in_id: first.sign_in_id,
  });
  w.wa.scan(await heldAtBridge(w));
  w.stateDown.add("state::compare-and-set");
  w.stateDown.add("state::set");
  const done = await w.run(
    call(step, {
      account: "main",
      service: WHATSAPP,
      sign_in_id: first.sign_in_id,
    }),
    "connect"
  );
  assert.ok(
    done._tag === "Failure" && done.failure._tag === "StepUnavailable",
    JSON.stringify(done)
  );
  assert.deepEqual(loginsAt(w), []);
  assert.ok(w.wa.recorded.some((each) => each.path === `/logout/${LOGIN}`));
  assert.deepEqual(await keptAccounts(w), {});
});

/** A QR step whose code is one byte longer than connect's page draws. */
const tooLong = (process: string) => ({
  display_and_wait: { data: "Q".repeat(MOST_QR_BYTES + 1), type: "qr" },
  login_id: process,
  step_id: "qr",
  type: "display_and_wait",
});

test("a QR code longer than connect's page draws goes as the bridge gave it, with the code flow offered beside it", async () => {
  assert.equal(MOST_QR_BYTES, 331);
  const w = await world();
  w.wa.startWith(tooLong);
  const first = await fromConnect(w, { account: "main", service: WHATSAPP });
  assert.ok("show" in first && first.show === "qr", JSON.stringify(first));
  assert.equal(first.data, "Q".repeat(MOST_QR_BYTES + 1));
  // Connect checks it against what its page draws, and takes this for one too long.
  assert.deepEqual(first.instead, {
    input: { use: "code" },
    label: "Use a code instead",
  });
  assert.ok(
    !w.wa.recorded.some((each) => each.path.startsWith("/login/cancel/"))
  );
});

test("a QR code longer than connect's page draws goes as it is where the network has no code: connect refuses it in its own words", () => {
  const sign: SignIn = {
    account: "personal",
    atStart: Option.none(),
    bridge: undefined,
    codes: 0,
    fields: new Map(),
    made: new Set(),
    offersCode: false,
    service: "messages-bridges-x",
    shown: undefined,
    startedAt: 0,
    step: undefined,
    waiting: undefined,
  };
  const network = resolved("x", { flow: () => "qr", label: "X", network: "x" });
  const shown = shownFor("id", sign, tooLong("p"), network);
  assert.ok("answer" in shown && "show" in shown.answer, JSON.stringify(shown));
  assert.equal(shown.answer.show, "qr");
  assert.equal("instead" in shown.answer, false);
});

/** A step of a sign-in as connect asks it, its answer whatever it is. */
const stepOf = async (
  w: World,
  account: string,
  signInId: string,
  input?: { use: "code" }
) =>
  await fromConnect(
    w,
    input === undefined
      ? { account, service: WHATSAPP, sign_in_id: signInId }
      : { account, input, service: WHATSAPP, sign_in_id: signInId }
  );

/** Starts a sign-in and leaves its QR waiting at the bridge; its id and the bridge's process. */
const waitingAtBridge = async (w: World, account: string) => {
  const first = await fromConnect(w, { account, service: WHATSAPP });
  assert.ok("sign_in_id" in first, JSON.stringify(first));
  await stepOf(w, account, first.sign_in_id);
  return { id: first.sign_in_id, process: await heldAtBridge(w) };
};

test("two sign-ins of one name: the first to finish is kept and stays live; the second is refused and its login ended", async () => {
  const w = await world();
  const first = await fromConnect(w, { account: "main", service: WHATSAPP });
  const second = await fromConnect(w, { account: "main", service: WHATSAPP });
  assert.ok("sign_in_id" in first && "sign_in_id" in second);

  await stepOf(w, "main", first.sign_in_id);
  w.wa.scan(await heldAtBridge(w));
  assert.deepEqual(await stepOf(w, "main", first.sign_in_id), {
    done: { id: LOGIN, name: PHONE },
  });

  await stepOf(w, "main", second.sign_in_id);
  w.wa.scan(await heldAtBridge(w), OTHER);
  assert.deepEqual(await stepOf(w, "main", second.sign_in_id), {
    refused: {
      why: "this WhatsApp account was signed in another way while this sign-in went on; start again.",
    },
  });
  assert.deepEqual(loginsAt(w), [`${LOGIN} CONNECTED`]);
  assert.deepEqual(await keptAccounts(w), {
    [`${WHATSAPP}/main`]: { login: LOGIN, network: "whatsapp" },
  });
});

test("a scan that lands as the person switches to a code is ended, and the code goes on", async () => {
  const w = await world();
  const { id, process } = await waitingAtBridge(w, "main");
  w.wa.scan(process);
  const asked = await stepOf(w, "main", id, { use: "code" });
  assert.ok("ask" in asked, JSON.stringify(asked));
  assert.deepEqual(loginsAt(w), []);
  assert.deepEqual(logoutsAt(w), [`/logout/${LOGIN}`]);
  assert.deepEqual(await keptAccounts(w), {});
});

test("a scan that lands as the sign-in is cancelled is ended", async () => {
  const w = await world();
  const { id, process } = await waitingAtBridge(w, "main");
  w.wa.scan(process);
  await cancelled(
    w,
    { account: "main", service: WHATSAPP, sign_in_id: id },
    async () => {
      await vi.waitFor(() => {
        assert.deepEqual(loginsAt(w), []);
      });
    }
  );
  assert.deepEqual(logoutsAt(w), [`/logout/${LOGIN}`]);
});

test("a scan that lands on a sign-in nobody finished is ended when the sign-in is let go of", async () => {
  const w = await world();
  const { id, process } = await waitingAtBridge(w, "main");
  w.wa.scan(process);
  onTestFinished(() => {
    vi.useRealTimers();
  });
  vi.setSystemTime(Date.now() + 31 * 60 * 1000);
  assert.deepEqual(await stepOf(w, "main", id), {
    refused: { why: "this sign-in ended; start again." },
  });
  assert.deepEqual(loginsAt(w), []);
  assert.deepEqual(logoutsAt(w), [`/logout/${LOGIN}`]);
});

test("a logout answered 404 while the bridge still lists the login is not a sign-out: forget fails and the name stays kept", async () => {
  const w = await world();
  await signIn(w, "main");
  const kept = await keptAccounts(w);
  w.wa.logoutFails.status = 404;
  const failed = await w.run(
    call(forget, { account: "main", service: WHATSAPP }),
    "connect"
  );
  assert.ok(
    failed._tag === "Failure" && failed.failure._tag === "StepUnavailable",
    JSON.stringify(failed)
  );
  assert.deepEqual(await keptAccounts(w), kept);
  assert.deepEqual(loginsAt(w), [`${LOGIN} CONNECTED`]);
});

/** Puts a network's claim in iii's state as another name's, as one left behind. */
/** A record of the per-network claim from before a network kept several accounts. */
const claimedBy = async (w: World, account: string) => {
  const held = await w.run(
    call(stateSet, {
      key: WHATSAPP,
      scope: "messages-bridges-networks",
      value: { account },
    })
  );
  assert.ok(held._tag === "Success");
};

test("two names finishing a sign-in of the same number at once: the first is kept, the second refused in plain words, and the login is not logged out", async () => {
  const w = await world({ receiver: LOGIN });
  const main = await waitingAtBridge(w, "main");
  w.wa.scan(main.process);
  const other = await waitingAtBridge(w, "other");
  w.wa.scan(other.process);
  // Both logins finished at the bridge before either was kept: the same login, twice.
  assert.deepEqual(await stepOf(w, "main", main.id), {
    done: { id: LOGIN, name: PHONE },
  });
  assert.deepEqual(await stepOf(w, "other", other.id), {
    refused: {
      why: `That WhatsApp number is already connected here as main. ${RELINKED}`,
    },
  });
  assert.deepEqual(await keptAccounts(w), {
    [`${WHATSAPP}/main`]: { login: LOGIN, network: "whatsapp" },
  });
  assert.deepEqual(logoutsAt(w), []);
  assert.deepEqual(loginsAt(w), [`${LOGIN} CONNECTED`]);
});

/** Runs the sweep as the worker starts it, until it waits for its next turn. */
const sweptAtStart = async (w: World) => {
  const swept = await w.run(
    Effect.scoped(
      Effect.gen(function* starting() {
        const clock = yield* TestClock.testClockWith(Effect.succeed);
        yield* Layer.build(sweeping);
        yield* Effect.promise(async () => {
          await vi.waitFor(
            () => {
              const { sleeps, timestamp } = clock.stateUnsafe();
              assert.ok(
                sleeps.some(([until]) => until === timestamp + 30 * 60 * 1000)
              );
            },
            { timeout: 10_000 }
          );
        });
      })
    ).pipe(Effect.provide(TestClock.layer()))
  );
  assert.equal(swept._tag, "Success", JSON.stringify(swept));
};

/** The engine's name for a person's `iii call`. */
const CLI = "iii-cli:call";

/** What the account check answers about logins found at the bridges. */
const foundAt = async (w: World) => {
  const checked = await w.run(call(accountCheck, {}), CLI);
  assert.ok(checked._tag === "Success", JSON.stringify(checked));
  return checked.success;
};

test("a scan with no step after it is ended by its id once the sign-in is past its time and let go of", async () => {
  const w = await world();
  const { process } = await waitingAtBridge(w, "main");
  w.wa.scan(process);
  onTestFinished(() => {
    vi.useRealTimers();
  });
  vi.setSystemTime(Date.now() + 31 * 60 * 1000);
  await sweptAtStart(w);
  assert.deepEqual(loginsAt(w), []);
  assert.deepEqual(logoutsAt(w), [`/logout/${LOGIN}`]);
});

test("the same phone signing in again: a cancel while the second sign-in is held at its keep leaves the login alone, and the second keeps it", async () => {
  const w = await world({ receiver: LOGIN });
  const first = await waitingAtBridge(w, "main");
  w.wa.scan(first.process);
  const second = await waitingAtBridge(w, "main");
  w.wa.scan(second.process);
  // The second sign-in's keep is held at its first compare-and-set, under the bridge's lock.
  w.holdSwaps.on = true;
  const keeping = stepOf(w, "main", second.id);
  await vi.waitFor(
    () => {
      assert.equal(w.heldSwaps.length, 1);
    },
    { timeout: 10_000 }
  );
  w.holdSwaps.on = false;
  // The first is cancelled meanwhile: its logout waits for the lock, then finds another sign-in.
  const cancelling = w.run(
    call(cancel, { account: "main", service: WHATSAPP, sign_in_id: first.id }),
    "connect"
  );
  w.letSwapsGo();
  assert.deepEqual(await keeping, { done: { id: LOGIN, name: PHONE } });
  const answered = await cancelling;
  assert.ok(answered._tag === "Success", JSON.stringify(answered));
  assert.deepEqual(logoutsAt(w), []);
  assert.deepEqual(loginsAt(w), [`${LOGIN} CONNECTED`]);
  assert.deepEqual(await keptAccounts(w), {
    [`${WHATSAPP}/main`]: { login: LOGIN, network: "whatsapp" },
  });
});

test("a second sign-in of the same phone begins only once the cancelled one's login is logged out, and is kept", async () => {
  const w = await world({ receiver: LOGIN });
  const first = await waitingAtBridge(w, "main");
  w.wa.scan(first.process);
  // The first sign-in's logout reaches the bridge and is held there, then answered 503.
  w.wa.holdLogouts.on = true;
  w.wa.logoutFails.status = 503;
  const starts = () =>
    w.wa.recorded.filter(({ path }) => path.startsWith("/login/start/")).length;
  await cancelled(
    w,
    { account: "main", service: WHATSAPP, sign_in_id: first.id },
    async () => {
      await vi.waitFor(() => {
        assert.equal(w.wa.heldLogouts.length, 1);
      });
      const second = waitingAtBridge(w, "main");
      // Long enough for a sign-in that waits for nobody to have begun.
      await vi
        .waitFor(
          () => {
            assert.equal(starts(), 2);
          },
          { timeout: 500 }
        )
        .catch(() => {});
      assert.equal(starts(), 1);
      w.wa.holdLogouts.on = false;
      w.wa.letLogoutsGo();
      await vi.waitFor(() => {
        assert.equal(logoutsAt(w).length, 2);
      });
      w.wa.logoutFails.status = undefined;
      const { id, process } = await second;
      assert.deepEqual(loginsAt(w), []);
      w.wa.scan(process);
      assert.deepEqual(await stepOf(w, "main", id), {
        done: { id: LOGIN, name: PHONE },
      });
    }
  );
  assert.deepEqual(loginsAt(w), [`${LOGIN} CONNECTED`]);
  assert.deepEqual([...w.wa.linked.values()], [LOGIN]);
  assert.deepEqual(await keptAccounts(w), {
    [`${WHATSAPP}/main`]: { login: LOGIN, network: "whatsapp" },
  });
});

test("a dead login replaced at done while another sign-in is at the bridge is left, found, and the keep goes on", async () => {
  const w = await world({ receiver: LOGIN });
  await signIn(w, "main");
  const [old] = w.wa.logins;
  assert.ok(old !== undefined);
  old.state = { state_event: "LOGGED_OUT" };
  // Another sign-in of the same name is under way at the bridge.
  const other = await fromConnect(w, { account: "main", service: WHATSAPP });
  assert.ok("sign_in_id" in other);
  assert.deepEqual(await signIn(w, "main", OTHER), {
    done: { id: OTHER, name: PHONE },
  });
  assert.deepEqual(logoutsAt(w), []);
  assert.deepEqual(await keptAccounts(w), {
    [`${WHATSAPP}/main`]: { login: OTHER, network: "whatsapp" },
  });
  const checked = await foundAt(w);
  assert.deepEqual(checked.found.logins, [
    { identity: PHONE, login: LOGIN, network: "whatsapp" },
  ]);
});

test("a login whose in-flow logout the bridge does not answer is tried again, then left found and listed, never silently gone", async () => {
  const w = await world();
  const { id, process } = await waitingAtBridge(w, "main");
  w.wa.scan(process);
  w.stateDown.add("state::compare-and-set");
  w.wa.logoutFails.status = 503;
  const done = await w.run(
    call(step, { account: "main", service: WHATSAPP, sign_in_id: id }),
    "connect"
  );
  assert.ok(done._tag === "Failure", JSON.stringify(done));
  // The first logout and two more tries.
  assert.deepEqual(logoutsAt(w), [
    `/logout/${LOGIN}`,
    `/logout/${LOGIN}`,
    `/logout/${LOGIN}`,
  ]);
  w.stateDown.delete("state::compare-and-set");
  w.wa.logoutFails.status = undefined;
  assert.deepEqual(loginsAt(w), [`${LOGIN} CONNECTED`]);
  const checked = await foundAt(w);
  assert.deepEqual(checked.found.logins, [
    { identity: PHONE, login: LOGIN, network: "whatsapp" },
  ]);
  // The sweep logs nothing out: it stays found until the person removes it.
  await sweptAtStart(w);
  assert.deepEqual(loginsAt(w), [`${LOGIN} CONNECTED`]);
  assert.equal(logoutsAt(w).length, 3);
});

test("a login left by a worker that stopped mid-sign-in, which nothing in memory holds, is found and not logged out", async () => {
  const w = await world();
  // The bridge finished a login whose sign-in this worker no longer holds (it restarted).
  w.wa.logins.push({
    id: OTHER,
    name: PHONE,
    state: { state_event: "CONNECTED" },
  });
  await sweptAtStart(w);
  assert.deepEqual(loginsAt(w), [`${OTHER} CONNECTED`]);
  assert.deepEqual(logoutsAt(w), []);
  const checked = await foundAt(w);
  assert.equal(checked.ok, true);
  assert.deepEqual(checked.found.logins, [
    { identity: PHONE, login: OTHER, network: "whatsapp" },
  ]);
});

test("a claim left in iii's state from when a network kept one account blocks nothing: another name signs in and is kept", async () => {
  const w = await world();
  await claimedBy(w, "other");
  assert.deepEqual(await signIn(w, "main"), {
    done: { id: LOGIN, name: PHONE },
  });
  assert.deepEqual(await keptAccounts(w), {
    [`${WHATSAPP}/main`]: { login: LOGIN, network: "whatsapp" },
  });
});

test("the sweep logs nothing out: a login no name keeps and nothing in memory holds is found by every sweep, first or later, and the account check lists it apart from ok", async () => {
  const w = await world();
  await sweptAtStart(w);
  w.wa.logins.push({
    id: "found-here",
    name: "+41 79 555 01 02",
    state: { state_event: "CONNECTED" },
  });
  await sweptAtStart(w);
  await sweptAtStart(w);
  assert.deepEqual(loginsAt(w), ["found-here CONNECTED"]);
  assert.deepEqual(logoutsAt(w), []);
  const checked = await foundAt(w);
  assert.equal(checked.ok, true);
  assert.deepEqual(checked.found, {
    count: 1,
    logins: [
      {
        identity: "+41 79 555 01 02",
        login: "found-here",
        network: "whatsapp",
      },
    ],
    unchecked: [],
  });
  assert.ok(!eventText(w.events).includes("+41 79 555 01 02"));
  assert.ok(!eventText(w.events).includes("found-here"));
});

test("a kept name whose record is lost is not logged out: its login is found and listed", async () => {
  const w = await world();
  await signIn(w, "main");
  const lost = await w.run(
    call(stateTake, { key: `${WHATSAPP}/main`, scope: ACCOUNTS })
  );
  assert.ok(lost._tag === "Success");
  await sweptAtStart(w);
  await sweptAtStart(w);
  assert.deepEqual(loginsAt(w), [`${LOGIN} CONNECTED`]);
  assert.deepEqual(logoutsAt(w), []);
  const checked = await foundAt(w);
  assert.equal(checked.ok, true);
  assert.deepEqual(checked.found.logins, [
    { identity: PHONE, login: LOGIN, network: "whatsapp" },
  ]);
});

test("forget leaves a login another of connect's names still keeps: two names kept for one login before one network kept one account", async () => {
  const w = await world();
  await signIn(w, "work");
  // As a worker from before kept them: the same person signed in under a second name.
  const shared = await w.run(
    call(stateSet, {
      key: `${WHATSAPP}/second`,
      scope: ACCOUNTS,
      value: { login: LOGIN, network: "whatsapp" },
    })
  );
  assert.ok(shared._tag === "Success");
  const kept = await w.run(
    call(forget, { account: "second", service: WHATSAPP }),
    "connect"
  );
  assert.ok(kept._tag === "Success");
  assert.deepEqual(kept.success, { forgotten: false });
  assert.equal(
    w.wa.recorded.some((each) => each.path === `/logout/${LOGIN}`),
    false
  );
  const gone = await w.run(
    call(forget, { account: "work", service: WHATSAPP }),
    "connect"
  );
  assert.ok(gone._tag === "Success");
  assert.deepEqual(gone.success, { forgotten: true });
  assert.ok(w.wa.recorded.some((each) => each.path === `/logout/${LOGIN}`));
});

test("a code asked for while a step waits at the bridge for the QR goes on; the waiting step does not end the sign-in", async () => {
  const w = await world();
  const first = await fromConnect(w, {
    account: "personal",
    service: WHATSAPP,
  });
  assert.ok("show" in first && first.show === "qr");
  const id = first.sign_in_id;
  // A step that waits at the bridge for what the QR leads to, still on its way.
  const waiting = fromConnect(w, {
    account: "personal",
    service: WHATSAPP,
    sign_in_id: id,
  });
  await heldAtBridge(w);
  const asked = await fromConnect(w, {
    account: "personal",
    input: { use: "code" },
    service: WHATSAPP,
    sign_in_id: id,
  });
  assert.ok("ask" in asked, JSON.stringify(asked));
  const stale = await waiting;
  assert.equal("refused" in stale, false, JSON.stringify(stale));
  const shown = await fromConnect(w, {
    account: "personal",
    input: { "phone-number": PHONE },
    service: WHATSAPP,
    sign_in_id: id,
  });
  assert.ok("show" in shown && shown.show === "code", JSON.stringify(shown));
});
