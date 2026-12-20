import assert from "node:assert/strict";

import { Schema } from "effect";
import type { Json } from "effect/Schema";
import { test } from "vitest";

import { describeRelay, RelayAnswer } from "../src/index.ts";

const display = {
  namespace: "display",
  role: "protected-display",
  worker: "adb",
};
const mobile = { namespace: "mobile", role: "phone-fallback", worker: "adb" };
const router = { namespace: "edge", role: "router", worker: "ssh" };
const devices = [display, mobile, router];
const inspect = (namespace: string, name: string) => {
  const result = describeRelay(devices, { function: name, namespace });
  assert.ok(Schema.is(RelayAnswer)(result));
  return result;
};

test("one namespace and one relay kind, even when the same capability exists twice", () => {
  for (const device of [mobile, display]) {
    assert.deepEqual(inspect(device.namespace, "android::screenshot"), {
      function: "android::screenshot",
      namespace: device.namespace,
      state: "unbound",
      worker: "adb",
    });
  }
  assert.deepEqual(inspect("edge", "ssh::exec"), {
    function: "ssh::exec",
    namespace: "edge",
    state: "unbound",
    worker: "ssh",
  });
  for (const result of [
    inspect("display", "ssh::exec"),
    inspect("edge", "android::ui"),
    inspect("missing", "android::ui"),
  ]) {
    assert.deepEqual(result, { reason: "unavailable", state: "refused" });
  }
});

test("the protected display refuses general controls and has no restart or network operation", () => {
  for (const name of ["android::shell", "android::install", "android::ui"]) {
    assert.deepEqual(inspect("display", name), {
      reason: "protected",
      state: "refused",
    });
    assert.equal(inspect("mobile", name).state, "unbound");
  }
  for (const name of ["android::restart", "android::network", "audio::play"]) {
    assert.equal(inspect("display", name).state, "refused");
  }
});

test("conflicting namespace bindings never pick the first relay", () => {
  const duplicate = { ...mobile, namespace: "display" };
  for (const roster of [
    [display, duplicate],
    [duplicate, display],
  ]) {
    assert.deepEqual(
      describeRelay(roster, { function: "android::ui", namespace: "display" }),
      { reason: "unavailable", state: "refused" }
    );
  }
});

test("reject connection data, command payloads and caller overrides without quoting them", () => {
  const request = { function: "android::screenshot", namespace: "display" };
  const invalid = { reason: "invalid", state: "refused" };
  for (const field of [
    "address",
    "key",
    "command",
    "worker",
    "role",
    "account",
  ]) {
    const extra: Json = { ...request, [field]: "fixture" };
    assert.deepEqual(describeRelay(devices, extra), invalid);
  }
  assert.deepEqual(
    describeRelay([{ ...display, worker: "ssh" }], request),
    invalid
  );
  assert.deepEqual(
    describeRelay([{ ...display, address: "fixture" }], request),
    invalid
  );
});

test("a transport cannot describe another transport's function or a grant", () => {
  const valid = Schema.is(RelayAnswer);
  const reply = {
    function: "ssh::exec",
    namespace: "edge",
    state: "unbound",
    worker: "ssh",
  };
  assert.ok(valid(reply));
  assert.equal(valid({ ...reply, worker: "adb" }), false);
  assert.equal(valid({ ...reply, state: "allowed" }), false);
});
