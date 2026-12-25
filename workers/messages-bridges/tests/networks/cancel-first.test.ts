// Cancel, or a code asked for in place of the QR, just after the phone confirmed: the device is on
// the phone's list by then, while the bridge has no login yet and forgets it when stopped.
import assert from "node:assert/strict";

import { Effect } from "effect";
import { call } from "iii-effect";
import { test, vi } from "vitest";

import { step } from "../../src/contracts.ts";
import { signInsHeld } from "../../src/sign-in-registry.ts";
import { keptAccounts } from "../../src/sign-in-state.ts";
import { LOGIN, bridge } from "../bridge.ts";
import { cancelled } from "../cancelling.ts";
import { BRIDGE_SECRET, world } from "../world.ts";

const setup = async (network: "whatsapp" | "signal", receiver?: string) => {
  const signal = bridge(BRIDGE_SECRET);
  const secondBridge = signal.handle;
  const w = await world(
    receiver === undefined ? { secondBridge } : { receiver, secondBridge }
  );
  const at = network === "whatsapp" ? w.wa : signal;
  const service = `messages-bridges-${network}`;
  const advance = async (input: Omit<typeof step.input.Type, "service">) => {
    const answer = await w.run(call(step, { ...input, service }), "connect");
    assert.ok(answer._tag === "Success", JSON.stringify(answer));
    return answer.success;
  };
  /** A sign-in whose code the bridge waits on, and the bridge's own process for it. */
  const shown = async (account: string, besides: readonly string[] = []) => {
    const first = await advance({ account });
    assert.ok("show" in first, JSON.stringify(first));
    const sign = { account, service, sign_in_id: first.sign_in_id };
    await advance({ account, sign_in_id: first.sign_in_id });
    const process = await vi.waitFor(() => {
      const held = at.held().find((each) => !besides.includes(each));
      assert.ok(held !== undefined);
      return held;
    });
    return { process, sign };
  };
  const stops = () =>
    at.recorded.filter(({ path }) => path.startsWith("/login/cancel/")).length;
  return { advance, at, shown, stops, w };
};

for (const network of ["whatsapp", "signal"] as const) {
  test(`${network}: Cancel just after the phone confirmed answers at once, and leaves no linked device`, async () => {
    const { at, shown, stops, w } = await setup(network);
    const { process, sign } = await shown("home");
    at.confirm(process);
    await cancelled(w, sign, async () => {
      // A stop sent now would leave the device: the bridge gets time to see one.
      await vi
        .waitFor(
          () => {
            assert.equal(stops(), 1);
          },
          { timeout: 500 }
        )
        .catch(() => {});
      assert.equal(stops(), 0);
      at.scan(process);
      await vi.waitFor(() => {
        assert.deepEqual([...at.linked], []);
      });
    });
    assert.deepEqual(at.logins, []);
    const kept = await w.run(keptAccounts);
    assert.ok(kept._tag === "Success");
    assert.deepEqual(kept.success, []);
  });

  test(`${network}: a new sign-in right after Cancel has the old one stopped within moments, and is kept`, async () => {
    const { advance, at, shown, stops, w } = await setup(network);
    const { sign } = await shown("home");
    await cancelled(w, sign, async () => {
      const before = Date.now();
      const again = await shown("home");
      assert.ok(Date.now() - before < 10_000);
      assert.equal(stops(), 1);
      at.scan(again.process);
      const { account, sign_in_id } = again.sign;
      assert.ok("done" in (await advance({ account, sign_in_id })));
    });
    assert.equal(at.logins.length, 1);
    assert.equal(at.linked.size, 1);
  });
}

test("whatsapp: a pairing code just typed on the phone, then Cancel, leaves no linked device", async () => {
  const { advance, at, shown, w } = await setup("whatsapp");
  const { sign } = await shown("home");
  const { account, sign_in_id } = sign;
  const asked = await advance({ account, input: { use: "code" }, sign_in_id });
  assert.ok("ask" in asked, JSON.stringify(asked));
  const [field] = asked.ask;
  assert.ok(field !== undefined);
  const code = await advance({
    account,
    input: { [field.name]: "+12025550123" },
    sign_in_id,
  });
  assert.ok("show" in code && code.show === "code", JSON.stringify(code));
  await advance({ account, sign_in_id });
  const process = await vi.waitFor(() => {
    const [held] = at.held();
    assert.ok(held !== undefined);
    return held;
  });
  at.confirm(process);
  await cancelled(w, sign, async () => {
    at.scan(process);
    await vi.waitFor(() => {
      assert.deepEqual([...at.linked], []);
    });
  });
  assert.deepEqual(at.logins, []);
});

test("whatsapp: a login cancelled while another sign-in is open is ended once that one is over", async () => {
  const { at, shown, w } = await setup("whatsapp");
  const main = await shown("home");
  const other = await shown("work", [main.process]);
  await cancelled(w, main.sign, async () => {
    at.scan(main.process);
    await vi.waitFor(() => {
      assert.equal(signInsHeld().length, 1);
    });
    // The other sign-in may be the same phone's: the login is not touched while that one is open.
    assert.deepEqual([...at.linked.values()], [LOGIN]);
    await cancelled(w, other.sign, async () => {
      at.timeOut(other.process);
      await vi.waitFor(() => {
        assert.deepEqual([...at.linked], []);
      });
    });
  });
  assert.deepEqual(at.logins, []);
});

test("whatsapp: a login cancelled while another phone signs in is ended once that phone is kept, which stays", async () => {
  const { at, shown, w } = await setup("whatsapp", LOGIN);
  const main = await shown("home");
  const other = await shown("work", [main.process]);
  await cancelled(w, main.sign, async () => {
    at.scan(main.process);
    await vi.waitFor(() => {
      assert.equal(signInsHeld().length, 1);
    });
    assert.deepEqual([...at.linked.values()], [LOGIN]);
    at.scan(other.process, "41790000099");
    at.holdLogouts.on = true;
    const done = await w.run(
      Effect.tap(call(step, { ...other.sign }), (answer) =>
        Effect.promise(async () => {
          // Answered while the other login's logout still waits at the bridge.
          assert.ok("done" in answer, JSON.stringify(answer));
          await vi.waitFor(() => {
            assert.equal(at.heldLogouts.length, 1);
          });
          at.letLogoutsGo();
          await vi.waitFor(() => {
            assert.deepEqual([...at.linked.values()], ["41790000099"]);
          });
        })
      ),
      "connect"
    );
    assert.ok(done._tag === "Success", JSON.stringify(done));
  });
});

test("whatsapp: a logout tried again leaves the login to another account's sign-in begun meanwhile, which keeps it", async () => {
  const { advance, at, shown, w } = await setup("whatsapp", LOGIN);
  const main = await shown("home");
  at.scan(main.process);
  // The scan lands as a code is asked for: its logout is held at the bridge, then answered 503.
  at.holdLogouts.on = true;
  at.logoutFails.status = 503;
  const { account, sign_in_id } = main.sign;
  const code = advance({ account, input: { use: "code" }, sign_in_id });
  await vi.waitFor(() => {
    assert.equal(at.heldLogouts.length, 1);
  });
  const other = await shown("work");
  at.holdLogouts.on = false;
  at.letLogoutsGo();
  assert.ok("ask" in (await code));
  at.logoutFails.status = undefined;
  at.scan(other.process);
  assert.ok(
    "done" in
      (await advance({ account: "work", sign_in_id: other.sign.sign_in_id }))
  );
  await cancelled(w, main.sign, async () => {
    await vi.waitFor(() => {
      assert.deepEqual(signInsHeld(), []);
    });
  });
  const logouts = at.recorded.filter(({ path }) => path.startsWith("/logout/"));
  assert.equal(logouts.length, 1);
  assert.deepEqual(
    at.logins.map(({ id }) => id),
    [LOGIN]
  );
});
