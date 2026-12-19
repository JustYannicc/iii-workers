// Signing WhatsApp in as connect drives it, against a stand-in bridge's provisioning API: a QR code
// with its expiry, a new one when the bridge rotates it, done once scanned; a pairing code after
// the phone number; refused when the bridge gives up; forget logs the login out. Only connect may
// call the steps, and nothing a person typed or was shown reaches a wide event.
import assert from "node:assert/strict";

import { eventText, call } from "iii-effect";
import { test, vi } from "vitest";

import { cancel, forget, step } from "../src/contracts.ts";
import { resolved } from "../src/networks/network.ts";
import { shownFor } from "../src/sign-in-show.ts";
import type { SignIn } from "../src/sign-in-show.ts";
import { bridgeForRow } from "../src/sign-in.ts";
import { LOGIN, PAIRING, PHONE } from "./bridge.ts";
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
    /^WhatsApp did not take the sign-in: .*timed out/u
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
  const cancelled = await w.run(
    call(cancel, {
      account: "personal",
      service: WHATSAPP,
      sign_in_id: first.sign_in_id,
    }),
    "connect"
  );
  assert.ok(cancelled._tag === "Success");
  assert.deepEqual(cancelled.success, { cancelled: true });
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
    refused: { why: "no bridge here signs this network in" },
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
    refused: { why: "this sign-in ended; start again" },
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
    refused: { why: "this sign-in ended; start again" },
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
    bridge: undefined,
    codes: 0,
    fields: new Map(),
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

test("forget leaves a login another of connect's names still keeps: the same person signed in twice", async () => {
  const w = await world();
  const signIn = async (account: string) => {
    const first = await fromConnect(w, { account, service: WHATSAPP });
    assert.ok("sign_in_id" in first);
    await fromConnect(w, {
      account,
      service: WHATSAPP,
      sign_in_id: first.sign_in_id,
    });
    w.wa.scan(await heldAtBridge(w));
    await fromConnect(w, {
      account,
      service: WHATSAPP,
      sign_in_id: first.sign_in_id,
    });
  };
  await signIn("work");
  await signIn("second");
  // The network names the person's login the same both times.
  assert.deepEqual([...new Set(w.wa.logins.map((each) => each.id))], [LOGIN]);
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
