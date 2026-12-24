import assert from "node:assert/strict";

import { Effect, Fiber, Layer } from "effect";
import { TestClock } from "effect/testing";
import { call, eventText } from "iii-effect";
import { test, vi } from "vitest";

import { plain } from "../../../connect/src/steps-words.ts";
import { accounts, cancel, chats, forget, step } from "../../src/contracts.ts";
import { networkOf } from "../../src/networks/index.ts";
import { selfOf } from "../../src/portals.ts";
import { signInFor, signInsHeld } from "../../src/sign-in-registry.ts";
import { keptAccounts } from "../../src/sign-in-state.ts";
import { GROUP, ROOM, USER } from "../homeserver.ts";
import { BRIDGE_SECRET, world } from "../world.ts";
import type { World } from "../world.ts";
import { qrData, telegramBridge } from "./telegram-bridge.ts";
import type { Identity } from "./telegram-bridge.ts";

const service = "messages-bridges-telegram";
const PASSWORD = "made-up two-step password";
const CODE = "24680";
const NUMBER = "+12025550123";
const first = {
  id: "700000001",
  name: "made_up_one",
  profile: { name: "Made Up", phone: NUMBER, username: "made_up_one" },
};
const second = {
  id: "700000002",
  name: "+12025550124",
  profile: { name: "Second Fixture", phone: "+12025550124" },
};

const setup = async () => {
  const bridge = telegramBridge(BRIDGE_SECRET);
  const w = await world({
    secondBridge: bridge.handle,
    secondNetwork: "telegram",
  });
  const advance = async (input: Omit<typeof step.input.Type, "service">) => {
    const answer = await w.run(call(step, { ...input, service }), "connect");
    assert.ok(answer._tag === "Success", JSON.stringify(answer));
    return answer.success;
  };
  const start = async (account: string) => {
    const shown = await advance({ account });
    assert.ok("show" in shown && shown.show === "qr");
    return { account, sign_in_id: shown.sign_in_id };
  };
  const link = async (account: string, identity: Identity) => {
    const sign = await start(account);
    bridge.next.push(identity);
    return await advance(sign);
  };
  return { advance, bridge, link, start, w };
};

type Answer = typeof step.output.Type;

/** The one field asked now: its name, for the answer, and how it is asked. */
const asked = (answer: Answer) => {
  assert.ok("ask" in answer, JSON.stringify(answer));
  assert.equal(answer.ask.length, 1);
  const [field] = answer.ask;
  assert.ok(field);
  assert.ok(plain(field.label, about));
  return { ...field, sign_in_id: answer.sign_in_id };
};

const about = {
  id: service,
  kept: "on_machine",
  name: "Telegram",
  worker: "messages-bridges",
} as const;

const whyOf = (answer: Answer) => {
  assert.ok("refused" in answer, JSON.stringify(answer));
  const { why } = answer.refused;
  assert.ok(plain(why, about), why);
  assert.doesNotMatch(why, /FI\.MAU|M_LIMIT|\d{3}/u);
  return why;
};

const keptNow = async (w: World) => {
  const kept = await w.run(keptAccounts);
  assert.ok(kept._tag === "Success");
  return kept.success;
};

const nothingSaid = (w: World, ...values: readonly string[]) => {
  assert.ok(w.events.length > 0);
  for (const value of values) {
    assert.ok(!eventText(w.events).includes(value), value);
  }
};

test("Telegram shows a QR code with a code to type beside it, takes the next one, and names the account by its username", async () => {
  const { advance, bridge, w } = await setup();
  const shown = await advance({ account: "home" });
  assert.ok("show" in shown && shown.show === "qr");
  assert.equal(shown.data, qrData(1));
  assert.deepEqual(shown.instead?.input, { use: "code" });
  const sign = { account: "home", sign_in_id: shown.sign_in_id };
  bridge.next.push("rotate");
  const next = await advance(sign);
  assert.ok("show" in next && next.show === "qr");
  assert.equal(next.data, qrData(2));
  bridge.next.push(first);
  assert.deepEqual(await advance(sign), {
    done: { id: first.id, name: "@made_up_one" },
  });
  assert.deepEqual(bridge.started, ["qr"]);
  nothingSaid(w, first.id, first.name, NUMBER, qrData(1), qrData(2));
});

test("two-step verification asks for the password after the QR code, and again when it was wrong", async () => {
  const { advance, bridge, start, w } = await setup();
  const sign = await start("home");
  bridge.next.push("ask_password");
  const password = asked(await advance(sign));
  assert.equal(password.kind, "password");
  assert.match(password.label, /two-step/u);
  bridge.next.push("wrong");
  const again = asked(
    await advance({ ...sign, input: { [password.name]: "not it" } })
  );
  assert.equal(again.kind, "password");
  assert.match(again.label, /not right/u);
  assert.equal(again.name, password.name);
  bridge.next.push(first);
  assert.ok(
    "done" in (await advance({ ...sign, input: { [again.name]: PASSWORD } }))
  );
  assert.deepEqual(bridge.submitted, [
    { "fi.mau.telegram.login.password": "not it" },
    { "fi.mau.telegram.login.password": PASSWORD },
  ]);
  nothingSaid(w, PASSWORD, "not it", first.id);
});

test("a code in place of the QR code asks the number, the code and the password, each again when wrong", async () => {
  const { advance, bridge, start, w } = await setup();
  const qr = await start("home");
  const phone = asked(await advance({ ...qr, input: { use: "code" } }));
  assert.equal(phone.kind, "phone");
  assert.deepEqual(bridge.started, ["qr", "phone"]);
  assert.equal(bridge.cancelled.length, 1);
  const sign = { account: "home", sign_in_id: phone.sign_in_id };
  const answer = async (field: { readonly name: string }, value: string) =>
    asked(await advance({ ...sign, input: { [field.name]: value } }));
  bridge.next.push("wrong");
  const phoneAgain = await answer(phone, "123");
  assert.match(phoneAgain.label, /country code/u);
  assert.notEqual(phoneAgain.label, phone.label);
  const code = await answer(phoneAgain, NUMBER);
  assert.equal(code.kind, "code");
  bridge.next.push("wrong");
  const codeAgain = await answer(code, "11111");
  assert.match(codeAgain.label, /not right/u);
  bridge.next.push("ask_password");
  const password = await answer(codeAgain, CODE);
  assert.equal(password.kind, "password");
  bridge.next.push(first);
  assert.ok(
    "done" in (await advance({ ...sign, input: { [password.name]: PASSWORD } }))
  );
  nothingSaid(w, NUMBER, CODE, PASSWORD, first.id);
});

// login.go:55-92,105-148.
for (const [status, code, advice] of [
  [400, "M_LIMIT_EXCEEDED", /limiting.*Wait/u],
  [400, "FI.MAU.TELEGRAM.API_ID_INVALID", /not set up/u],
  [400, "FI.MAU.TELEGRAM.LOGIN_EMAIL_REQUIRED", /QR code/u],
  [400, "FI.MAU.TELEGRAM.PHONE_CODE_EXPIRED", /ran out/u],
  [400, "FI.MAU.TELEGRAM.PHONE_NUMBER_BANNED", /blocked.*does not help/u],
  [400, "FI.MAU.TELEGRAM.SIGN_UP_NOT_SUPPORTED", /no Telegram account/u],
  [400, "FI.MAU.TELEGRAM.USER_DEACTIVATED_BAN", /blocked.*does not help/u],
] as const) {
  test(`Telegram's ${code} ends the sign-in in plain words and is not tried again`, async () => {
    const { advance, bridge, start, w } = await setup();
    const sign = await start("home");
    bridge.next.push({ errcode: code, status });
    assert.match(whyOf(await advance(sign)), advice);
    assert.match(whyOf(await advance(sign)), /start again/u);
    assert.deepEqual(bridge.started, ["qr"]);
    assert.deepEqual(await keptNow(w), []);
  });
}

test("only the fields Telegram's two sign-ins ask are shown, and neither a bot nor a pasted session is offered", () => {
  const telegram = networkOf("telegram");
  assert.equal(telegram.flow(["bot", "manual"], { code: false }), undefined);
  assert.equal(telegram.flow(["bot", "manual"], { code: true }), undefined);
  for (const field of [
    { id: "fi.mau.telegram.login.session_data", type: "token" },
    { id: "fi.mau.telegram.login.password", type: "text" },
  ]) {
    assert.match(telegram.refuseField(field) ?? "", /did not expect/u);
  }
});

test("an account is named by its username, else its number, else its name", () => {
  const { nameOf } = networkOf("telegram");
  assert.equal(nameOf(first), "@made_up_one");
  assert.equal(nameOf(second), second.name);
  assert.equal(
    nameOf({ id: "1", name: "Made Up", profile: { name: "Made Up" } }),
    "Made Up"
  );
  assert.equal(nameOf({ id: "1", name: "" }), undefined);
});

/** A room as the bridge describes it with split portals on (ids.go:25-40). */
const portal = (w: World, room: string, receiver: string) => {
  const info = w.hs.stateOf(room).find((event) => event.type === "m.bridge");
  assert.ok(info);
  info.content = {
    channel: {
      "fi.mau.receiver": receiver,
      id: room === ROOM ? "user:700000009" : "channel:700000010",
    },
    protocol: { displayname: "Telegram", id: "telegram" },
  };
  if (room === ROOM) {
    info.content["com.beeper.room_type"] = "dm";
  }
};

test("two Telegram accounts see their own chats, and the same one under a second name stays with the first", async () => {
  const { bridge, link, w } = await setup();
  assert.ok("done" in (await link("home", first)));
  portal(w, ROOM, first.id);
  portal(w, GROUP, second.id);
  assert.deepEqual(await link("work", second), {
    done: { id: second.id, name: second.name },
  });
  assert.match(
    whyOf(await link("again", first)),
    /already connected here as home.*Devices.*older session/u
  );
  assert.equal(bridge.logins.size, 2);
  const seesOnly = async (identity: Identity, room: string) => {
    const account = `telegram:${identity.id}`;
    const listed = await w.run(call(chats, { account }));
    assert.ok(listed._tag === "Success");
    assert.deepEqual(
      listed.success.chats.map(({ id, network }) => [id, network]),
      [[room, "Telegram"]]
    );
    assert.ok(selfOf(USER, account)(`@telegram_${identity.id}:example.org`));
  };
  await seesOnly(first, ROOM);
  await seesOnly(second, GROUP);
  const removed = await w.run(
    call(forget, { account: "home", service }),
    "connect"
  );
  assert.ok(removed._tag === "Success" && removed.success.forgotten);
  assert.deepEqual([...bridge.logins.keys()], [second.id]);
});

// client.go:464-498: signed out in Telegram, or the account closed by Telegram.
test("a session ended in Telegram may sign in again, an account Telegram closed is held back", async () => {
  const { advance, bridge, link, w } = await setup();
  assert.ok("done" in (await link("home", first)));
  const starts = bridge.started.length;
  bridge.states.set(first.id, {
    error: "tg-user-deactivated",
    state_event: "BAD_CREDENTIALS",
  });
  const listed = await w.run(call(accounts, {}));
  assert.ok(listed._tag === "Success");
  const [account] = listed.success.accounts;
  assert.equal(account?.status, "needs_person");
  assert.match(account?.note ?? "", /holding this account back/u);
  assert.match(whyOf(await advance({ account: "home" })), /does not help/u);
  assert.equal(bridge.started.length, starts);
  bridge.states.set(first.id, {
    error: "tg-logged-out",
    state_event: "BAD_CREDENTIALS",
  });
  assert.ok("show" in (await advance({ account: "home" })));
});

/**
 * A sign-in stopped by the person, as Cancel or a closed page stops it, and what happens on the
 * same running worker after Cancel has answered.
 */
const stop = async (
  w: World,
  sign: { readonly account: string; readonly sign_in_id: string },
  after: () => Promise<void>
) => {
  const answer = await w.run(
    Effect.tap(call(cancel, { ...sign, service }), (answered) =>
      Effect.promise(async () => {
        assert.deepEqual(answered, { cancelled: true });
        await after();
      })
    ),
    "connect"
  );
  assert.ok(answer._tag === "Success");
};

/** Tells whether this very sign-in, held now, is being let go of and waits for what is on its way. */
const watching = ({ sign_in_id }: { readonly sign_in_id: string }) => {
  const sign = signInFor(sign_in_id);
  assert.ok(sign);
  return () =>
    signInsHeld().includes(sign) &&
    sign.hurry !== undefined &&
    sign.waiting === undefined;
};

/** Nothing is left open at Telegram or at the bridge. */
const nothingLeft = async ({
  logins,
  sessions,
}: ReturnType<typeof telegramBridge>) => {
  await vi.waitFor(() => {
    assert.deepEqual([...sessions], []);
    assert.deepEqual([...logins], []);
  });
};

test("Cancel just after the phone confirmed answers at once, and the session Telegram opened is signed out", async () => {
  const { advance, bridge, start, w } = await setup();
  const sign = await start("home");
  await advance(sign);
  assert.ok(bridge.holds());
  bridge.confirm(first);
  await stop(w, sign, async () => {
    assert.deepEqual(bridge.cancelled, []);
    bridge.release(first);
    await nothingLeft(bridge);
  });
  assert.deepEqual(await keptNow(w), []);
});

test("Cancel with nothing confirmed ends the sign-in here at once, and at the bridge when the code has run out", async () => {
  const { advance, bridge, start, w } = await setup();
  const sign = await start("home");
  await advance(sign);
  await stop(w, sign, async () => {
    assert.match(whyOf(await advance(sign)), /start again/u);
    assert.deepEqual(bridge.cancelled, []);
    bridge.release("rotate");
    await vi.waitFor(() => {
      assert.equal(bridge.cancelled.length, 1);
    });
  });
  await nothingLeft(bridge);
});

test("Cancel while the password is on its way leaves neither a session nor an account", async () => {
  const { advance, bridge, start, w } = await setup();
  const sign = await start("home");
  bridge.next.push("ask_password");
  const password = asked(await advance(sign));
  const submitting = advance({
    ...sign,
    input: { [password.name]: PASSWORD },
  });
  await vi.waitFor(() => {
    assert.ok(bridge.holds());
  });
  bridge.confirm(first);
  await stop(w, sign, async () => {
    bridge.release(first);
    assert.match(whyOf(await submitting), /start again/u);
    await nothingLeft(bridge);
  });
  assert.deepEqual(await keptNow(w), []);
});

test("asking for a code just after the phone confirmed waits a moment for that session and signs it out", async () => {
  const { advance, bridge, start } = await setup();
  const sign = await start("home");
  await advance(sign);
  bridge.confirm(first);
  const lettingGo = watching(sign);
  const switching = advance({ ...sign, input: { use: "code" } });
  // The bridge says so only once the worker lets go of the QR code, and waits for it.
  await vi.waitFor(() => {
    assert.ok(lettingGo());
  });
  bridge.release(first);
  assert.equal(asked(await switching).kind, "phone");
  assert.deepEqual(bridge.cancelled, []);
  await nothingLeft(bridge);
});

test("Cancel while the code asked for instead still waits for the confirmed phone: that session is signed out, and no code is asked", async () => {
  const { advance, bridge, start, w } = await setup();
  const sign = await start("home");
  await advance(sign);
  bridge.confirm(first);
  const lettingGo = watching(sign);
  const switching = advance({ ...sign, input: { use: "code" } });
  await vi.waitFor(() => {
    assert.ok(lettingGo());
  });
  await stop(w, sign, async () => {
    // A stop sent now would lose the session: the bridge gets time to see one.
    await vi
      .waitFor(
        () => {
          assert.equal(bridge.cancelled.length, 1);
        },
        { timeout: 500 }
      )
      .catch(() => {});
    assert.deepEqual(bridge.cancelled, []);
    // Still held as ending, so a new sign-in at this bridge waits for it.
    assert.ok(lettingGo());
    bridge.release(first);
    assert.match(whyOf(await switching), /start again/u);
    await nothingLeft(bridge);
  });
  assert.deepEqual(bridge.ended, [first.id]);
  assert.deepEqual(bridge.started, ["qr"]);
  assert.deepEqual(await keptNow(w), []);
});

test("Cancel and a new sign-in of the same phone at once: the first session is signed out, the second is kept", async () => {
  const { advance, bridge, start, w } = await setup();
  const sign = await start("home");
  await advance(sign);
  bridge.confirm(first);
  await stop(w, sign, async () => {
    const again = advance({ account: "home" });
    // The first login lands once the second has begun at the bridge, if it gets there before it.
    await vi
      .waitFor(
        () => {
          assert.equal(bridge.started.length, 2);
        },
        { timeout: 500 }
      )
      .catch(() => {});
    bridge.release(first);
    const shown = await again;
    assert.ok("show" in shown && shown.show === "qr", JSON.stringify(shown));
    assert.deepEqual(bridge.ended, [first.id]);
    await nothingLeft(bridge);
    bridge.next.push(first);
    assert.ok(
      "done" in
        (await advance({ account: "home", sign_in_id: shown.sign_in_id }))
    );
  });
  assert.deepEqual(bridge.ended, [first.id]);
  assert.deepEqual([...bridge.logins.keys()], [first.id]);
  assert.equal(bridge.sessions.size, 1);
  const kept = await keptNow(w);
  assert.deepEqual(
    kept.map((each) => each.kept.login),
    [first.id]
  );
});

test("Cancel with nothing confirmed and a new sign-in at once does not wait for the old code to run out", async () => {
  const { advance, bridge, start, w } = await setup();
  const sign = await start("home");
  await advance(sign);
  await stop(w, sign, async () => {
    const before = Date.now();
    const shown = await advance({ account: "home" });
    assert.ok("show" in shown && shown.show === "qr", JSON.stringify(shown));
    assert.ok(Date.now() - before < 10_000);
    assert.equal(bridge.cancelled.length, 1);
    bridge.next.push(first);
    assert.ok(
      "done" in
        (await advance({ account: "home", sign_in_id: shown.sign_in_id }))
    );
  });
  assert.deepEqual(bridge.ended, []);
  assert.deepEqual([...bridge.logins.keys()], [first.id]);
});

test("a new sign-in does not begin while the one before is still being stopped, and says to try again", async () => {
  const { advance, bridge, start, w } = await setup();
  const sign = await start("home");
  await advance(sign);
  bridge.slowStop.on = true;
  await stop(w, sign, async () => {
    const answer = await Effect.runPromise(
      Effect.gen(function* tooLong() {
        const again = yield* Effect.forkChild(
          Effect.flip(call(step, { account: "home", service }))
        );
        yield* TestClock.adjust("20 seconds");
        return yield* Fiber.join(again);
      }).pipe(
        Effect.provide(
          Layer.provideMerge(w.layer("connect"), TestClock.layer())
        )
      )
    );
    assert.ok(answer._tag === "StepUnavailable", answer._tag);
    assert.match(answer.reason, /still being stopped; try again/u);
    assert.deepEqual(bridge.started, ["qr"]);
    // The phone confirms while the stop hangs at the bridge. Let through, that login is signed out,
    // and a new sign-in may begin.
    await vi.waitFor(
      () => {
        assert.equal(bridge.slowStop.waiting.length, 1);
      },
      { timeout: 4000 }
    );
    bridge.confirm(first);
    bridge.release(first);
    bridge.slowStop.on = false;
    for (const go of bridge.slowStop.waiting) {
      go();
    }
    await nothingLeft(bridge);
    assert.ok("show" in (await advance({ account: "home" })));
  });
});

test("a cancelled sign-in's login that cannot be signed out is said on a wide event of its own", async () => {
  const { advance, bridge, start, w } = await setup();
  const sign = await start("home");
  await advance(sign);
  bridge.confirm(first);
  bridge.slowLogout.on = true;
  await stop(w, sign, async () => {
    bridge.release(first);
    await vi.waitFor(
      () => {
        const ending = w.events.find(
          (event) => event.action === "messages-bridges::sign-in::ending"
        );
        assert.ok(ending !== undefined);
        assert.match(JSON.stringify(ending), /was not logged out/u);
      },
      { timeout: 4000 }
    );
  });
  nothingSaid(w, first.id, first.name, NUMBER);
});

test("the password sent twice at once reaches the bridge once, and both are told what came of it", async () => {
  const { advance, bridge, start } = await setup();
  const sign = await start("home");
  bridge.next.push("ask_password");
  const password = asked(await advance(sign));
  const send = async (value: string) =>
    await advance({ ...sign, input: { [password.name]: value } });
  const both = async (answer: "wrong" | Identity) => {
    const sending = [send("one"), send("two")];
    await vi.waitFor(() => {
      assert.ok(bridge.holds());
    });
    bridge.release(answer);
    return await Promise.all(sending);
  };
  for (const again of await both("wrong")) {
    assert.match(asked(again).label, /not right/u);
  }
  for (const done of await both(first)) {
    assert.deepEqual(done, { done: { id: first.id, name: "@made_up_one" } });
  }
  assert.equal(bridge.submitted.length, 2);
});

test("two new sign-ins at once after a Cancel both begin, and the cancelled one is signed out once", async () => {
  const { advance, bridge, start, w } = await setup();
  const sign = await start("home");
  await advance(sign);
  bridge.confirm(first);
  await stop(w, sign, async () => {
    const both = [advance({ account: "home" }), advance({ account: "work" })];
    bridge.release(first);
    for (const shown of await Promise.all(both)) {
      assert.ok("show" in shown, JSON.stringify(shown));
    }
    assert.deepEqual(bridge.ended, [first.id]);
    await nothingLeft(bridge);
  });
});
