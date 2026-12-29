// What was judged is what runs. An area or a device is resolved once, by the backend's reach, and
// act is sent the entities it resolved to by id, so the backend never resolves it again into
// something the layer did not judge. A quote keeps those entities, so a person's allow covers
// what was there when they were asked.
import assert from "node:assert/strict";

import { call } from "iii-effect";
import { GateStandIn } from "person-approval/testing";
import { test } from "vitest";

import { askAction, callAction, callSensitive } from "../src/contracts.ts";
import { withHome } from "../src/testing.ts";
import { fakeBackend, flatOf } from "./fake-backend.ts";

const SESSION = "session-1";
const inSession = { metadata: { __harness_session: SESSION } };

test("an area is sent to act as the entities judged in it, never as the area", async () => {
  const { fake, live } = fakeBackend("fake");
  const { run } = withHome(live, {
    settings: { sensitive: { withoutAsking: ["light"] } },
  });
  const result = await run(
    call(callAction, {
      action: "light.turn_on",
      target: { areas: ["fake:living_room"] },
    })
  );
  assert.ok(result._tag === "Success");
  const [reached] = fake.reached;
  const [acted] = fake.acted;
  // Judged on the area, run on what reach resolved it to.
  assert.deepEqual(reached?.target, { areas: ["living_room"] });
  assert.deepEqual(acted?.target, { entities: ["light.ceiling"] });
});

test("an entity named is sent as named", async () => {
  const { fake, live } = fakeBackend("fake");
  const { run } = withHome(live, {
    settings: { sensitive: { withoutAsking: ["light"] } },
  });
  const result = await run(
    call(callAction, {
      action: "light.turn_on",
      target: { entities: ["fake:light.ceiling"] },
    })
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(fake.acted[0]?.target, { entities: ["light.ceiling"] });
});

test("a quote runs the entities judged when it was asked, not what the area holds later", async () => {
  const flat = flatOf();
  const gate = new GateStandIn();
  const { fake, live } = fakeBackend("fake", flat);
  const { run } = withHome([...live, gate.consume], {
    caller: { worker: "harness" },
  });
  const asked = await run(
    call(askAction, {
      action: "lock.unlock",
      target: { areas: ["fake:hallway"] },
    })
  );
  assert.ok(asked._tag === "Success");
  // The words say it as asked, and what is there; the person allows that.
  assert.match(
    asked.success.words,
    /everything in fake:hallway.*fake:lock\.front_door/u
  );
  // A second lock appears in the hallway before the person allows the quote.
  const front = flat.states.find((each) => each.entity === "lock.front_door");
  assert.ok(front !== undefined);
  flat.states.push({ ...front, entity: "lock.back_door", name: "Back door" });
  const input = { quote: asked.success.quote, words: asked.success.words };
  gate.allow(callSensitive, input, SESSION);
  const ran = await run(call(callSensitive, input, inSession));
  assert.ok(ran._tag === "Success");
  assert.deepEqual(
    fake.acted.map(({ action, target }) => [action, target]),
    [["lock.unlock", { entities: ["lock.front_door"] }]]
  );
});
