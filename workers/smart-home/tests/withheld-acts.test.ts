// What acting answers and what home raises hand out no withheld entity either: a call naming one
// is answered as one not there, what a call reaches comes back without it, a change of one is not
// raised. An away rule gives the same answer whether anyone is home or not.
import assert from "node:assert/strict";

import { Schema } from "effect";
import { call, defineFunction, implement } from "iii-effect";
import { GateStandIn } from "person-approval/testing";
import { test } from "vitest";

import {
  askAction,
  callAction,
  callSensitive,
  Change,
  clean,
  control,
  reportChanges,
} from "../src/contracts.ts";
import { withHome } from "../src/testing.ts";
import { changeOf, fakeBackend, flatOf } from "./fake-backend.ts";
import { failureOf, noPresence, PERSON, TRACKER } from "./presence.ts";

const SESSION = "session-1";
const inSession = { metadata: { __harness_session: SESSION } };

/** The fake's flat with the given entities moved into `area`. */
const placed = (entities: readonly string[], area: string) => {
  const flat = flatOf();
  flat.states = flat.states.map((each) =>
    entities.includes(each.entity) ? { ...each, area } : each
  );
  return flat;
};

const settingsOf = (withheld?: readonly string[]) =>
  withheld === undefined ? {} : { settings: { withheld } };

test("smart-home::actions::call and ask answer a withheld target as not there, and run nothing", async () => {
  const { fake, live } = fakeBackend("fake");
  const { run } = withHome(live);
  const asks = [
    { action: "homeassistant.update_entity", target: { entities: [PERSON] } },
    { action: "device_tracker.see", target: { entities: [TRACKER] } },
  ];
  const called = await Promise.all(
    asks.map(async (input) => await run(call(callAction, input)))
  );
  const asked = await Promise.all(
    asks.map(async (input) => await run(call(askAction, input)))
  );
  assert.deepEqual(
    [
      ...called.map((answer) => failureOf(answer)._tag),
      ...asked.map((answer) => failureOf(answer)._tag),
    ],
    ["NotFound", "NotFound", "NotFound", "NotFound"]
  );
  assert.deepEqual(fake.reached, []);
  assert.deepEqual(fake.acted, []);
});

test("what an action reaches comes back without a withheld entity", async () => {
  // A person on the landing beside the phone's battery: nothing there to switch, so the call is
  // everyday and runs.
  const flat = placed(["person.zq", "sensor.phone_battery"], "landing");
  const changed = async (withheld?: readonly string[]) => {
    const { live } = fakeBackend("fake", flat);
    const { run } = withHome(live, settingsOf(withheld));
    const result = await run(
      call(callAction, {
        action: "homeassistant.update_entity",
        target: { areas: ["fake:landing"] },
      })
    );
    assert.ok(result._tag === "Success", JSON.stringify(result));
    return result;
  };
  const shut = await changed();
  noPresence(JSON.stringify(shut));
  assert.ok(
    shut.success.changed.some(
      (state) =>
        state.entity === "fake:sensor.phone_battery" && state.state === "80"
    )
  );
  const open = await changed([]);
  assert.ok(
    open.success.changed.some(
      (state) => state.entity === PERSON && state.state === "zqzone"
    )
  );
});

test("a Sensitive answer names no withheld entity it matched", async () => {
  // A person in the hallway, made sensitive by name, so the call that reaches it is refused.
  const flat = placed(["person.zq"], "hallway");
  const matched = async (withheld?: readonly string[]) => {
    const { live } = fakeBackend("fake", flat);
    const { run } = withHome(live, {
      settings: {
        ...settingsOf(withheld).settings,
        sensitive: { entities: ["*person.zq"] },
      },
    });
    const result = await run(
      call(callAction, {
        action: "homeassistant.update_entity",
        target: { areas: ["fake:hallway"] },
      })
    );
    assert.ok(result._tag === "Failure" && result.failure._tag === "Sensitive");
    return result.failure.matched;
  };
  const shut = await matched();
  noPresence(JSON.stringify(shut));
  assert.ok(shut.includes("an entity home does not hand out"));
  const opened = await matched([]);
  assert.ok(opened.includes(PERSON));
});

test("smart-home::actions::call-sensitive reads back no withheld entity", async () => {
  // A person in the hallway beside the lock, which the floor sends to a person.
  const flat = placed(["person.zq"], "hallway");
  const ran = async (withheld?: readonly string[]) => {
    const gate = new GateStandIn();
    const { live } = fakeBackend("fake", flat);
    const { run } = withHome([...live, gate.consume], {
      caller: { worker: "harness" },
      ...settingsOf(withheld),
    });
    const asked = await run(
      call(askAction, {
        action: "homeassistant.update_entity",
        target: { areas: ["fake:hallway"] },
      })
    );
    assert.ok(asked._tag === "Success", JSON.stringify(asked));
    const input = { quote: asked.success.quote, words: asked.success.words };
    gate.allow(callSensitive, input, SESSION);
    const result = await run(call(callSensitive, input, inSession));
    assert.ok(result._tag === "Success", JSON.stringify(result));
    return { asked, result };
  };
  const shut = await ran();
  noPresence(JSON.stringify(shut));
  assert.ok(
    shut.result.success.changed.some(
      (state) => state.entity === "fake:lock.front_door"
    )
  );
  const open = await ran([]);
  assert.ok(
    open.result.success.changed.some((state) => state.entity === PERSON)
  );
});

test("a shortcut naming a withheld entity answers it as not there", async () => {
  const { fake, live } = fakeBackend("fake");
  const { run } = withHome(live, {
    settings: { withheld: ["person", "device_tracker", "media_player"] },
  });
  const [vacuum, joined] = await Promise.all([
    run(call(clean, { vacuum: PERSON })),
    run(
      call(control, {
        command: "pause",
        players: ["fake:media_player.speaker"],
      })
    ),
  ]);
  assert.equal(failureOf(vacuum)._tag, "NotFound");
  assert.equal(failureOf(joined)._tag, "NotFound");
  assert.deepEqual(fake.acted, []);
});

/** A backend's own function that reports, so the report comes from inside its invocation. */
const relay = defineFunction({
  description: "Reports changes as a backend does.",
  error: Schema.Unknown,
  id: "fake::home::relay",
  input: Schema.Struct({ changes: Schema.Array(Change) }),
  output: Schema.Struct({ raised: Schema.Int }),
});
const relayLive = implement(relay, ({ changes }) =>
  call(reportChanges, { changes })
);

/** What home raises when a backend reports a person, a tracked phone and a lock changing. */
const raisedWith = async (withheld?: readonly string[]) => {
  const { live } = fakeBackend("fake");
  const { raised, run } = withHome([...live, relayLive], {
    workerName: "fake",
    ...settingsOf(withheld),
  });
  const result = await run(
    call(relay, {
      changes: [
        changeOf("person.zq", "home", "zqzone"),
        changeOf("device_tracker.zq_phone", "home", "zqzone"),
        changeOf("lock.front_door", "unlocked", "locked"),
      ],
    })
  );
  assert.ok(result._tag === "Success");
  return raised.map((change) => [change.entity, change.state]);
};

test("smart-home::on-change raises no change of a withheld kind", async () => {
  const shut = await raisedWith();
  noPresence(JSON.stringify(shut));
  assert.deepEqual(shut, [["fake:lock.front_door", "locked"]]);
  const opened = await raisedWith([]);
  assert.deepEqual(opened, [
    [PERSON, "zqzone"],
    [TRACKER, "zqzone"],
    ["fake:lock.front_door", "locked"],
  ]);
});

const vacuumAction = async (
  action: string,
  nobodyHome: boolean,
  withheld?: readonly string[]
) => {
  const flat = flatOf();
  flat.nobodyHome = nobodyHome;
  const { fake, live } = fakeBackend("fake", flat);
  const { run } = withHome(live, {
    settings: {
      ...settingsOf(withheld).settings,
      sensitive: { withoutAsking: ["vacuum"] },
    },
  });
  const result = await run(
    call(callAction, {
      action,
      target: { entities: ["fake:vacuum.upstairs"] },
    })
  );
  return { acted: fake.acted, result };
};

test("starting a vacuum gives the same refusal at home and away by default", async () => {
  const away = await vacuumAction("vacuum.start", true);
  const home = await vacuumAction("vacuum.start", false);
  assert.deepEqual(away.acted, []);
  assert.deepEqual(home.acted, []);
  assert.ok(away.result._tag === "Failure" && home.result._tag === "Failure");
  const { failure } = away.result;
  assert.ok(failure._tag === "Sensitive");
  assert.deepEqual(failure.matched, ["vacuum.start"]);
  assert.equal(failure.use, "smart-home::actions::ask");
  assert.equal(JSON.stringify(failure), JSON.stringify(home.result.failure));
});

test("with nothing withheld, starting a vacuum asks only when nobody is home", async () => {
  const away = await vacuumAction("vacuum.start", true, []);
  const home = await vacuumAction("vacuum.start", false, []);
  assert.deepEqual(away.acted, []);
  assert.ok(
    away.result._tag === "Failure" && away.result.failure._tag === "Sensitive"
  );
  assert.deepEqual(away.result.failure.matched, [
    "vacuum.start while nobody is home",
  ]);
  assert.equal(home.result._tag, "Success");
  assert.deepEqual(
    home.acted.map(({ action }) => action),
    ["vacuum.start"]
  );
});

test("docking an exempt vacuum stays everyday with people withheld", async () => {
  const { acted, result } = await vacuumAction("vacuum.return_to_base", true);
  assert.equal(result._tag, "Success");
  assert.deepEqual(
    acted.map(({ action }) => action),
    ["vacuum.return_to_base"]
  );
});
