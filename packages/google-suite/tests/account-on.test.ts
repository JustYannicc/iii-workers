// accountOn on a service's own lookup: which account a call acts as at a second Google service.
import assert from "node:assert/strict";

import { SignInRequired } from "connect/contracts";
import type { ServiceCall } from "connect/service";
import { Effect } from "effect";
import { test } from "vitest";

import { accountOn } from "../src/index.ts";

const READ = "/v1/documents/none";
const OFF = new SignInRequired({
  account: "work",
  reason: "Google Docs is not turned on for this account yet.",
  service: "google",
  sign_in_url:
    "https://engine.example.com/connect/start?service=google-docs&account=work",
});

/** A service whose accounts have `services` on, as connect answers a lookup and a request. */
const docs = (services: readonly string[]) => {
  const sent: ServiceCall[] = [];
  return {
    find: (account = "personal") => Effect.succeed({ account, services }),
    send: (request: ServiceCall) => {
      sent.push(request);
      return Effect.fail(OFF);
    },
    sent,
    service: { id: "google-docs" },
  };
};

test("the account given is used, and the service's default when none is", async () => {
  const on = docs(["google-docs"]);
  assert.equal(await Effect.runPromise(accountOn(on, "work", READ)), "work");
  assert.equal(
    await Effect.runPromise(accountOn(on, undefined, READ)),
    "personal"
  );
  assert.deepEqual(on.sent, []);
});

test("without the service on, connect's own failure says how to turn it on", async () => {
  const off = docs(["google-drive"]);
  const refused = await Effect.runPromise(
    Effect.flip(accountOn(off, "work", READ))
  );
  assert.equal(refused, OFF);
  assert.deepEqual(off.sent, [{ account: "work", method: "GET", path: READ }]);
});
