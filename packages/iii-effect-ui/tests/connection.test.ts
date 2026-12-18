import assert from "node:assert/strict";

import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { test } from "vitest";

import {
  connected,
  connectionState,
  ConsoleNotConnected,
  consoleClient,
  requireConnected,
} from "../src/index.ts";
import { fakeConsole } from "../src/testing.ts";

const STATES = [
  ["disconnected", false],
  ["connecting", false],
  ["connected", true],
  ["reconnecting", false],
  ["failed", false],
] as const;

/** Whether `requireConnected` lets a write through on `registry`. */
const letsThrough = (registry: AtomRegistry.AtomRegistry) =>
  Exit.isSuccess(
    Effect.runSyncExit(
      requireConnected.pipe(
        Effect.provideService(AtomRegistry.AtomRegistry, registry)
      )
    )
  );

test("each of the browser SDK's five states decodes, and only connected is connected", () => {
  for (const [state, isConnected] of STATES) {
    const registry = fakeConsole(() => ({}), { state }).registry();
    assert.equal(registry.get(connectionState), state);
    assert.equal(registry.get(connected), isConnected, state);
    assert.equal(letsThrough(registry), isConnected, state);
  }
});

test("a state that is none of the five is not connected", () => {
  for (const garbage of [
    "Connected",
    "open",
    "",
    1,
    true,
    null,
    undefined,
    { state: "connected" },
    ["connected"],
  ]) {
    const registry = fakeConsole(() => ({}), { state: garbage }).registry();
    assert.equal(registry.get(connectionState), undefined);
    assert.equal(registry.get(connected), false, JSON.stringify(garbage));
    assert.equal(letsThrough(registry), false);
  }
});

test("before the console says anything, the tab is not connected", () => {
  const registry = fakeConsole(() => ({}), {
    firesOnSubscribe: false,
  }).registry();
  assert.equal(registry.get(connectionState), undefined);
  assert.equal(registry.get(connected), false);
  assert.equal(letsThrough(registry), false);
});

test("with no console client at all, the tab is not connected", () => {
  const registry = AtomRegistry.make({
    initialValues: [[consoleClient, undefined]],
  });
  assert.equal(registry.get(connected), false);
  assert.equal(letsThrough(registry), false);
});

test("a console without the listener (an older one) is not connected", () => {
  const { iii } = fakeConsole(() => ({}));
  const older = {
    ...iii,
    addConnectionStateListener: () => {
      throw new TypeError("addConnectionStateListener is not a function");
    },
  };
  const registry = AtomRegistry.make({
    initialValues: [[consoleClient, older]],
  });
  assert.equal(registry.get(connected), false);
  assert.equal(letsThrough(registry), false);
});

test("connected follows the console's events as they come, and garbage takes it down", () => {
  const console = fakeConsole(() => ({}), { firesOnSubscribe: false });
  const registry = console.registry();
  registry.mount(connected);
  assert.equal(registry.get(connected), false);
  console.connection("connected");
  assert.equal(registry.get(connected), true);
  assert.equal(letsThrough(registry), true);
  console.connection("reconnecting");
  assert.equal(registry.get(connectionState), "reconnecting");
  assert.equal(registry.get(connected), false);
  console.connection("connected");
  assert.equal(registry.get(connected), true);
  console.connection({ not: "a state" });
  assert.equal(registry.get(connectionState), undefined);
  assert.equal(registry.get(connected), false);
});

test("the refusal is ConsoleNotConnected, carrying the state the console last said", () => {
  const registry = fakeConsole(() => ({}), {
    state: "reconnecting",
  }).registry();
  const exit = Effect.runSyncExit(
    Effect.flip(
      requireConnected.pipe(
        Effect.provideService(AtomRegistry.AtomRegistry, registry)
      )
    )
  );
  assert.ok(Exit.isSuccess(exit));
  assert.ok(exit.value instanceof ConsoleNotConnected);
  assert.equal(exit.value.state, "reconnecting");
});

test("the fake console is connected unless a test says otherwise", () => {
  const registry = fakeConsole(() => ({})).registry();
  assert.equal(registry.get(connected), true);
});
