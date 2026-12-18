// A call's payload reaches the console's client and nothing of the page keeps it while the answer
// is outstanding: the client may hold a call for as long as its connection is down, and a page's
// registry is gone long before, so a pasted key must not outlive it through the call.
import assert from "node:assert/strict";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";

import type { ExtensionIii } from "@iii-dev/console-ui";
import * as Predicate from "effect/Predicate";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as Schema from "effect/Schema";
import { defineFunction } from "iii-effect/contract";
import { test } from "vitest";

import { action, callNow, consoleClient } from "../src/index.ts";
import { fakeConsole } from "../src/testing.ts";

const keep = defineFunction({
  description: "Keeps a key.",
  id: "keys::keep",
  input: Schema.Struct({ key: Schema.String }),
  output: Schema.Struct({}),
});

/** One turn of the event loop: a WeakRef's target is kept until the turn it was read in ends. */
const turn = async () => {
  const { promise, resolve } = Promise.withResolvers<"turned">();
  setImmediate(() => {
    resolve("turned");
  });
  await promise;
};

/** Collects garbage over `turns` turns of the event loop, with V8's own collector. */
const collect = async (turns: number): Promise<void> => {
  if (turns === 0) {
    return;
  }
  await turn();
  setFlagsFromString("--expose_gc");
  runInNewContext("gc()");
  await collect(turns - 1);
};

/** Waits until the console's client has been handed `count` calls. */
const handed = async (calls: readonly unknown[], count: number) => {
  if (calls.length < count) {
    await turn();
    await handed(calls, count);
  }
};

/**
 * A console whose client takes each call and never answers, holding the call's answer as the
 * browser SDK holds a call it queued: what the page handed it is weakly referenced, so a test can
 * tell whether anything else keeps it.
 */
const holdingConsole = () => {
  const base = fakeConsole(() => ({}));
  const handedOver: WeakRef<object>[] = [];
  const outstanding: ((reason: Error) => void)[] = [];
  /** Takes the call's arguments out of `sent`, keeping a weak reference to its payload. */
  const record = (sent: Parameters<ExtensionIii["call"]>) => {
    const [, payload] = sent.splice(0);
    if (Predicate.isObject(payload)) {
      handedOver.push(new WeakRef(payload));
    }
  };
  // What it was handed is taken out of its arguments before it waits, so its own suspended frame
  // is not what keeps the payload.
  const call: ExtensionIii["call"] = async (...sent) => {
    record(sent);
    const { promise, reject } = Promise.withResolvers<never>();
    outstanding.push(reject);
    return await promise;
  };
  return { handedOver, iii: { ...base.iii, call }, outstanding };
};

/** Sets the action with a fresh input, and hands back only a weak reference to it. */
const sendKey = (
  registry: AtomRegistry.AtomRegistry,
  atom: ReturnType<typeof action<{ readonly key: string }, object, never>>
) => {
  const input = { key: `k-pasted-${crypto.randomUUID()}` };
  registry.set(atom, input);
  return new WeakRef(input);
};

test("a call outstanding at the console's client keeps nothing of its payload once the page is gone", async () => {
  const console = holdingConsole();
  const registry = AtomRegistry.make({
    initialValues: [[consoleClient, console.iii]],
  });
  const keepKey = action(keep);
  registry.mount(keepKey);
  const given = sendKey(registry, keepKey);
  await handed(console.handedOver, 1);
  assert.equal(console.outstanding.length, 1, "the call is outstanding");
  registry.dispose();
  await collect(4);
  assert.equal(given.deref(), undefined, "the page's input is still held");
  assert.equal(
    console.handedOver[0]?.deref(),
    undefined,
    "the payload handed to the client is still held"
  );
  // The client still holds the call: it may answer it, long after.
  assert.equal(console.outstanding.length, 1);
});

test("a call still waiting on the console's client keeps nothing of the payload it handed over", async () => {
  const console = holdingConsole();
  const input = { key: `k-pasted-${crypto.randomUUID()}` };
  const waiting = callNow(console.iii, keep, input);
  await handed(console.handedOver, 1);
  await collect(4);
  assert.equal(
    console.handedOver[0]?.deref(),
    undefined,
    "the payload handed to the client is still held"
  );
  // The call is still outstanding, and its caller still has what it asked with.
  assert.equal(console.outstanding.length, 1);
  assert.ok(input.key.startsWith("k-pasted-"));
  console.outstanding[0]?.(new Error("the page went away"));
  await assert.rejects(waiting);
});
