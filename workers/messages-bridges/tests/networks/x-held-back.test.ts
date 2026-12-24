// An X account X holds back (locked, suspended, a check to do there), through the whole worker: the
// bridge says bad credentials with a code of its own (mautrix-twitter v0.2612.0
// pkg/connector/runtime_state.go L121-L137, client.go L985-L1004), and whoami carries it as
// logins[].state.error (mautrix-go v0.34.0 bridgev2/matrix/provisioning.go L414).
import assert from "node:assert/strict";

import { MOST_WHY } from "connect/worker-steps";
import { call } from "iii-effect";
import { test, vi } from "vitest";

import { plain } from "../../../connect/src/steps-words.ts";
import * as c from "../../src/contracts.ts";
import { reportHealthOf } from "../../src/health.ts";
import { keepAccount, recordAtStart } from "../../src/sign-in-state.ts";
import { ENDS } from "../../src/sign-in-words.ts";
import { LOGIN } from "../bridge.ts";
import { GROUP, ROOM } from "../homeserver.ts";
import { world } from "../world.ts";
import type { World } from "../world.ts";

const row = { account: "main", service: "messages-bridges-twitter" };
const HELD = "twitter-account-restricted";
const SIGNED_OUT = "twitter-invalid-credentials";

/** The stand-in bridge as X's, with one kept account and its chat. */
const onX = async () => {
  const w = await world();
  const x = {
    ...w,
    machine: {
      ...w.machine,
      bridges: w.machine.bridges.map((each) => ({
        ...each,
        network: "twitter",
      })),
    },
  };
  Object.assign(w.machine, x.machine);
  w.hs.setPortal(ROOM, "twitter", LOGIN);
  const login: World["wa"]["logins"][number] = {
    id: LOGIN,
    name: "example",
    state: { state_event: "CONNECTED" },
  };
  w.wa.logins.push(login);
  await w.keep("main", LOGIN, "twitter");
  const says = (error?: string) => {
    login.state =
      error === undefined
        ? { state_event: "CONNECTED" }
        : { error, state_event: "BAD_CREDENTIALS" };
  };
  const account = async () => {
    const read = await w.run(call(c.accounts, {}));
    assert.ok(read._tag === "Success", JSON.stringify(read));
    return read.success.accounts[0];
  };
  const write = async () =>
    await w.run(
      call(c.send, { account: `twitter:${LOGIN}`, chat: ROOM, text: "hello" })
    );
  const sent = () =>
    w.hs.recorded.filter((each) => each.path.includes("/send/")).length;
  return { ...w, account, says, sent, write };
};

test("a message to a held-back account is refused with what to do, and never reaches the homeserver", async () => {
  const w = await onX();
  w.says(HELD);
  const refused = await w.write();
  assert.ok(refused._tag === "Failure");
  assert.ok(
    JSON.stringify(refused.failure).includes(ENDS.heldBack("X")),
    JSON.stringify(refused.failure)
  );
  assert.equal(w.sent(), 0);
  w.says();
  const written = await w.write();
  assert.equal(written._tag, "Success", JSON.stringify(written));
  assert.equal(w.sent(), 1);
});

test("a held-back account needs the person, at X: connect hears that at once, and of a real sign-out", async () => {
  const w = await onX();
  await w.account();
  assert.deepEqual(w.reports, [{ ...row, ok: true }]);
  w.says(HELD);
  const held = await w.account();
  assert.equal(held?.status, "needs_person");
  assert.equal(held?.note, ENDS.heldBack("X"));
  await w.account();
  assert.deepEqual(w.reports.slice(1), [
    { ...row, kind: "held_by_service", ok: false },
  ]);
  w.says(SIGNED_OUT);
  const out = await w.account();
  assert.equal(out?.status, "needs_person");
  assert.equal(out?.note, undefined);
  assert.deepEqual(w.reports.slice(2), [
    { ...row, kind: "sign_in_again", ok: false },
  ]);
});

test("an account X lets go of is told as working again", async () => {
  const w = await onX();
  w.says(HELD);
  await w.account();
  w.says();
  await w.account();
  assert.deepEqual(w.reports, [
    { ...row, kind: "held_by_service", ok: false },
    { ...row, ok: true },
  ]);
});

test("a new sign-in for a held-back account is refused in words of its own, before the bridge starts one", async () => {
  const w = await onX();
  w.says(HELD);
  const step = await w.run(call(c.step, row), "connect");
  assert.ok(step._tag === "Success", JSON.stringify(step));
  assert.deepEqual(step.success, { refused: { why: ENDS.heldBack("X") } });
  // Shown as written: connect replaces words it does not take, and cuts nothing off.
  assert.ok(
    plain(ENDS.heldBack("X"), {
      id: row.service,
      kept: "on_machine",
      name: "X",
      worker: "messages-bridges",
    })
  );
  assert.ok(ENDS.heldBack("WhatsApp").length <= MOST_WHY);
  // Not even which ways to sign in it has is asked.
  assert.ok(!w.wa.recorded.some((each) => each.path.includes("/login/")));
});

test("a held-back account can be removed, and its login ends at the bridge", async () => {
  const w = await onX();
  w.says(HELD);
  const gone = await w.run(call(c.forget, row), "connect");
  assert.ok(gone._tag === "Success", JSON.stringify(gone));
  assert.deepEqual(gone.success, { forgotten: true });
  assert.ok(
    w.wa.recorded.some((each) => each.path.endsWith(`/logout/${LOGIN}`))
  );
});

const OTHER = "41790000008";
/** A sign-in of the kept name that finishes as `login`, kept as sign-in.ts keeps it. */
const finishedAs = async (
  w: Awaited<ReturnType<typeof onX>>,
  login: string
) => {
  const [bridge] = w.machine.bridges;
  assert.ok(bridge !== undefined);
  const atStart = await w.run(recordAtStart(row));
  assert.ok(atStart._tag === "Success");
  const keeping = await w.run(
    keepAccount(
      bridge,
      row,
      { login, network: "twitter" },
      atStart.success,
      () => true
    )
  );
  assert.ok(keeping._tag === "Success", JSON.stringify(keeping));
  return keeping.success;
};

for (const [what, error, why] of [
  ["held back", HELD, "held"],
  ["working again", undefined, "live"],
] as const) {
  test(`a sign-in that finishes as another login does not replace one that is ${what}, and says why`, async () => {
    const w = await onX();
    w.wa.logins.push({
      id: OTHER,
      name: "another",
      state: { state_event: "CONNECTED" },
    });
    // Every room names its account, so that is not what refuses it.
    w.hs.setPortal(GROUP, "twitter", LOGIN);
    w.says(error);
    assert.deepEqual(await finishedAs(w, OTHER), { kept: false, why });
  });
}

test("a sign-in that finishes as a held-back login is kept: ending it would only ask for another", async () => {
  const w = await onX();
  w.says(HELD);
  const keeping = await finishedAs(w, LOGIN);
  assert.ok(keeping.kept);
});

test("an account held back again after Check now said that it works is told at the next look", async () => {
  const w = await onX();
  const told = { ...row, kind: "held_by_service", ok: false } as const;
  w.says(HELD);
  await w.account();
  w.says();
  const works = await w.run(call(c.check, row), "connect");
  assert.ok(works._tag === "Success", JSON.stringify(works));
  assert.deepEqual(works.success, { works: true });
  w.says(HELD);
  await w.account();
  await w.account();
  assert.deepEqual(w.reports, [told, told]);
});

test("a read older than an answer to Check now is not told, though a report was on its way", async () => {
  const w = await onX();
  const [bridge] = w.machine.bridges;
  assert.ok(bridge !== undefined);
  const asked = Date.now() - 1000;
  const { promise, resolve } = Promise.withResolvers<undefined>();
  w.reportWait.until = promise;
  w.says(HELD);
  const looking = w.account();
  await vi.waitFor(
    () => {
      assert.equal(w.reports.length, 1);
    },
    { timeout: 10_000 }
  );
  w.says();
  await w.run(call(c.check, row), "connect");
  resolve(undefined);
  await looking;
  const signedOut = { id: LOGIN, state: { state_event: "LOGGED_OUT" } };
  await w.run(reportHealthOf([{ asked, bridge, logins: [signedOut] }]));
  await w.account();
  assert.deepEqual(w.reports, [
    { ...row, kind: "held_by_service", ok: false },
    { ...row, ok: true },
  ]);
});

test("Check now tells connect each time that an account is held back, and answers that a signed-out one does not work", async () => {
  const w = await onX();
  const ask = async () => await w.run(call(c.check, row), "connect");
  w.says(HELD);
  const told = { ...row, kind: "held_by_service", ok: false } as const;
  const held = await ask();
  assert.ok(held._tag === "Failure", JSON.stringify(held));
  assert.equal(held.failure._tag, "StepUnavailable");
  assert.deepEqual(w.reports, [told]);
  await ask();
  assert.deepEqual(w.reports, [told, told]);
  w.says(SIGNED_OUT);
  const out = await ask();
  assert.ok(out._tag === "Success", JSON.stringify(out));
  assert.deepEqual(out.success, { works: false });
  assert.equal(w.reports.length, 2);
});
