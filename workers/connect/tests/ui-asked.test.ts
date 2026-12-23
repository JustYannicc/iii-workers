// What the page remembers of a sign-in for several services, by how it ended: its ticks while they
// may be wanted again, and whether the provider may have refused it.
import assert from "node:assert/strict";

import { Effect, Schema } from "effect";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { fakeConsole } from "iii-effect-ui/testing";
import { onTestFinished, test, vi } from "vitest";

import {
  accountAttempt,
  removeAccount,
  renameAccount,
  signInHereFn,
  signInTab,
} from "../src/contracts.ts";
import { sample } from "../ui/fixtures/sample.ts";
import {
  askedLast,
  hereFallback,
  problems,
  removeHere,
  renameHere,
  shown,
  startSignIn,
  waitState,
} from "../ui/src/state.ts";
import { signInsOf } from "../ui/src/suites.ts";
import type { Account, Action } from "../ui/src/suites.ts";
import { answers } from "./service-answers.ts";

const found = signInsOf(sample.services, [], sample.clients).find(
  ({ id }) => id === "google"
);
assert.ok(found);
const google = found;
const review = {
  account: "main",
  address: "https://accounts.google.com",
  callback: "https://auth.example.com/connect/callback",
  client: "Google",
  confirm: "reviewed",
  moves: [],
  registration: { id: "google-app", ref: "legacy" },
  service: "gmail",
  services: ["Gmail", "Google Drive"],
};
const several: Action = {
  confirmed: true,
  first: review,
  input: { service: "gmail", services: ["gmail", "google-drive"] },
  kind: "sign-in",
};
const one: Action = { ...several, input: { service: "gmail" } };

const [, main] = sample.accounts;
assert.ok(main);

type Status = typeof accountAttempt.output.Type;

const waiting: Status = { service: "gmail", state: "waiting" };

/** Starts a sign-in in iii's browser whose attempt reads `status`, over in `lastsMs`. */
const page = (
  status: Status,
  lastsMs = 600_000,
  accounts: readonly Account[] | "unreadable" = []
) => {
  const other = answers([]);
  let started = 0;
  let listing: Promise<string> | undefined;
  const client = fakeConsole((id, payload) => {
    switch (id) {
      case accountAttempt.id: {
        const input = Schema.decodeUnknownSync(accountAttempt.input)(payload);
        return input.attempt === "attempt-1" ? status : waiting;
      }
      case "connect::accounts::list": {
        if (accounts === "unreadable") {
          throw new Error("the engine is not back yet");
        }
        return listing === undefined
          ? { accounts }
          : listing.then(() => ({ accounts }));
      }
      case renameAccount.id:
      case removeAccount.id: {
        return { account: "main", service: "google" };
      }
      case signInTab.id: {
        return assert.fail("the checklist asked already");
      }
      case signInHereFn.id: {
        return {
          account: "main",
          attempt: `attempt-${(started += 1)}`,
          expires_at: new Date(Date.now() + lastsMs).toISOString(),
          outcome: "opened",
          tab: "tab-1",
        };
      }
      default: {
        return other(id, payload);
      }
    }
  });
  const registry = client.registry();
  onTestFinished(() => {
    registry.dispose();
  });
  registry.mount(shown);
  registry.mount(askedLast);
  registry.mount(waitState);
  return {
    /** Holds every read of the accounts until the promise it is given is done. */
    hold: (until: Promise<string>) => {
      listing = until;
    },
    /** How many times the accounts were asked for once a sign-in had started. */
    asking: () =>
      client.calls
        .slice(
          client.calls.findIndex((each) => each.functionId === signInHereFn.id)
        )
        .filter((each) => each.functionId === "connect::accounts::list").length,
    waits: () => registry.get(waitState).waiting.map(({ attempt }) => attempt),
    last: () => registry.get(askedLast).get("google"),
    problem: () => registry.get(problems).google,
    fallback: () => registry.get(hereFallback).google,
    remove: () => {
      registry.set(removeHere, { account: "main", suite: google, who: "Ada" });
    },
    rename: () => {
      registry.set(renameHere, {
        account: "main",
        suite: google,
        to: "personal",
        who: "Ada",
      });
    },
    start: async (action: Action) => {
      registry.set(startSignIn, {
        action,
        confirm: async () => await Promise.resolve(true),
        inBrowser: { private: false },
        suite: google,
      });
      await Effect.runPromise(
        AtomRegistry.getResult(registry, startSignIn, {
          suspendOnWaiting: true,
        })
      );
    },
  };
};

const failed = (key: string): Status => ({
  reason: { key, text: "It failed." },
  service: "gmail",
  state: "failed",
});

test("a sign-in for several services is remembered while it waits, and one for a single service is not", async () => {
  const { last, start } = page(waiting);
  await start(several);
  assert.deepEqual(last(), { input: several.input, refused: false });
  await start(one);
  assert.equal(last(), undefined);
});

test.each([
  ["it did not complete", failed("sign-in.not-completed")],
  ["it ran out", failed("sign-in.expired")],
  ["connect has forgotten it", { service: "", state: "gone" } as const],
])("the provider may have refused it when %s", async (_how, status) => {
  const { last, start } = page(status);
  await start(several);
  await vi.waitFor(() => {
    assert.equal(last()?.refused, true);
  });
});

test.each(["sign-in.declined", "sign-in.already-connected"])(
  "%s is no refusal of the provider's",
  async (key) => {
    const { last, start } = page(failed(key));
    await start(several);
    await vi.waitFor(() => {
      assert.ok(last() !== undefined);
    });
    assert.equal(last()?.refused, false);
  }
);

test("one that connected is forgotten", async () => {
  const { last, start } = page({
    account: "main",
    service: "gmail",
    state: "done",
  });
  await start(several);
  await vi.waitFor(() => {
    assert.equal(last(), undefined);
  });
});

test("one whose tab in iii's browser ran out may have been refused", async () => {
  const { last, start } = page(waiting, 0);
  await start(several);
  await vi.waitFor(() => {
    assert.equal(last()?.refused, true);
  });
});

test("one that finished while the page slept past its end is not called run out", async () => {
  const { last, problem, start, waits } = page(waiting, 0, [
    { ...main, services: ["google-drive"] },
  ]);
  await start(several);
  await vi.waitFor(() => {
    assert.deepEqual(waits(), []);
  });
  assert.equal(last(), undefined);
  assert.equal(problem(), undefined);
});

test("one that ran out while the accounts cannot be read is still said to have", async () => {
  const { fallback, last, problem, start, waits } = page(
    waiting,
    0,
    "unreadable"
  );
  await start(several);
  await vi.waitFor(() => {
    assert.match(problem() ?? "", /expired/u);
  });
  assert.deepEqual(waits(), []);
  assert.equal(fallback(), true);
  assert.equal(last()?.refused, true);
});

const gone: Status = { service: "", state: "gone" };

test("a finished sign-in connect has forgotten since is not called run out", async () => {
  // One of what it asked for is enough: the provider may have withheld the rest.
  const { last, problem, start } = page(gone, 600_000, [
    { ...main, services: ["google-drive"] },
  ]);
  await start(several);
  await vi.waitFor(() => {
    assert.equal(last(), undefined);
  });
  assert.equal(problem(), undefined);
});

test("a forgotten sign-in whose account was kept under another name is not called run out", async () => {
  const { last, problem, start } = page(gone, 600_000, [
    { ...main, account: "work" },
  ]);
  await start(several);
  await vi.waitFor(() => {
    assert.equal(last(), undefined);
  });
  assert.equal(problem(), undefined);
});

test("a forgotten sign-in that brought nothing says so and offers a new tab", async () => {
  // One of another service that came meanwhile is not this one's.
  const { fallback, last, problem, start } = page(gone, 600_000, [
    { ...main, account: "work", service: "slack" },
  ]);
  await start(several);
  await vi.waitFor(() => {
    assert.equal(last()?.refused, true);
  });
  assert.match(problem() ?? "", /expired/u);
  assert.equal(fallback(), true);
});

test.each(["rename", "remove"] as const)(
  "after a %s nothing is offered for the account as it was",
  async (change) => {
    const opened = page(failed("sign-in.not-completed"));
    await opened.start({
      ...several,
      input: { ...several.input, account: "main" },
    });
    await vi.waitFor(() => {
      assert.equal(opened.last()?.refused, true);
    });
    opened[change]();
    await vi.waitFor(() => {
      assert.equal(opened.last(), undefined);
    });
  }
);

test("a sign-in started while the page asks about a forgotten one keeps its own wait", async () => {
  const { asking, hold, last, problem, start, waits } = page(gone);
  const read = Promise.withResolvers<string>();
  hold(read.promise);
  await start(several);
  await vi.waitFor(() => {
    assert.ok(asking() > 0, "the page asks about the forgotten one");
  });
  await start(several);
  read.resolve("read");
  await read.promise;
  await vi.waitFor(() => {
    assert.deepEqual(waits(), ["attempt-2"]);
  });
  assert.equal(last()?.refused, false);
  assert.equal(problem(), undefined);
});

test("another account renamed to the one a refused sign-in was for is not offered it", async () => {
  const opened = page(failed("sign-in.not-completed"));
  await opened.start({
    ...several,
    input: { ...several.input, account: "personal" },
    first: { ...review, account: "personal" },
  });
  await vi.waitFor(() => {
    assert.equal(opened.last()?.refused, true);
  });
  // main becomes personal, a name no account had while the sign-in ran.
  opened.rename();
  await vi.waitFor(() => {
    assert.equal(opened.last(), undefined);
  });
});
