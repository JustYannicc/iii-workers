// @vitest-environment happy-dom
// A sign-in's tab that came back to the console: connect's script takes the hash it brought, opens
// Connections at the service, and the row says how the sign-in ended, read by its attempt.
import assert from "node:assert/strict";

import * as Effect from "effect/Effect";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { waitFor } from "iii-effect";
import { fakeConsole } from "iii-effect-ui/testing";
import { onTestFinished, test } from "vitest";

import { connectionsAt } from "../src/consoles.ts";
import { accountChanged } from "../src/contracts.ts";
import type { accountAttempt } from "../src/contracts.ts";
import { sample } from "../ui/fixtures/sample.ts";
import {
  backIn,
  openWhenBack,
  takeReturn,
  waitForAttempt,
} from "../ui/src/come-back.ts";
import { consoleOf } from "../ui/src/sign-in-tab.ts";
import type { Panels } from "../ui/src/sign-in-tab.ts";
import { problems, snapshot, waitState } from "../ui/src/state.ts";

const ATTEMPT = "0f2b6a1e-1111-4222-8333-444455556666";
const CONSOLE = "https://console.example.com/";

const hashOf = (url: string) => new URL(url).hash;

/** A console opened at `hash`: what its address became, and what connect's script opened. */
const openedAt = (hash: string) => {
  const addresses: string[] = [];
  const opened: Parameters<Panels["open"]>[0][] = [];
  openWhenBack(
    {
      history: {
        replaceState: (_state, _unused, url) => {
          addresses.push(url);
        },
      },
      location: { hash },
    },
    {
      open: (request) => {
        opened.push(request);
      },
    }
  );
  return { addresses, opened };
};

test("the address connect sends a tab back to opens Connections at the service, once", () => {
  const hash = hashOf(
    connectionsAt(CONSOLE, { attempt: ATTEMPT, service: "todoist" })
  );
  assert.deepEqual(openedAt(hash), {
    // The hash goes, so a reload does not open the page again.
    addresses: ["#/"],
    opened: [
      {
        context: { attempt: ATTEMPT, service: "todoist" },
        pageId: "connect-accounts",
      },
    ],
  });
});

test("the button on connect's own page opens Connections with nothing to show", () => {
  assert.deepEqual(openedAt(hashOf(connectionsAt(CONSOLE))).opened, [
    { context: {}, pageId: "connect-accounts" },
  ]);
});

test("any other hash is the console's own and is left alone", () => {
  for (const hash of [
    "",
    "#/",
    "#/traces",
    "#/worker/connect/connect-accounts",
    "#/connect-accounts-other",
  ]) {
    assert.deepEqual(openedAt(hash), { addresses: [], opened: [] }, hash);
  }
});

test("a hash with anything but two plain ids opens Connections and names nothing", () => {
  for (const rest of [
    "todoist",
    "todoist/a/b",
    "todoist/%3Cscript%3E",
    "../x",
    `todoist/${"a".repeat(101)}`,
  ]) {
    assert.deepEqual(backIn(`#/connect-accounts/${rest}`), {}, rest);
  }
});

test("a console without panels keeps its address", () => {
  const addresses: string[] = [];
  openWhenBack(
    {
      history: {
        replaceState: (_state, _unused, url) => {
          addresses.push(url);
        },
      },
      location: { hash: "#/connect-accounts" },
    },
    undefined
  );
  assert.deepEqual(addresses, []);
});

test("the page says its address without a query or a hash", () => {
  assert.equal(
    consoleOf(new URL("https://host.example.com:8443/iii/?a=1#/traces")),
    "https://host.example.com:8443/iii/"
  );
});

const eventFor = (service: string) => ({
  context: { attempt: ATTEMPT, service },
  id: 1,
  pageId: "connect-accounts",
});

test("opening Connections again does not say the same result again", () => {
  const event = { ...eventFor("todoist"), id: 41 };
  assert.ok(takeReturn(event, sample) !== undefined);
  // The console gives a page made anew its last context once more.
  assert.equal(takeReturn(event, sample), undefined);
  assert.ok(takeReturn({ ...event, id: 42 }, sample) !== undefined);
});

/** The page after a tab came back: what connect answers for the attempt decides what it says. */
const comesBack = async (attempt: typeof accountAttempt.output.Type) => {
  const console = fakeConsole((functionId) => {
    switch (functionId) {
      case "connect::accounts::attempt": {
        return attempt;
      }
      case "connect::accounts::list": {
        return { accounts: sample.accounts };
      }
      case "connect::clients::list": {
        return { clients: sample.clients };
      }
      case "connect::services::list": {
        return { services: sample.services };
      }
      default: {
        throw new Error(`not connect's: ${functionId}`);
      }
    }
  });
  const registry = console.registry();
  onTestFinished(() => {
    registry.dispose();
  });
  registry.mount(waitState);
  registry.mount(snapshot);
  const read = await Effect.runPromise(
    AtomRegistry.getResult(registry, snapshot, { suspendOnWaiting: true })
  );
  const wait = waitForAttempt(eventFor("todoist"), read);
  assert.ok(wait !== undefined);
  registry.set(waitState, wait);
  await Effect.runPromise(
    waitFor(
      "the row to stop waiting",
      () => registry.get(waitState).waiting.length === 0,
      { within: "5 seconds" }
    )
  );
  return Object.assign(registry, { fire: console.fire });
};

test("a sign-in the person cancelled says so on its row", async () => {
  const registry = await comesBack({
    reason: { key: "sign-in.declined", text: "planted-words" },
    service: "todoist",
    state: "failed",
  });
  const said = registry.get(problems).todoist ?? "";
  assert.match(said, /declined\. Try again/u);
  assert.ok(!said.includes("planted-words"));
});

test("that a newer sign-in took its place is said until that account connects", async () => {
  const registry = await comesBack({
    account: "work",
    reason: { key: "sign-in.replaced", text: "planted-words" },
    service: "todoist",
    state: "failed",
  });
  const said = () => registry.get(problems).todoist;
  const changed = {
    at: "2026-01-01T00:00:00Z",
    message: "-",
    service: "todoist",
    status: "connected" as const,
  };
  assert.match(said() ?? "", /took this one's place/u);
  await registry.fire(accountChanged.id, { ...changed, account: "home" });
  assert.match(said() ?? "", /took this one's place/u);
  await registry.fire(accountChanged.id, { ...changed, account: "work" });
  await Effect.runPromise(
    waitFor("the sentence to go", () => said() === undefined, {
      within: "5 seconds",
    })
  );
});

test("a sign-in that connected leaves no problem on its row", async () => {
  const registry = await comesBack({
    account: "main",
    service: "todoist",
    state: "done",
  });
  assert.equal(registry.get(problems).todoist, undefined);
});
