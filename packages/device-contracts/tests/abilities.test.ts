import assert from "node:assert/strict";

import { Schema } from "effect";
import { test } from "vitest";

import {
  describeDevices,
  Device,
  DeviceEntry,
  registersFor,
} from "../src/index.ts";

const server = {
  abilities: ["load", "run"],
  kind: "server",
  name: "Attic server",
  namespace: "attic",
} as const;
const desk = {
  abilities: ["files", "load", "run", "screen"],
  kind: "computer",
  name: "Desk",
  namespace: "desk",
} as const;

const rows = (namespace: string, ids: readonly string[]) =>
  ids.map((function_id) => ({ function_id, namespace }));

test("a key's list holds the exact functions of its abilities and nothing that could widen it", () => {
  const list = registersFor(["files", "load", "run", "screen"]);
  assert.equal(new Set(list).size, list.length);
  assert.ok(registersFor(["run"]).includes("shell::exec"));
  assert.ok(!registersFor(["load", "files"]).includes("shell::exec"));
  for (const id of list) {
    assert.match(id, /^(?:coder|computer|shell|system)::/u);
    assert.doesNotMatch(
      id,
      /config|::ui|turns|scaffold|pty|workspace|kill-session-jobs|control/u
    );
  }
  assert.deepEqual(registersFor([]), []);
});

test("a device has an ability once every function it needs is there", () => {
  const all = registersFor(["load", "run"]);
  const workers = [{ namespace: "attic" }];
  const [whole] = describeDevices([server], {
    functions: rows("attic", all),
    workers,
  });
  assert.ok(Schema.is(Device)(whole));
  assert.equal(whole.state, "connected");
  assert.deepEqual(
    whole.abilities.map((each) => each.ability),
    ["load", "run"]
  );
  const [half] = describeDevices([server], {
    functions: rows(
      "attic",
      all.filter((id) => id !== "shell::exec")
    ),
    workers,
  });
  assert.deepEqual(
    half?.abilities.map((each) => each.ability),
    ["load"]
  );
});

test("what a device isn't allowed is not reported, even when it is registered", () => {
  const [device] = describeDevices([server], {
    functions: rows("attic", [...registersFor(["screen", "load"]), "a::b"]),
    workers: [{ namespace: "attic" }],
  });
  assert.deepEqual(
    device?.abilities.map((each) => each.ability),
    ["load"]
  );
});

test("another machine's functions never count, and an unlisted machine does not exist", () => {
  const devices = describeDevices([server], {
    functions: [
      ...rows("default", registersFor(["run", "load"])),
      ...rows("stranger", registersFor(["run", "load"])),
    ],
    workers: [{ namespace: "default" }, { namespace: "stranger" }],
  });
  assert.deepEqual(devices, [
    {
      abilities: [],
      kind: "server",
      name: "Attic server",
      namespace: "attic",
      state: "away",
    },
  ]);
});

test("a device that went away offers nothing, though its functions are still listed", () => {
  const [device] = describeDevices([desk], {
    functions: rows("desk", registersFor(["run"])),
    workers: [],
  });
  assert.equal(device?.state, "away");
  assert.deepEqual(device?.abilities, []);
});

test("an entry needs a namespace of its own and at least one ability", () => {
  const valid = Schema.is(DeviceEntry);
  assert.ok(valid(server));
  assert.ok(!valid({ ...server, namespace: "default" }));
  assert.ok(!valid({ ...server, abilities: [] }));
  assert.ok(!valid({ ...server, abilities: ["everything"] }));
  assert.ok(!valid({ ...server, name: "" }));
});
