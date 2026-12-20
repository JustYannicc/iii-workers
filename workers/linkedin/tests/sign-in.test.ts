// A person signing LinkedIn in by hand, as connect's Connections page starts it: web-sessions opens
// a tab, the person signs in on LinkedIn's own page and presses Continue, and web-sessions checks
// the tab by LinkedIn's description before it keeps the session. The stand-in's pages carry the
// nav LinkedIn ships now, whose class names are build hashes, so only the server's answer to a
// signed-in page tells a member from a visitor.
import assert from "node:assert/strict";

import { Effect, Layer } from "effect";
import {
  call,
  CurrentInvocation,
  memoryState,
  serve,
  testLayer,
} from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { afterAll, test } from "vitest";
import { listAccounts, register, signIn } from "web-sessions/contracts";
import { signInResultsLayer } from "web-sessions/testing";

// oxlint-disable-next-line import/no-relative-packages -- the kit's own functions, run here as on an engine
import {
  listAccountsLive,
  signInLive,
} from "../../web-sessions/src/account-functions.ts";
// oxlint-disable-next-line import/no-relative-packages -- the browser a tab of the kit's is
import type { Tab } from "../../web-sessions/src/browser.ts";
// oxlint-disable-next-line import/no-relative-packages -- as above
import { registerLive } from "../../web-sessions/src/functions.ts";
// oxlint-disable-next-line import/no-relative-packages -- as above
import { Operator } from "../../web-sessions/src/owners.ts";
// oxlint-disable-next-line import/no-relative-packages -- as above
import { paceWith } from "../../web-sessions/src/pace.ts";
// oxlint-disable-next-line import/no-relative-packages -- as above
import { settings as kitSettings } from "../../web-sessions/src/settings.ts";
// oxlint-disable-next-line import/no-relative-packages -- as above
import { memorySessions } from "../../web-sessions/src/store.ts";
// oxlint-disable-next-line import/no-relative-packages -- the kit's browser for tests: real HTTP, a person in the tab
import { fakeBrowser } from "../../web-sessions/src/testing/fake-browser.ts";
// oxlint-disable-next-line import/no-relative-packages -- iii's secrets worker in memory, as the kit tests on
import { fakeSecrets } from "../../web-sessions/src/testing/secrets.ts";
// oxlint-disable-next-line import/no-relative-packages -- the kit's own test settings and wait
import {
  defaults as kitDefaults,
  until,
} from "../../web-sessions/tests/harness.ts";
import manifest from "../package.json" with { type: "json" };
import { describeLinkedIn } from "../src/site.ts";
import { PASSWORD, startStandIn, USER } from "./stand-in/site.ts";

const site = await startStandIn();
afterAll(async () => {
  await site.close();
});

/**
 * Runs an effect as a call from `worker`: the test layer names a caller only inside an invocation,
 * so a call made straight from a test says who it is, as the engine would.
 */
const asWorker = <A, E, R>(effect: Effect.Effect<A, E, R>, worker: string) =>
  Effect.provideService(effect, CurrentInvocation, {
    caller: { function: undefined, invocation: undefined, worker },
    functionId: `${worker}::test`,
    invocationId: "test",
    within: undefined,
  });

/** What the person does in the Browser panel: fill in LinkedIn's form, maybe submit it, press Continue. */
const person =
  (submits: boolean) =>
  async (tab: Tab): Promise<boolean> =>
    await Effect.runPromise(
      Effect.gen(function* signsIn() {
        for (const [css, value] of [
          ["#username", USER],
          ["#password", PASSWORD],
        ] as const) {
          if ((yield* tab.locate({ css }, true))._tag === "Some") {
            yield* tab.type(value);
          }
        }
        const submit = yield* tab.locate(
          { css: 'button[type="submit"]' },
          false
        );
        if (submits && submit._tag === "Some") {
          yield* tab.click(submit.value);
        }
        return true;
      })
    );

/**
 * LinkedIn registered by its worker, an account signed in by the person as connect starts it, and
 * the account's state once the sign-in has ended. One engine's state, seen by each worker in turn.
 */
const signedInByPerson = async (submits: boolean, origin = site.origin) => {
  const browser = fakeBrowser();
  browser.person = person(submits);
  const state = memoryState();
  const secrets = fakeSecrets(new Map());
  const as =
    (name: string) =>
    async <A, E>(effect: Effect.Effect<A, E, IIIWorker>) =>
      await Effect.runPromise(
        asWorker(effect, name).pipe(
          Effect.provide(
            serve(registerLive, signInLive, listAccountsLive).pipe(
              Layer.provide(
                Layer.mergeAll(
                  browser.layer,
                  memorySessions(),
                  paceWith(0),
                  signInResultsLayer,
                  kitSettings.of(kitDefaults),
                  // As shipped: Connect manages accounts.
                  Layer.succeed(Operator)({
                    handOver: {},
                    managers: ["connect"],
                    owners: {},
                  })
                )
              ),
              Layer.provideMerge(testLayer({ intercept: secrets, name, state }))
            )
          )
        )
      );
  await as(manifest.name)(
    call(register, { ...describeLinkedIn(250), origins: [origin] })
  );
  return await as("connect")(
    Effect.gen(function* signsIn() {
      const started = yield* call(signIn, {
        account: "main",
        site: "linkedin",
      });
      assert.equal(started.state, "signing_in");
      const seen = yield* until(
        "the person's sign-in to end",
        call(listAccounts, { site: "linkedin" }),
        (found) => found.accounts.some((a) => a.state !== "signing_in")
      );
      return seen.accounts.find((a) => a.account === "main");
    })
  );
};

test("a person who signs in on LinkedIn and presses Continue leaves the account connected", async () => {
  const account = await signedInByPerson(true);
  assert.deepEqual(
    { state: account?.state, why: account?.why },
    { state: "connected", why: undefined }
  );
});

test("Continue pressed without signing in leaves the account needing its person, signed out", async () => {
  const account = await signedInByPerson(false);
  assert.deepEqual(
    { state: account?.state, why: account?.why },
    { state: "needs_person", why: "signed_out" }
  );
});

for (const [feedRedirect, why] of [
  ["/uas/login", "signed_out"],
  ["/checkpoint/challenge/abc", "confirm_identity"],
  ["/security/challenge", "confirm_identity"],
  ["/consent/", "consent"],
  ["/unrecognized", "unexpected_redirect"],
] as const) {
  test(`a feed redirect to ${feedRedirect} explains what stopped sign-in`, async ({
    onTestFinished,
  }) => {
    const other = await startStandIn({ feedRedirect });
    onTestFinished(other.close);
    const account = await signedInByPerson(true, other.origin);
    assert.equal(account?.state, "needs_person");
    assert.equal(account.why, why);
  });
}

test("an unavailable feed does not say the member signed out", async ({
  onTestFinished,
}) => {
  const other = await startStandIn({ feedUnavailable: true });
  onTestFinished(other.close);
  const account = await signedInByPerson(true, other.origin);
  assert.equal(account?.why, "sign_in_failed");
});
