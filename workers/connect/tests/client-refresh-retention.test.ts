import assert from "node:assert/strict";

import { Effect, Exit, Option } from "effect";
import { onTestFinished, test } from "vitest";

import { services, signsInAt } from "../src/accounts.ts";
import type { OAuthService } from "../src/contracts.ts";
import { decodeGrant } from "../src/grant.ts";
import { addClientLive, setClientLive } from "../src/oauth-client-functions.ts";
import { operatorClients } from "../src/oauth-clients.ts";
import { SignIns } from "../src/sign-in.ts";
import { tokenName } from "../src/token-store.ts";
import { makeWorld, open } from "./harness.ts";
import { startProvider } from "./provider.ts";

const provider = await startProvider();
const { issuer } = provider.service.auth;
const original: OAuthService = {
  ...provider.service,
  auth: {
    ...provider.service.auth,
    client: { type: "operator" },
    rotating_refresh_tokens: false,
  },
};

const moved: OAuthService = {
  ...original,
  auth: {
    ...original.auth,
    authorization_endpoint: `${issuer}/authorize`,
    token_endpoint: `${issuer.replace("127.0.0.1", "localhost")}/token`,
  },
};

test.each([
  "unchanged",
  "legacy",
  "legacy without address",
  "legacy moved",
  "new address",
  "new ref",
  "different stored address",
  "superseded grant",
])(
  "a repeated client ID and a consent response without a refresh token (%s)",
  async (change) => {
    const world = makeWorld();
    const { run, close } = open(world);
    onTestFinished(close);
    onTestFinished(() => {
      provider.omitRefreshOnConsent = false;
    });
    const legacy = change.startsWith("legacy");
    const addressChanged =
      change === "new address" || change === "legacy moved";
    const input = { service: original.id, client_id: "shared" };
    const hasRefresh = () => {
      const stored = world.secrets.get(tokenName(original.id, "main"));
      assert.ok(stored !== undefined);
      const grant = decodeGrant(stored);
      assert.ok(Option.isSome(grant));
      return grant.value.refresh_token !== undefined;
    };
    const exit = await run(
      Effect.gen(function* reconnect() {
        yield* services.set(original.id, original);
        if (legacy) {
          yield* operatorClients.set(original.id, {
            client_id: input.client_id,
            signs_in_at: issuer,
          });
        }
        const first = yield* setClientLive.handler(input);
        const signIns = yield* SignIns;
        const begin = yield* signIns.begin(original, "main");
        yield* signIns.finish(provider.consent(begin));
        assert.equal(hasRefresh(), true);
        if (change === "legacy") {
          world.changeAccount(
            original.id,
            "main",
            ({ client_ref: _ref, ...record }) => record
          );
        }
        if (change === "legacy without address" || change === "legacy moved") {
          world.changeAccount(
            original.id,
            "main",
            ({ client_ref: _ref, signed_in_at: _at, ...record }) => record
          );
        }
        if (change === "new ref") {
          // The original app record was lost. A fresh app has the same provider ID.
          world.lose("connect.oauth-clients");
        }
        if (change === "different stored address") {
          world.changeAccount(original.id, "main", (record) => ({
            ...record,
            signed_in_at: "https://previous.example.com",
          }));
        }
        if (change === "superseded grant") {
          world.changeAccount(original.id, "main", (record) => ({
            ...record,
            grant_generation: "other",
          }));
        }
        const current = addressChanged ? moved : original;
        yield* services.set(current.id, current);
        const next = yield* setClientLive.handler(input);
        assert.equal(
          first.client_ref === next.client_ref,
          !addressChanged && change !== "new ref"
        );
        provider.omitRefreshOnConsent = true;
        const url = yield* signIns.begin(
          current,
          "main",
          [],
          undefined,
          true,
          true,
          undefined,
          change === "new ref" ? next.client_ref : undefined
        );
        const { record } = yield* signIns.finish(provider.consent(url));
        assert.equal(record.client_ref, next.client_ref);
        return hasRefresh();
      })
    );
    assert.ok(Exit.isSuccess(exit), String(exit));
    assert.equal(exit.value, change === "unchanged" || change === "legacy");
  }
);

test.each(["first use before upgrade", "first use", "set", "migrate"])(
  "an address learned on %s cannot establish where an older grant came from",
  async (mode) => {
    const world = makeWorld();
    const { run, close } = open(world);
    onTestFinished(close);
    onTestFinished(() => {
      provider.omitRefreshOnConsent = false;
    });
    const exit = await run(
      Effect.gen(function* unknownAddress() {
        const { id } = original;
        const app = { client_id: "shared" };
        yield* services.set(id, original);
        yield* operatorClients.set(id, { ...app, signs_in_at: issuer });
        const signIns = yield* SignIns;
        const begin = yield* signIns.begin(original, "main");
        yield* signIns.finish(provider.consent(begin));
        world.changeAccount(
          id,
          "main",
          ({ client_ref: _ref, signed_in_at: _at, ...record }) => record
        );
        // Older versions saved the app's address on first use, even without a callback.
        yield* operatorClients.set(
          id,
          mode === "first use before upgrade"
            ? { ...app, signs_in_at: signsInAt(moved.auth) }
            : app
        );
        yield* services.set(id, moved);
        if (mode === "set") {
          yield* setClientLive.handler({ ...app, service: id });
        }
        if (mode === "migrate") {
          yield* addClientLive.handler({
            suite: id,
            client_id: "another",
            name: "Other",
          });
        }
        // Even an earlier abandoned attempt can leave a newly learned address on the app.
        yield* signIns.begin(moved, "main");
        provider.omitRefreshOnConsent = true;
        const url = yield* signIns.begin(moved, "main");
        yield* signIns.finish(provider.consent(url));
        const stored = world.secrets.get(tokenName(id, "main"));
        assert.ok(stored !== undefined);
        const grant = decodeGrant(stored);
        assert.ok(Option.isSome(grant));
        return grant.value.refresh_token !== undefined;
      })
    );
    assert.ok(Exit.isSuccess(exit), String(exit));
    assert.equal(exit.value, false);
  }
);
