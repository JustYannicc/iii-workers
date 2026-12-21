// A person's sign-in outlives the call that started it. What it learns lands on a wide event of
// its own, never on the call's, which was emitted when the call answered.
import "iii-effect/private";
import assert from "node:assert/strict";

import { Effect, Predicate } from "effect";
import { call } from "iii-effect";
import { onTestFinished, test } from "vitest";

import { discover, listAccounts, register, signIn } from "../src/contracts.ts";
import { fakeBrowser } from "../src/testing/fake-browser.ts";
import { harness, until } from "./harness.ts";
import { describeStandIn } from "./stand-in/site.ts";

const who = { site: "stand-in", account: "personal" };
const site = describeStandIn("https://shop.example.com");
const signedIn = '<main data-user="personal">Account</main>';
const POST_EMIT = "after the wide event was emitted";

for (const task of [signIn.id, discover.id]) {
  test(`${task} keeps defects out of the person's background event`, async () => {
    const browser = fakeBrowser({
      beforeOpen: () => Effect.die(new Error("SyntheticTabDefect")),
    });
    const h = harness({ browser });
    const result = await h.run(
      Effect.gen(function* failedOpen() {
        yield* call(register, site);
        const refused =
          task === signIn.id
            ? yield* Effect.flip(call(signIn, who))
            : yield* Effect.flip(
                call(discover, { site: who.site, guest: true })
              );
        assert.equal(refused._tag, "SiteUnavailable");
        return yield* until(
          "the background failure event",
          Effect.sync(() =>
            h.events.find((event) => event.action === `${task}#person`)
          ),
          (event) => event !== undefined
        );
      })
    );
    assert.ok(result._tag === "Success");
    assert.doesNotMatch(JSON.stringify(h.events), /SyntheticTabDefect/u);
    assert.equal(result.success?.outcome, "failure");
    const error = result.success?.error;
    assert.ok(Predicate.hasProperty(error, "message"));
    assert.equal(error.message, "[redacted]");
    assert.equal(Predicate.hasProperty(error, "stack"), false);
  });
}

/** What evlog says when a key is set on an event it already emitted; everything else passes. */
const droppedKeys = () => {
  const said: string[] = [];
  const { warn } = console;
  console.warn = (...args: unknown[]) => {
    const text = args.map(String).join(" ");
    if (text.includes(POST_EMIT)) {
      said.push(text);
      return;
    }
    warn(...args);
  };
  onTestFinished(() => {
    console.warn = warn;
  });
  return said;
};

test("a person's sign-in is logged on its own wide event and drops nothing", async () => {
  const dropped = droppedKeys();
  const browser = fakeBrowser({
    send: async () => await Promise.resolve(new Response(signedIn)),
  });
  browser.person = async () => await Promise.resolve(true);
  const h = harness({ browser });
  const own = `${signIn.id}#person`;
  const result = await h.run(
    Effect.gen(function* signInOnce() {
      yield* call(register, site);
      yield* call(signIn, who);
      yield* until(
        "the sign-in to finish",
        call(listAccounts, {}),
        (out) => out.accounts[0]?.state === "connected"
      );
      return yield* until(
        "the sign-in's own wide event",
        Effect.sync(() =>
          h.events.map((e) => JSON.stringify(e)).find((e) => e.includes(own))
        ),
        (event) => event !== undefined
      );
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  const event = result.success ?? "";
  assert.match(event, /"saved":\{"state":"connected"/u);
  assert.match(event, /"account":"personal"/u);
  assert.deepEqual(dropped, []);
});
