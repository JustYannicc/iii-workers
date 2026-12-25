import assert from "node:assert/strict";

import { Effect, Fiber } from "effect";
import { call } from "iii-effect";
import { stateSwap } from "iii-effect/state";
import { test, vi } from "vitest";

import { cancel, chat, send, step } from "../src/contracts.ts";
import {
  abandoning,
  dispatch,
  remember,
  signInFor,
} from "../src/sign-in-registry.ts";
import { LOGIN, PHONE } from "./bridge.ts";
import { GROUP } from "./homeserver.ts";
import { world } from "./world.ts";
import type { World } from "./world.ts";

const row = { account: "work", service: "messages-bridges-whatsapp" };
const message = { account: `whatsapp:${LOGIN}`, chat: GROUP, text: "sample" };
const start = async (w: World) => {
  const started = await w.run(call(step, row), "connect");
  assert.ok(started._tag === "Success" && "sign_in_id" in started.success);
  return { ...row, sign_in_id: started.success.sign_in_id };
};

const swapping = async (w: World) => {
  await vi.waitFor(
    () => {
      assert.equal(w.heldSwaps.length, 1);
    },
    { timeout: 10_000 }
  );
  w.holdSwaps.on = false;
};

test("an unbound room refuses a write until the outstanding scan ends", async () => {
  const w = await world();
  const scanning = await start(w);
  // Another sign-in finished first. Only that login is listed and kept.
  await w.keep("personal");
  w.wa.logins.push({
    id: LOGIN,
    name: PHONE,
    state: { state_event: "CONNECTED" },
  });
  const refused = await w.run(call(send, message));
  assert.equal(refused._tag, "Failure");
  assert.ok(!w.hs.recorded.some((each) => each.path.includes("/send/")));
  const stopped = await w.run(call(cancel, scanning), "connect");
  assert.ok(stopped._tag === "Success" && stopped.success.cancelled);
  const sent = await w.run(call(send, message));
  assert.equal(sent._tag, "Success");
});

test("a write checks the kept login after the in-flight keep commits", async () => {
  const w = await world({ receiver: LOGIN });
  const scanning = await start(w);
  await w.run(call(step, scanning), "connect");
  const process = w.wa.held().at(-1);
  assert.ok(process !== undefined);
  w.wa.scan(process, LOGIN, PHONE);
  w.holdSwaps.on = true;
  const keeping = w.run(call(step, scanning), "connect");
  await swapping(w);
  const writing = w.run(call(send, message));
  // An independent read still sees the login as unkept while the write waits.
  const read = await w.run(call(chat, { chat: GROUP }));
  w.letSwapsGo();
  const kept = await keeping;
  assert.ok(kept._tag === "Success" && "done" in kept.success);
  assert.equal(read._tag, "Failure");
  const written = await writing;
  assert.equal(written._tag, "Success");
  assert.equal(
    w.hs.recorded.filter((each) => each.path.includes("/send/")).length,
    1
  );
});

test("a scan cannot register in the middle of dispatch", async () => {
  const w = await world();
  const [bridge] = w.machine.bridges;
  assert.ok(bridge);
  const scanning = await start(w);
  const sign = signInFor(scanning.sign_in_id);
  assert.ok(sign);
  const stopped = await w.run(call(cancel, scanning), "connect");
  assert.ok(stopped._tag === "Success" && stopped.success.cancelled);
  w.holdSwaps.on = true;
  const writing = w.run(
    dispatch(
      bridge,
      call(stateSwap, { key: "write", scope: "test", value: true })
    )
  );
  await swapping(w);
  const id = scanning.sign_in_id;
  await Effect.runPromise(
    Effect.gen(function* duringDispatch() {
      const registering = yield* Effect.forkChild(remember(id, sign, bridge), {
        startImmediately: true,
      });
      const during = signInFor(id);
      w.letSwapsGo();
      yield* Fiber.join(registering);
      const after = signInFor(id);
      assert.equal(during, undefined);
      assert.equal(after, sign);
    })
  );
  await w.run(abandoning(id, sign, Effect.void));
  const written = await writing;
  assert.ok(written._tag === "Success" && written.success.swapped);
});

test("a bound room cannot send from a listed login that nobody keeps", async () => {
  const w = await world({ receiver: LOGIN });
  w.wa.logins.push({
    id: LOGIN,
    name: PHONE,
    state: { state_event: "CONNECTED" },
  });
  const refused = await w.run(call(send, message));
  assert.equal(refused._tag, "Failure");
  assert.ok(!w.hs.recorded.some((each) => each.path.includes("/send/")));
});
