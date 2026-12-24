// What the hub is offered and what connect is told, against stand-ins: only logins an account here
// keeps are the hub's (a found login, one no account keeps, is listed only by the account check),
// and connect hears how each kept account's login is, once per change and again every
// reportMinutes, never for a bridge that did not answer. A logout that hangs is given up on after
// logoutSeconds, on the test clock.
import assert from "node:assert/strict";

import { Effect, Fiber, Layer } from "effect";
import { TestClock } from "effect/testing";
import { call } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { Refused } from "messages/backend";
import { onTestFinished, test, vi } from "vitest";

import * as c from "../src/contracts.ts";
import { reportHealth } from "../src/health.ts";
import { LOGIN, PHONE } from "./bridge.ts";
import { ALICE, ROOM } from "./homeserver.ts";
import { world } from "./world.ts";
import type { World } from "./world.ts";

const WHATSAPP = "messages-bridges-whatsapp";

/** The bridge has a login none of connect's accounts keeps: made outside any sign-in. */
const withFoundLogin = async () => {
  const w = await world();
  w.wa.logins.push({
    id: LOGIN,
    name: PHONE,
    state: { state_event: "CONNECTED" },
  });
  return w;
};

test("a found login is never served: no account, no chat, no send, no person search, no event, and the account check lists it", async () => {
  const w = await withFoundLogin();
  const accounts = await w.run(call(c.accounts, {}));
  assert.ok(accounts._tag === "Success", JSON.stringify(accounts));
  assert.deepEqual(accounts.success.accounts, []);

  const chats = await w.run(call(c.chats, {}));
  assert.ok(chats._tag === "Success", JSON.stringify(chats));
  assert.deepEqual(chats.success.chats, []);

  const sent = await w.run(
    call(c.send, { account: `whatsapp:${LOGIN}`, chat: ROOM, text: "hi" })
  );
  assert.ok(sent._tag === "Failure", JSON.stringify(sent));
  assert.equal(sent.failure._tag, "Refused");
  assert.ok(
    !w.hs.recorded.some((each) => each.method === "PUT"),
    "nothing was sent to the homeserver"
  );

  const people = await w.run(
    call(c.people, { account: `whatsapp:${LOGIN}`, query: "Alice" })
  );
  assert.ok(people._tag === "Failure", JSON.stringify(people));
  assert.deepEqual(
    [
      people.failure._tag,
      people.failure.message.includes("not an account this backend gave out"),
    ],
    ["Refused", true]
  );

  // A message arrives in the found login's chat: the look takes nothing of it.
  const first = await w.run(call(c.look, {}));
  assert.ok(first._tag === "Success");
  w.hs.arrive(ROOM, ALICE, { body: "a private hello", msgtype: "m.text" });
  const looked = await w.run(call(c.look, {}));
  assert.ok(looked._tag === "Success", JSON.stringify(looked));
  assert.equal(looked.success.new, 0);
  assert.deepEqual(w.handed, []);

  const checked = await w.run(call(c.accountCheck, {}), "iii-cli:call");
  assert.ok(checked._tag === "Success", JSON.stringify(checked));
  assert.deepEqual(checked.success.found.logins, [
    { identity: PHONE, login: LOGIN, network: "whatsapp" },
  ]);
});

test("the same login, once an account here keeps it, is served", async () => {
  const w = await withFoundLogin();
  await w.keep("main");
  const accounts = await w.run(call(c.accounts, {}));
  assert.ok(accounts._tag === "Success");
  assert.deepEqual(
    accounts.success.accounts.map((each) => each.id),
    [`whatsapp:${LOGIN}`]
  );
  const chats = await w.run(call(c.chats, {}));
  assert.ok(chats._tag === "Success");
  assert.ok(chats.success.chats.some((each) => each.id === ROOM));
});

/** The hub reads the accounts: a status read, after which connect has been told what changed. */
const statusRead = async (w: World) => {
  const read = await w.run(call(c.accounts, {}));
  assert.ok(read._tag === "Success", JSON.stringify(read));
};

test("connect is told once per change how a kept account's login is: needs a sign-in, then ok again, nothing while it stays", async () => {
  const w = await withFoundLogin();
  await w.keep("main");
  await statusRead(w);
  assert.deepEqual(w.reports, [
    { account: "main", ok: true, service: WHATSAPP },
  ]);
  await statusRead(w);
  assert.equal(w.reports.length, 1);

  const [login] = w.wa.logins;
  assert.ok(login !== undefined);
  login.state = { state_event: "BAD_CREDENTIALS" };
  await statusRead(w);
  await statusRead(w);
  assert.deepEqual(w.reports.slice(1), [
    { account: "main", kind: "sign_in_again", ok: false, service: WHATSAPP },
  ]);

  login.state = { state_event: "CONNECTED" };
  await statusRead(w);
  await statusRead(w);
  assert.deepEqual(w.reports.slice(2), [
    { account: "main", ok: true, service: WHATSAPP },
  ]);
  // Nothing of who the login is goes with a report.
  assert.ok(!JSON.stringify(w.reports).includes(LOGIN));
});

for (const state_event of [
  "CONNECTING",
  "BACKFILLING",
  "TRANSIENT_DISCONNECT",
  "UNKNOWN_ERROR",
]) {
  test(`connect hears nothing at first of a login the bridge calls ${state_event}, and ok once it is connected`, async () => {
    const w = await withFoundLogin();
    await w.keep("main");
    const [login] = w.wa.logins;
    assert.ok(login !== undefined);
    login.state = { state_event };
    await statusRead(w);
    assert.deepEqual(w.reports, []);
    login.state = { state_event: "CONNECTED" };
    await statusRead(w);
    assert.deepEqual(w.reports, [
      { account: "main", ok: true, service: WHATSAPP },
    ]);
  });
}

test("connect is told when WhatsApp will unlink a phone it has not seen, and when it is back", async () => {
  const w = await withFoundLogin();
  await w.keep("main");
  await statusRead(w);
  const [login] = w.wa.logins;
  assert.ok(login !== undefined);
  // As mautrix-whatsapp says it from the twelfth day without the phone (phoneping.go).
  login.state = {
    error: "wa-phone-offline",
    state_event: "TRANSIENT_DISCONNECT",
    timestamp: Date.parse("2026-12-20T08:00:00.000Z") / 1000,
  };
  await statusRead(w);
  await statusRead(w);
  assert.deepEqual(w.reports.slice(1), [
    {
      account: "main",
      ends_at: "2026-12-22T08:00:00.000Z",
      ok: true,
      service: WHATSAPP,
    },
  ]);
  login.state = { state_event: "CONNECTED" };
  await statusRead(w);
  assert.deepEqual(w.reports.slice(2), [
    { account: "main", ok: true, service: WHATSAPP },
  ]);
});

test("a warned login on its way is left as it is, and one signed out asks for a sign-in with no end day", async () => {
  const w = await withFoundLogin();
  await w.keep("main");
  const [login] = w.wa.logins;
  assert.ok(login !== undefined);
  const warned = {
    error: "wa-phone-offline",
    timestamp: Date.parse("2026-12-20T08:00:00.000Z") / 1000,
  };
  login.state = { ...warned, state_event: "TRANSIENT_DISCONNECT" };
  await statusRead(w);
  assert.equal(w.reports.length, 1);
  login.state = { state_event: "CONNECTING" };
  await statusRead(w);
  assert.equal(w.reports.length, 1);
  login.state = { ...warned, state_event: "BAD_CREDENTIALS" };
  await statusRead(w);
  assert.deepEqual(w.reports.slice(1), [
    { account: "main", kind: "sign_in_again", ok: false, service: WHATSAPP },
  ]);
});

test("connect is told again after reportMinutes, though nothing changed", async () => {
  const w = await withFoundLogin();
  await w.keep("main");
  await statusRead(w);
  assert.equal(w.reports.length, 1);
  onTestFinished(() => {
    vi.useRealTimers();
  });
  vi.setSystemTime(Date.now() + 61 * 60 * 1000);
  await statusRead(w);
  assert.deepEqual(w.reports.slice(1), [
    { account: "main", ok: true, service: WHATSAPP },
  ]);
});

test("connect may ask how one kept account is now: works, signed out, or no answer, and nobody else may ask", async () => {
  const w = await withFoundLogin();
  await w.keep("main");
  const ask = async (account: string, caller = "connect") =>
    await w.run(call(c.check, { account, service: WHATSAPP }), caller);
  const works = await ask("main");
  assert.ok(works._tag === "Success", JSON.stringify(works));
  assert.deepEqual(works.success, { works: true });
  const [login] = w.wa.logins;
  assert.ok(login !== undefined);
  login.state = { state_event: "LOGGED_OUT" };
  const out = await ask("main");
  assert.ok(out._tag === "Success", JSON.stringify(out));
  assert.deepEqual(out.success, { works: false });
  // One this worker does not keep has no login that could work.
  const unknown = await ask("nobody");
  assert.ok(unknown._tag === "Success", JSON.stringify(unknown));
  assert.deepEqual(unknown.success, { works: false });
  const stranger = await ask("main", "messages");
  assert.ok(stranger._tag === "Failure");
  assert.equal(stranger.failure._tag, "NotConnect");
});

test.each([
  ["TRANSIENT_DISCONNECT", true],
  ["BAD_CREDENTIALS", false],
  ["LOGGED_OUT", false],
] as const)(
  "Check now and a report agree on a login its network warned of, at %s: works is %s",
  async (state, works) => {
    const w = await withFoundLogin();
    await w.keep("main");
    const [login] = w.wa.logins;
    assert.ok(login !== undefined);
    login.state = {
      error: "wa-phone-offline",
      state_event: state,
      timestamp: Date.parse("2026-12-20T08:00:00.000Z") / 1000,
    };
    const asked = await w.run(
      call(c.check, { account: "main", service: WHATSAPP }),
      "connect"
    );
    assert.ok(asked._tag === "Success", JSON.stringify(asked));
    assert.deepEqual(asked.success, { works });
    await statusRead(w);
    assert.equal(w.reports.at(-1)?.ok, works);
  }
);

test.each([
  "CONNECTING",
  "BACKFILLING",
  "TRANSIENT_DISCONNECT",
  "UNKNOWN_ERROR",
])("an account at %s is no answer, and never a sign-out", async (state) => {
  const w = await withFoundLogin();
  await w.keep("main");
  const [login] = w.wa.logins;
  assert.ok(login !== undefined);
  login.state = { state_event: state };
  const asked = await w.run(
    call(c.check, { account: "main", service: WHATSAPP }),
    "connect"
  );
  assert.ok(asked._tag === "Failure", JSON.stringify(asked));
  assert.equal(asked.failure._tag, "StepUnavailable");
});

test("a bridge that does not answer is no answer about the account either", async () => {
  const w = await world({ secondBridge: "stalled" });
  await w.keep("other", "+4100000000", "signal");
  const asked = await w.run(
    call(c.check, { account: "other", service: "messages-bridges-signal" }),
    "connect"
  );
  assert.ok(asked._tag === "Failure", JSON.stringify(asked));
  assert.equal(asked.failure._tag, "StepUnavailable");
});

test("nothing is told connect of an account whose bridge does not answer", async () => {
  const w = await world({ secondBridge: "stalled" });
  w.wa.logins.push({
    id: LOGIN,
    name: PHONE,
    state: { state_event: "CONNECTED" },
  });
  await w.keep("main");
  await w.keep("other", "+4100000000", "signal");
  // As the sweep reads the bridges: each one at most foundSeconds.
  const read = await w.run(reportHealth);
  assert.ok(read._tag === "Success", JSON.stringify(read));
  assert.deepEqual(w.reports, [
    { account: "main", ok: true, service: WHATSAPP },
  ]);
});

test("forget answers by logoutSeconds when the bridge's logout hangs: the account stays kept for a retry", async () => {
  const w = await withFoundLogin();
  await w.keep("main");
  w.wa.holdLogouts.on = true;
  onTestFinished(() => {
    w.wa.letLogoutsGo();
  });
  // The test clock is under the worker itself, so the logout's bound runs on it.
  const forgotten = await Effect.runPromise(
    Effect.result(
      Effect.gen(function* forgetting() {
        const fiber = yield* Effect.forkChild(
          call(c.forget, { account: "main", service: WHATSAPP })
        );
        yield* Effect.promise(async () => {
          await vi.waitFor(
            () => {
              assert.equal(w.wa.heldLogouts.length, 1);
            },
            { timeout: 10_000 }
          );
        });
        yield* TestClock.adjust("10 seconds");
        return yield* Fiber.join(fiber);
      }).pipe(
        // The worker is built on the test clock, so its logout bound runs on it too.
        Effect.provide(
          Layer.provideMerge(w.layer("connect"), TestClock.layer())
        )
      )
    )
  );
  assert.ok(
    forgotten._tag === "Failure" &&
      forgotten.failure._tag === "StepUnavailable",
    JSON.stringify(forgotten)
  );
  const accounts = await w.run(call(c.accounts, {}));
  assert.ok(accounts._tag === "Success");
  assert.deepEqual(
    accounts.success.accounts.map((each) => each.id),
    [`whatsapp:${LOGIN}`]
  );
});

/** Signs `account` in again by its QR code, as connect drives it, the same phone scanning. */
const signInAgain = async (w: World, account: string) => {
  const step = async (signInId?: string) => {
    const answered = await w.run(
      call(
        c.step,
        signInId === undefined
          ? { account, service: WHATSAPP }
          : { account, service: WHATSAPP, sign_in_id: signInId }
      ),
      "connect"
    );
    assert.ok(answered._tag === "Success", JSON.stringify(answered));
    return answered.success;
  };
  const first = await step();
  assert.ok("sign_in_id" in first, JSON.stringify(first));
  await step(first.sign_in_id);
  await vi.waitFor(
    () => {
      assert.equal(w.wa.held().length, 1);
    },
    { timeout: 10_000 }
  );
  const [process] = w.wa.held();
  assert.ok(process !== undefined);
  w.wa.scan(process);
  return await step(first.sign_in_id);
};

test("a login that dies again after a sign-in connect showed as connected is told at once, not after reportMinutes", async () => {
  const w = await withFoundLogin();
  await w.keep("main");
  const [login] = w.wa.logins;
  assert.ok(login !== undefined);
  login.state = { state_event: "BAD_CREDENTIALS" };
  await statusRead(w);
  assert.deepEqual(w.reports, [
    { account: "main", kind: "sign_in_again", ok: false, service: WHATSAPP },
  ]);

  // Signed in again: connect shows the row connected on its own, with no report.
  assert.deepEqual(await signInAgain(w, "main"), {
    done: { id: LOGIN, name: PHONE },
  });
  await statusRead(w);
  assert.equal(w.reports.length, 1);

  // It dies again: told at the next status read.
  const [again] = w.wa.logins;
  assert.ok(again !== undefined);
  again.state = { state_event: "BAD_CREDENTIALS" };
  await statusRead(w);
  assert.deepEqual(w.reports.slice(1), [
    { account: "main", kind: "sign_in_again", ok: false, service: WHATSAPP },
  ]);
});

test("an answer from before a sign-in finished is not told: the account stays connected", async () => {
  const waiting: (() => void)[] = [];
  const w = await world({
    // The other bridge answers only when let go, so the look waits with this one's old answer.
    secondBridge: (_request, _raw, response) => {
      waiting.push(() => {
        response.writeHead(503).end();
      });
    },
    settings: { foundSeconds: 20 },
  });
  w.wa.logins.push({
    id: LOGIN,
    name: PHONE,
    state: { state_event: "LOGGED_OUT" },
  });
  await w.keep("main");
  const looking = w.run(reportHealth);
  await vi.waitFor(
    () => {
      assert.equal(waiting.length, 1);
    },
    { timeout: 10_000 }
  );
  assert.deepEqual(await signInAgain(w, "main"), {
    done: { id: LOGIN, name: PHONE },
  });
  for (const letGo of waiting) {
    letGo();
  }
  const looked = await looking;
  assert.ok(looked._tag === "Success", JSON.stringify(looked));
  assert.deepEqual(w.reports, []);
});

test("a sign-in that finishes while an old report is on its way is told again at the next look", async () => {
  const w = await withFoundLogin();
  await w.keep("main");
  const [login] = w.wa.logins;
  assert.ok(login !== undefined);
  login.state = { state_event: "LOGGED_OUT" };
  const { promise, resolve } = Promise.withResolvers<undefined>();
  w.reportWait.until = promise;
  const looking = w.run(reportHealth);
  await vi.waitFor(
    () => {
      assert.equal(w.reports.length, 1);
    },
    { timeout: 10_000 }
  );
  assert.deepEqual(await signInAgain(w, "main"), {
    done: { id: LOGIN, name: PHONE },
  });
  resolve(undefined);
  const looked = await looking;
  assert.ok(looked._tag === "Success", JSON.stringify(looked));
  // Connect may have taken the old answer last: it hears how the account is now, once.
  await statusRead(w);
  await statusRead(w);
  assert.deepEqual(
    w.reports.map(({ ok }) => ok),
    [false, true]
  );
});

test("two reads that tell the same at once are no reason to tell it again", async () => {
  const w = await withFoundLogin();
  await w.keep("main");
  const { promise, resolve } = Promise.withResolvers<undefined>();
  w.reportWait.until = promise;
  const both = Promise.all([w.run(reportHealth), w.run(reportHealth)]);
  await vi.waitFor(
    () => {
      assert.equal(w.reports.length, 2);
    },
    { timeout: 10_000 }
  );
  resolve(undefined);
  await both;
  await statusRead(w);
  assert.equal(w.reports.length, 2);
});

test("every function that names an account refuses a found login's as one never given out", async () => {
  const w = await withFoundLogin();
  const account = `whatsapp:${LOGIN}`;
  const person = { id: ALICE, name: "Alice Example" };
  /** How a call naming the found login's account came back: refused, or what it answered. */
  const refusal = async <A, E extends { readonly _tag: string }>(
    effect: Effect.Effect<A, E, IIIWorker>
  ) => {
    const answered = await w.run(effect);
    if (answered._tag === "Failure" && answered.failure instanceof Refused) {
      return [answered.failure.status, answered.failure.reason];
    }
    return JSON.stringify(answered);
  };
  const answers = await Promise.all([
    refusal(call(c.chats, { account })),
    refusal(call(c.search, { account, query: "hello" })),
    refusal(call(c.people, { account, query: "Alice" })),
    refusal(call(c.start, { account, person: { name: "Alice Example" } })),
    refusal(call(c.create, { account, people: [person], title: "A group" })),
    refusal(call(c.block, { account, blocked: true, person })),
    refusal(call(c.profile, { account, name: "Me" })),
    refusal(
      call(c.story, {
        account,
        attachment: {
          base64: Buffer.from("a picture").toString("base64"),
          file_name: "story.jpg",
          mime_type: "image/jpeg",
        },
      })
    ),
  ]);
  assert.deepEqual(
    answers,
    answers.map(() => [404, "that is not an account this backend gave out"])
  );
});
