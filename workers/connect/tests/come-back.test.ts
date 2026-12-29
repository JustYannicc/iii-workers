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
import { readAs } from "../ui/src/both-ways.ts";
import { takeReturn, waitForAttempt } from "../ui/src/come-back.ts";
import { backIn, openWhenBack } from "../ui/src/open-when-back.ts";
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
type Answer = typeof accountAttempt.output.Type;

const comesBack = async (
  attempt: () => Answer,
  /** The account the page waits for, when it started the sign-in itself. */
  account?: string,
  meanwhile?: (console: ReturnType<typeof fakeConsole>) => Promise<void>
) => {
  const console = fakeConsole((functionId) => {
    switch (functionId) {
      case "connect::accounts::attempt": {
        return attempt();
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
  registry.set(
    waitState,
    account === undefined || wait.type !== "start"
      ? wait
      : { ...wait, entry: { ...wait.entry, account } }
  );
  if (meanwhile !== undefined) {
    await Effect.runPromise(
      waitFor(
        "the attempt to be read",
        () =>
          console.calls.some(
            ({ functionId }) => functionId === "connect::accounts::attempt"
          ),
        { within: "5 seconds" }
      )
    );
    await meanwhile(console);
  }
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
  const registry = await comesBack(() => ({
    reason: { key: "sign-in.declined", text: "planted-words" },
    service: "todoist",
    state: "failed",
  }));
  const said = readAs(registry.get(problems).todoist ?? "", false);
  assert.match(said, /declined\. Try again/u);
  assert.ok(!said.includes("planted-words"));
});

const replaced: typeof accountAttempt.output.Type = {
  reason: { key: "sign-in.replaced", text: "planted-words" },
  service: "todoist",
  state: "failed",
};
const connected = (account: string) => ({
  account,
  at: "2026-01-01T00:00:00Z",
  message: "-",
  service: "todoist",
  status: "connected" as const,
});

test("that a newer sign-in took its place is said until that account connects", async () => {
  const registry = await comesBack(() => replaced, "work");
  const said = () => registry.get(problems).todoist;
  assert.match(readAs(said() ?? "", false), /took this one's place/u);
  await registry.fire(accountChanged.id, connected("home"));
  assert.match(readAs(said() ?? "", false), /took this one's place/u);
  await registry.fire(accountChanged.id, connected("work"));
  await Effect.runPromise(
    waitFor("the sentence to go", () => said() === undefined, {
      within: "5 seconds",
    })
  );
});

test("an account that connects takes only that sentence away, not another its row says by then", async () => {
  const registry = await comesBack(() => replaced, "work");
  registry.set(problems, { todoist: "something else" });
  await registry.fire(accountChanged.id, connected("work"));
  await registry.fire(accountChanged.id, connected("work"));
  assert.equal(registry.get(problems).todoist, "something else");
});

test("an account that connected before the page read that a newer sign-in took over is told nothing of it", async () => {
  const waiting = { service: "todoist", state: "waiting" } as const;
  let answer: typeof accountAttempt.output.Type = waiting;
  const registry = await comesBack(
    () => answer,
    "work",
    async ({ fire }) => {
      answer = replaced;
      await fire(accountChanged.id, connected("work"));
    }
  );
  assert.equal(registry.get(problems).todoist, undefined);
});

test("one that still waited after its account connected is told when a later one takes its place", async () => {
  const waiting = { service: "todoist", state: "waiting" } as const;
  let answer: Answer = waiting;
  const registry = await comesBack(
    () => answer,
    "work",
    async (console) => {
      const reads = () =>
        console.calls.filter(
          ({ functionId }) => functionId === "connect::accounts::attempt"
        ).length;
      const before = reads();
      await console.fire(accountChanged.id, connected("work"));
      await Effect.runPromise(
        waitFor("it to be read again", () => reads() > before, {
          within: "5 seconds",
        })
      );
      answer = replaced;
    }
  );
  assert.match(
    readAs(registry.get(problems).todoist ?? "", false),
    /took this one's place/u
  );
});

test("a sign-in that connected leaves no problem on its row", async () => {
  const registry = await comesBack(() => ({
    account: "main",
    service: "todoist",
    state: "done",
  }));
  assert.equal(registry.get(problems).todoist, undefined);
});
