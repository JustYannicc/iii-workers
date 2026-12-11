// The console page's state (ui/src/state.ts) read as atoms over an in-memory console client: the
// two lists read through connect's contracts, read again when a function that changes them runs,
// a sign-in opened in a tab of its own, its typed failure, and the account event that ends a wait.
import assert from "node:assert/strict";
import { test } from "node:test";

import * as Effect from "effect/Effect";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { fakeConsole, typedFailure } from "iii-effect-ui/testing";

import { UnknownService } from "../src/contracts.ts";
import type { AccountEvent } from "../src/contracts.ts";
import { sample } from "../ui/fixtures/sample.ts";
import type { Opener, SignInTab } from "../ui/src/sign-in-tab.ts";
import {
  accounts,
  announcement,
  problems,
  services,
  shown,
  startSignIn,
  waitState,
} from "../ui/src/state.ts";
import { suitesOf } from "../ui/src/suites.ts";
import type { SuiteRow } from "../ui/src/suites.ts";

const BASE = "https://engine.example.com:3111";
const CHANGES = [
  "connect::accounts::on-changed",
  "connect::accounts::set-default",
  "connect::accounts::rename",
  "connect::services::register",
  "connect::services::remove",
];

type Answer = (functionId: string, payload: unknown) => unknown;

/** Connect as the page reads it: the sample lists, and a link for every sign-in. */
const connect =
  (signIn?: Answer): Answer =>
  (functionId, payload) => {
    switch (functionId) {
      case "connect::services::list": {
        return { services: sample.services };
      }
      case "connect::accounts::list": {
        return { accounts: sample.accounts };
      }
      case "connect::accounts::sign-in": {
        return signIn === undefined
          ? {
              account: "main",
              service: "todoist",
              url: `${BASE}/connect/start?service=todoist`,
            }
          : signIn(functionId, payload);
      }
      default: {
        throw new Error(`not connect's: ${functionId}`);
      }
    }
  };

type Tab = SignInTab & { at: string | null; closed: boolean };

/** A browser that opens stand-in tabs. */
const browser = (): Opener & { readonly tabs: Tab[] } => {
  const tabs: Tab[] = [];
  return {
    host: "console.example.com",
    open: () => {
      const tab: Tab = {
        at: null,
        close: () => {
          tab.closed = true;
        },
        closed: false,
        location: {
          replace: (url: string) => {
            tab.at = url;
          },
        },
        opener: {},
      };
      tabs.push(tab);
      return tab;
    },
    tabs,
  };
};

const suite = (id: string): SuiteRow => {
  const found = suitesOf(sample.services, sample.accounts).find(
    (each) => each.id === id
  );
  assert.ok(found, `the sample has a ${id} suite`);
  return found;
};

/** Opens Todoist's first sign-in and waits until it is on its way, or failed. */
const startTodoist = async (
  registry: AtomRegistry.AtomRegistry,
  opener: Opener
) => {
  const todoist = suite("todoist");
  registry.set(startSignIn, {
    action: todoist.connect,
    browser: opener,
    suite: todoist,
  });
  await Effect.runPromise(
    AtomRegistry.getResult(registry, startSignIn, { suspendOnWaiting: true })
  );
};

await test("the page reads both lists through connect's contracts, watching what changes them", async () => {
  const console = fakeConsole(connect());
  const registry = console.registry();
  registry.mount(shown);
  await Effect.runPromise(AtomRegistry.getResult(registry, services));
  await Effect.runPromise(AtomRegistry.getResult(registry, accounts));
  const { data, error } = registry.get(shown);
  assert.equal(error, null);
  assert.deepEqual(data, sample);
  assert.deepEqual(console.calls.map((each) => each.functionId).toSorted(), [
    "connect::accounts::list",
    "connect::services::list",
  ]);
  // Each list watches every function whose calls change it.
  assert.deepEqual(
    console.observers.map((each) => each.source).toSorted(),
    [...CHANGES, ...CHANGES].toSorted()
  );
});

await test("the page reads again when an account's default changes anywhere", async () => {
  let listed = sample.accounts;
  const console = fakeConsole((functionId, payload) =>
    functionId === "connect::accounts::list"
      ? { accounts: listed }
      : connect()(functionId, payload)
  );
  const registry = console.registry();
  registry.mount(shown);
  await Effect.runPromise(AtomRegistry.getResult(registry, accounts));
  listed = sample.accounts.map((each) => ({
    ...each,
    default: each.account === "work",
  }));
  await console.fire("connect::accounts::set-default");
  const after = await Effect.runPromise(
    AtomRegistry.getResult(registry, accounts, { suspendOnWaiting: true })
  );
  assert.deepEqual(after.accounts, listed);
  assert.deepEqual(registry.get(shown).data?.accounts, listed);
});

await test("a read that fails says why, and keeps nothing it never had", async () => {
  const console = fakeConsole(() => {
    throw Object.assign(new Error("function not found"), {
      code: "function_not_found",
    });
  });
  const registry = console.registry();
  registry.mount(shown);
  await Effect.runPromise(
    Effect.flip(AtomRegistry.getResult(registry, services))
  );
  const { data, error } = registry.get(shown);
  assert.equal(data, null);
  assert.equal(error, "function not found");
});

await test("a sign-in asks connect for its link and opens it in a tab of its own, waiting for it", async () => {
  const console = fakeConsole(connect());
  const registry = console.registry();
  registry.mount(waitState);
  const opener = browser();
  await startTodoist(registry, opener);
  assert.deepEqual(
    console.calls.filter(
      (each) => each.functionId === "connect::accounts::sign-in"
    ),
    [
      {
        functionId: "connect::accounts::sign-in",
        payload: { service: "todoist" },
      },
    ]
  );
  assert.equal(opener.tabs[0]?.at, `${BASE}/connect/start?service=todoist`);
  assert.equal(opener.tabs[0]?.opener, null);
  assert.deepEqual(registry.get(waitState).waiting, [
    { account: "main", name: "Todoist", suite: "todoist" },
  ]);
  assert.equal(
    registry.get(announcement)?.text,
    "The Todoist sign-in opened in a new tab."
  );
});

await test("connect's account event ends the wait and is said out loud", async () => {
  const console = fakeConsole(connect());
  const registry = console.registry();
  registry.mount(waitState);
  await startTodoist(registry, browser());
  const event: AccountEvent = {
    account: "main",
    at: "2026-03-01T09:00:00Z",
    message: "Connected.",
    service: "todoist",
    status: "connected",
  };
  await console.fire("connect::accounts::on-changed", event);
  assert.deepEqual(registry.get(waitState).waiting, []);
  assert.deepEqual(registry.get(announcement), {
    seq: 2,
    text: "Todoist: main is connected.",
    urgency: "polite",
  });
});

await test("a sign-in connect refuses with a typed failure shows its sentence and stops waiting", async () => {
  const refusal = new UnknownService({ known: ["gmail"], service: "todoist" });
  const console = fakeConsole(
    connect(() => {
      throw typedFailure("connect::accounts::sign-in", {
        _tag: "UnknownService",
        known: refusal.known,
        service: refusal.service,
      });
    })
  );
  const registry = console.registry();
  registry.mount(waitState);
  const opener = browser();
  await startTodoist(registry, opener);
  assert.deepEqual(registry.get(problems), { todoist: refusal.message });
  assert.deepEqual(registry.get(waitState).waiting, []);
  assert.equal(opener.tabs[0]?.closed, true);
  assert.equal(opener.tabs[0]?.at, null);
});
