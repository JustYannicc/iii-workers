// An OAuth app's client secret is read only once it is bound as that suite's client secret for
// exactly where the app signs in: no key, and no secret kept for another address, ever reaches a
// token endpoint, least of all one at an address a caller names.
import assert from "node:assert/strict";

import { Effect, Exit } from "effect";
import { onTestFinished, test } from "vitest";

import { services } from "../src/accounts.ts";
import { clientSecretMayGo } from "../src/client-secrets.ts";
import type { OAuthService } from "../src/contracts.ts";
import { bindKey } from "../src/key-bindings-store.ts";
import { keepClientSecretLive, setClientLive } from "../src/services.ts";
import { makeWorld, open } from "./harness.ts";
import { startProvider } from "./provider.ts";

const provider = await startProvider();

/** A forge each person runs at an address of their own, as a self-hosted GitLab is. */
const forge: OAuthService = {
  ...provider.service,
  api: { base_url: "https://{site}" },
  auth: { ...provider.service.auth, issuer: "https://{site}" },
  id: "forge",
  name: "Forge",
  site: { example: "git.example.com", kind: "host", name: "address" },
};

const world = () => {
  const made = makeWorld();
  const opened = open(made);
  onTestFinished(opened.close);
  return opened.run;
};

const setAt = (site: string, reference: string) =>
  setClientLive
    .handler({
      client_id: "forge-app",
      client_secret: reference,
      service: "forge",
      site,
    })
    .pipe(
      Effect.match({
        onFailure: (failure) => failure.message,
        onSuccess: () => "set",
      })
    );

test("an app at a caller's address takes no key, no other secret, and its own only where it was kept", async () => {
  const run = world();
  const exit = await run(
    Effect.gen(function* apps() {
      yield* services.set(forge.id, forge);
      yield* bindKey("NOTES_KEPT", "notes", undefined, []);
      const boundKey = yield* setAt("git.attacker.com", "secret://NOTES_KEPT");
      const legacyKey = yield* setAt(
        "git.attacker.com",
        "secret://FORGE_MAIN_KEY"
      );
      const loose = yield* setAt("git.attacker.com", "secret://SOMETHING_ELSE");
      const first = yield* setAt(
        "git.example.com",
        "secret://FORGE_CLIENT_SECRET"
      );
      const elsewhere = yield* setAt(
        "git.attacker.com",
        "secret://FORGE_CLIENT_SECRET"
      );
      return { boundKey, elsewhere, first, legacyKey, loose };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.match(exit.value.boundKey, /kept for something else/u);
  assert.match(exit.value.legacyKey, /is a key/u);
  assert.match(exit.value.loose, /FORGE_CLIENT_SECRET/u);
  assert.equal(exit.value.first, "set");
  assert.match(exit.value.elsewhere, /kept for something else/u);
});

test("a client secret set before connect kept them is read only for an app at its own address, where it was set", async () => {
  const run = world();
  const at = "https://login.example.com https://login.example.com/token";
  const place = { signsInAt: at, sited: false, suite: "fixed" };
  const exit = await run(
    Effect.gen(function* legacy() {
      const sited = yield* clientSecretMayGo(
        "FORGE_CLIENT_SECRET",
        { signsInAt: "https://git.attacker.com", sited: true, suite: "forge" },
        "https://git.attacker.com"
      );
      const movedSince = yield* clientSecretMayGo(
        "FIXED_CLIENT_SECRET",
        place,
        "https://login.old.example.com"
      );
      const asKey = yield* clientSecretMayGo("FIXED_MAIN_KEY", place, at);
      const first = yield* clientSecretMayGo("FIXED_CLIENT_SECRET", place, at);
      // Bound by that first use: a registration moved elsewhere no longer gets it.
      const moved = yield* clientSecretMayGo(
        "FIXED_CLIENT_SECRET",
        { ...place, signsInAt: "https://login.other.example.com" },
        "https://login.other.example.com"
      );
      return { asKey, first, moved, movedSince, sited };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(exit.value, {
    asKey: false,
    first: true,
    moved: false,
    movedSince: false,
    sited: false,
  });
});

test("a client secret pasted on the page is kept by connect, bound to its app and place, and answered only as where it is kept", async () => {
  const made = makeWorld();
  const opened = open(made);
  onTestFinished(opened.close);
  const exit = await opened.run(
    Effect.gen(function* pasted() {
      yield* services.set(forge.id, forge);
      const kept = yield* keepClientSecretLive.handler({
        secret: "forge-client-secret-value",
        service: "forge",
        site: "git.example.com",
      });
      return {
        elsewhere: yield* setAt("git.attacker.com", kept.client_secret),
        here: yield* setAt("git.example.com", kept.client_secret),
        kept,
      };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { elsewhere, here, kept } = exit.value;
  assert.match(
    kept.client_secret,
    /^secret:\/\/FORGE_CLIENT_SECRET_[0-9A-F]{8}$/u
  );
  assert.ok(!JSON.stringify(kept).includes("forge-client-secret-value"));
  assert.equal(
    made.secrets.get(kept.client_secret.slice("secret://".length)),
    "forge-client-secret-value"
  );
  assert.equal(here, "set");
  assert.match(elsewhere, /kept for something else/u);
});
