import assert from "node:assert/strict";

import { Effect } from "effect";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { fakeConsole, typedFailure } from "iii-effect-ui/testing";
import { test, vi } from "vitest";

import {
  accounts,
  asTyped,
  challenge,
  connectAws,
  dismissSignIn,
  region,
  signInPrompt,
  startUrl,
} from "../ui/src/state.ts";

const input = {
  account: "main",
  start_url: "https://example.awsapps.com/start",
  region: "eu-west-1",
};
const code = {
  account: input.account,
  attempt: "sample",
  code: "WXYZ-1234",
  expires_at: "2099-01-01T00:00:00Z",
  link: "https://example.awsapps.com/start/#/device?user_code=WXYZ-1234",
};
const listing = {
  accounts: [],
  default: null,
  refreshed_at: null,
  sign_in: "main",
};
const connection = {
  service: "aws",
  sign_in_url: "https://example.com/connect/start?service=aws",
};
const missing = (id: string) =>
  typedFailure(id, { ...connection, _tag: "AccountNotFound", available: [] });

const read = (registry: AtomRegistry.AtomRegistry) =>
  AtomRegistry.getResult(registry, accounts, { suspendOnWaiting: true });

test("a scheduled read after removal clears the renewal fields before offering a new sign-in", async () => {
  let removed = false;
  const console = fakeConsole((id) => {
    if (removed) {
      throw missing(id);
    }
    throw typedFailure(id, {
      ...connection,
      _tag: "SignInRequired",
      account: input.account,
      reason: "Expired.",
    });
  });
  const registry = console.registry();
  registry.mount(startUrl);
  registry.mount(region);
  await Effect.runPromise(Effect.flip(read(registry)));
  assert.deepEqual(registry.get(signInPrompt), {
    kind: "renew",
    account: "main",
  });
  registry.set(startUrl, input.start_url);
  registry.set(region, input.region);
  await console.fire("aws::accounts::check");
  await Effect.runPromise(Effect.flip(read(registry)));
  assert.equal(registry.get(startUrl), input.start_url);
  removed = true;
  await console.fire("aws::accounts::check");
  // A second change within a second is read when that second is over.
  await vi.waitFor(
    () => {
      assert.deepEqual(registry.get(signInPrompt), { kind: "new" });
    },
    { timeout: 5000 }
  );
  assert.equal(registry.get(startUrl), "");
  assert.equal(registry.get(region), "");
  assert.ok(
    console.calls.every((call) => call.functionId === "aws::accounts::list")
  );
});

test("a new sign-in sends no name, and signing in again names the account it renews", () => {
  const portal = input.start_url;
  assert.deepEqual(asTyped(portal, input.region, undefined), {
    region: input.region,
    start_url: portal,
  });
  assert.deepEqual(asTyped(portal, " ", undefined), { start_url: portal });
  assert.deepEqual(asTyped(portal, "", "work"), {
    account: "work",
    again: true,
    start_url: portal,
  });
});

test("a background listing cannot hide an active verification code", async () => {
  const asked = Promise.withResolvers<boolean>();
  const finish = Promise.withResolvers<{
    state: "connected";
    account: string;
  }>();
  let available = false;
  const console = fakeConsole(async (id) => {
    if (id === "aws::sign-in::start") {
      return code;
    }
    if (id === "aws::sign-in::state") {
      asked.resolve(true);
      return await finish.promise;
    }
    if (!available) {
      throw missing(id);
    }
    return listing;
  });
  const registry = console.registry();
  registry.mount(accounts);
  registry.mount(signInPrompt);
  registry.mount(challenge);
  registry.mount(connectAws);
  await Effect.runPromise(Effect.flip(read(registry)));
  registry.set(connectAws, input);
  await asked.promise;
  available = true;
  await console.fire("aws::accounts::check");
  await Effect.runPromise(read(registry));
  const prompt = registry.get(signInPrompt);
  const shown = registry.get(challenge);
  finish.resolve({ state: "connected", account: input.account });
  await Effect.runPromise(AtomRegistry.getResult(registry, connectAws));
  await Effect.runPromise(read(registry));
  assert.deepEqual(prompt, { kind: "new" });
  assert.equal(shown?.code, code.code);
  assert.equal(registry.get(challenge), undefined);
  assert.equal(registry.get(signInPrompt), undefined);
});

test("a browser ahead of Connect keeps the code and polls until Connect decides", async () => {
  const answers = [
    { state: "waiting" },
    { state: "connected", account: "main" },
  ];
  const console = fakeConsole((id) =>
    id === "aws::sign-in::start"
      ? { ...code, expires_at: "2000-01-01T00:00:00Z" }
      : answers.shift()
  );
  const registry = console.registry();
  registry.mount(challenge);
  registry.mount(connectAws);
  const shown: string[] = [];
  registry.subscribe(challenge, (value) => {
    if (value !== undefined) {
      shown.push(value.code);
    }
  });
  registry.set(connectAws, input);
  const result = await Effect.runPromise(
    AtomRegistry.getResult(registry, connectAws)
  );
  assert.equal(result.state, "connected");
  assert.deepEqual(shown, [code.code]);
  assert.deepEqual(
    console.calls.map((call) => call.functionId),
    ["aws::sign-in::start", "aws::sign-in::state", "aws::sign-in::state"]
  );
});

for (const state of ["failed", "over"] as const) {
  test(`another listing cannot hide the ${state} result or change the retry for work`, async () => {
    const renew = state === "over";
    const named = { ...input, account: "work" };
    const work = renew ? { ...named, again: true } : named;
    const prompt = renew ? { kind: "renew", account: "work" } : { kind: "new" };
    const decision = { state, reason: renew ? "Expired." : "Declined." };
    const asked = Promise.withResolvers<boolean>();
    const finish = Promise.withResolvers<typeof decision>();
    let available = false;
    const console = fakeConsole(async (id) => {
      if (id === "aws::sign-in::start") {
        return { ...code, account: work.account };
      }
      if (id === "aws::sign-in::state") {
        asked.resolve(true);
        return await finish.promise;
      }
      if (available) {
        return listing;
      }
      if (renew) {
        throw typedFailure(id, {
          ...connection,
          _tag: "SignInRequired",
          account: work.account,
          reason: "Expired.",
        });
      }
      throw missing(id);
    });
    const registry = console.registry();
    registry.mount(accounts);
    registry.mount(connectAws);
    registry.mount(signInPrompt);
    registry.mount(startUrl);
    registry.mount(region);
    await Effect.runPromise(Effect.flip(read(registry)));
    assert.deepEqual(registry.get(signInPrompt), prompt);
    registry.set(startUrl, work.start_url);
    registry.set(region, work.region);
    registry.set(connectAws, work);
    await asked.promise;
    available = true;
    await console.fire("aws::accounts::check");
    assert.deepEqual(await Effect.runPromise(read(registry)), listing);
    finish.resolve(decision);
    const answer = async () =>
      await Effect.runPromise(
        AtomRegistry.getResult(registry, connectAws, { suspendOnWaiting: true })
      );
    assert.deepEqual(await answer(), decision);
    assert.equal(registry.get(challenge), undefined);
    assert.deepEqual(registry.get(signInPrompt), prompt);
    await console.fire("aws::accounts::check");
    await Effect.runPromise(read(registry));
    assert.deepEqual(registry.get(signInPrompt), prompt);
    assert.equal(registry.get(startUrl), work.start_url);
    assert.equal(registry.get(region), work.region);
    assert.deepEqual(await answer(), decision);
    registry.set(connectAws, work);
    assert.deepEqual(await answer(), decision);
    assert.deepEqual(registry.get(signInPrompt), prompt);
    registry.set(dismissSignIn, undefined);
    assert.ok(AsyncResult.isInitial(registry.get(connectAws)));
    assert.equal(registry.get(signInPrompt), undefined);
    assert.deepEqual(await Effect.runPromise(read(registry)), listing);
  });
}

test("a failed status read drops the code, and dismissing leaves no code of it", async () => {
  const asked = Promise.withResolvers<boolean>();
  const refuse = Promise.withResolvers<boolean>();
  const console = fakeConsole(async (id) => {
    if (id === "aws::sign-in::start") {
      return code;
    }
    if (id === "aws::sign-in::state") {
      asked.resolve(true);
      await refuse.promise;
      throw typedFailure(id, {
        _tag: "ServiceUnavailable",
        reason: "Connect did not answer the sign-in request. Try again.",
        service: "aws",
      });
    }
    throw missing(id);
  });
  const registry = console.registry();
  registry.mount(connectAws);
  registry.mount(challenge);
  registry.set(connectAws, input);
  await asked.promise;
  assert.deepEqual(registry.get(challenge), code);
  refuse.resolve(true);
  const failure = await Effect.runPromise(
    Effect.flip(
      AtomRegistry.getResult(registry, connectAws, { suspendOnWaiting: true })
    )
  );
  assert.equal(failure._tag, "ServiceUnavailable");
  assert.equal(registry.get(challenge), undefined);
  registry.set(dismissSignIn, undefined);
  assert.ok(AsyncResult.isInitial(registry.get(connectAws)));
  assert.equal(registry.get(challenge), undefined);
});

test("a reset or a new submit drops the shown code before the next start answers", async ({
  onTestFinished,
}) => {
  const polled = [0, 1, 2].map(() => Promise.withResolvers<boolean>());
  const third = Promise.withResolvers<boolean>();
  // Status reads stay unanswered, so each attempt keeps showing its code.
  const pending = Promise.withResolvers<never>();
  let starts = 0;
  let polls = 0;
  const named = ["main", "main", "work"];
  const console = fakeConsole(async (id) => {
    if (id === "aws::sign-in::start") {
      starts += 1;
      if (starts === 3) {
        await third.promise;
      }
      return { ...code, account: named[starts - 1] };
    }
    if (id === "aws::sign-in::state") {
      polled[polls]?.resolve(true);
      polls += 1;
      return await pending.promise;
    }
    throw missing(id);
  });
  const registry = console.registry();
  onTestFinished(() => {
    registry.dispose();
  });
  registry.mount(connectAws);
  registry.mount(challenge);
  registry.set(connectAws, input);
  await polled[0]?.promise;
  assert.equal(registry.get(challenge)?.account, "main");
  registry.set(connectAws, Atom.Reset);
  assert.equal(registry.get(challenge), undefined);
  registry.set(connectAws, input);
  await polled[1]?.promise;
  assert.equal(registry.get(challenge)?.account, "main");
  registry.set(connectAws, { ...input, account: "work" });
  assert.equal(registry.get(challenge), undefined);
  third.resolve(true);
  await polled[2]?.promise;
  assert.equal(registry.get(challenge)?.account, "work");
});
