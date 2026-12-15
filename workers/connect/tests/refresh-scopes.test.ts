// A renewal keeps only the scopes a sign-in asks for, as the sign-in itself does: a refresh answer
// that says more was granted is not kept, and not written to the store when the refresh token
// rotates.
import assert from "node:assert/strict";

import { Effect, Exit, Option } from "effect";
import { test } from "vitest";

import { findAccount, services } from "../src/accounts.ts";
import { sendAs } from "../src/api.ts";
import { decodeGrant } from "../src/grant.ts";
import { tokenName } from "../src/token-store.ts";
import { connect, makeWorld, open } from "./harness.ts";
import { startProvider } from "./provider.ts";

const provider = await startProvider();

test("a renewal that says more was granted keeps only the scopes asked for, rotated or not", async () => {
  const world = makeWorld();
  const { close, run } = open(world);
  provider.rotates = true;
  const exit = await run(
    Effect.gen(function* renewWider() {
      yield* connect(provider, "main");
      yield* services.set("tasks", provider.service);
      const signedIn = world.secrets.get(tokenName("tasks", "main"));
      // From now on every token answer says a scope nobody asked for was granted too.
      provider.grantExtra = ["admin:everything"];
      provider.expireAccessToken();
      const record = yield* findAccount("tasks", undefined);
      yield* sendAs(provider.service, record, {
        method: "GET",
        path: "/api/me",
      });
      return {
        signedIn,
        renewed: world.secrets.get(tokenName("tasks", "main")),
      };
    })
  );
  provider.grantExtra = [];
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { renewed, signedIn } = exit.value;
  assert.ok(
    renewed !== undefined && renewed !== signedIn,
    "the rotated grant was written"
  );
  const grant = decodeGrant(renewed);
  assert.ok(Option.isSome(grant));
  // What was asked and granted stays; what nobody asked for is not kept.
  assert.deepEqual(grant.value.scopes?.toSorted(), ["read", "write"]);
  assert.equal(renewed.includes("admin:everything"), false);
});
