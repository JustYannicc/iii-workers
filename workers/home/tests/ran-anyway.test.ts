// An action that ran is never told as one that did not: an agent that reads "not reachable" tries
// again, and the lock opens twice.
import assert from "node:assert/strict";

import { Effect } from "effect";
import { call, implement } from "iii-effect";
import { GateStandIn } from "person-approval/testing";
import { test } from "vitest";

import {
  askAction,
  callAction,
  callSensitive,
  commandVacuum,
  control,
} from "../src/contracts.ts";
import { providerContracts } from "../src/contracts/provider.ts";
import { withHome } from "../src/testing.ts";
import { fakeBackend } from "./fake-backend.ts";

const RAN = /^it ran, but the state after it could not be read/u;
const SESSION = "session-1";

test("an unlock that ran says so when only its new state cannot be read", async () => {
  const gate = new GateStandIn();
  const { fake, live } = fakeBackend("fake");
  fake.goneAfterActing = true;
  const { run } = withHome([...live, gate.consume], {
    caller: { worker: "harness" },
  });
  const asked = await run(
    call(askAction, {
      action: "lock.unlock",
      target: { entities: ["fake:lock.front_door"] },
    })
  );
  assert.ok(asked._tag === "Success");
  const { quote, words } = asked.success;
  gate.allow(callSensitive, { quote, words }, SESSION);
  const ran = await run(
    call(
      callSensitive,
      { quote, words },
      { metadata: { __harness_session: SESSION } }
    )
  );
  assert.ok(ran._tag === "Failure" && ran.failure._tag === "Unavailable");
  assert.match(ran.failure.reason, RAN);
  assert.match(ran.failure.reason, /look before trying again/u);
  assert.equal(fake.acted.length, 1);
});

/** A home whose backend goes away right after it acts, with everyday kinds exempt. */
const leaving = () => {
  const { fake, live } = fakeBackend("fake");
  fake.goneAfterActing = true;
  const { run } = withHome(live, {
    settings: {
      sensitive: { withoutAsking: ["light", "vacuum", "media_player"] },
    },
  });
  return { fake, run };
};

test("so do an exempt action, a vacuum and a player", async () => {
  const homes = [leaving(), leaving(), leaving()] as const;
  const [light, vacuum, player] = homes;
  const results = await Promise.all([
    light.run(
      call(callAction, {
        action: "light.turn_on",
        target: { entities: ["fake:light.ceiling"] },
      })
    ),
    vacuum.run(
      call(commandVacuum, { command: "dock", vacuum: "fake:vacuum.robot" })
    ),
    player.run(
      call(control, {
        command: "pause",
        players: ["fake:media_player.speaker"],
      })
    ),
  ]);
  for (const result of results) {
    assert.ok(
      result._tag === "Failure" && result.failure._tag === "Unavailable",
      JSON.stringify(result)
    );
    assert.match(result.failure.reason, RAN);
  }
  assert.deepEqual(
    homes.map(({ fake }) => fake.acted.length),
    [1, 1, 1]
  );
});

test("an action on two backends says where it ran when one of them fails", async () => {
  const here = fakeBackend("fake");
  const there = fakeBackend("cabin");
  const { run } = withHome([...here.live, ...there.live], {
    settings: { sensitive: { withoutAsking: ["fan"] } },
  });
  const result = await run(
    call(callAction, {
      action: "fan.turn_on",
      target: { entities: ["fake:fan.down", "cabin:fan.other"] },
    })
  );
  assert.ok(result._tag === "Failure" && result.failure._tag === "Unavailable");
  assert.match(
    result.failure.reason,
    /^it ran on cabin, but not surely on the rest: fake: /u
  );
  assert.equal(there.fake.acted.length, 1);
});

test("a backend still acting is let finish when another refuses at once", async () => {
  const quick = fakeBackend("quick");
  const slow = fakeBackend("slow");
  const { act } = providerContracts("slow");
  const ended: string[] = [];
  const slowly = implement(act, ({ action }) =>
    Effect.sleep("50 millis").pipe(
      Effect.andThen(
        Effect.sync(() => {
          ended.push(action);
          return { response: null };
        })
      )
    )
  );
  const others = slow.live.filter(({ spec }) => spec.id !== act.id);
  const { run } = withHome([...quick.live, ...others, slowly], {
    settings: { sensitive: { withoutAsking: ["fan"] } },
  });
  const result = await run(
    call(callAction, {
      action: "fan.turn_on",
      target: { entities: ["quick:fan.refusing", "slow:fan.refusing"] },
    })
  );
  assert.deepEqual(ended, ["fan.turn_on"], "it had ended before the answer");
  assert.ok(result._tag === "Failure" && result.failure._tag === "Unavailable");
  assert.match(
    result.failure.reason,
    /^it ran on slow, but not surely on the rest: quick: /u
  );
});
