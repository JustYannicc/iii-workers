// The accounts a worker follows by itself: those connected with its service on, found in the suite
// they belong to; none, without failing, when connect does not answer.
import assert from "node:assert/strict";

import { Effect, Layer } from "effect";
import { implement, serve, testLayer } from "iii-effect";
import { test } from "vitest";

import { listAccounts } from "../src/contracts.ts";
import type { Account } from "../src/contracts.ts";
import { defineService, suites } from "../src/kit.ts";

const mail = defineService(
  suites.google({
    base_url: "https://gmail.googleapis.com",
    id: "gmail",
    name: "Gmail",
    scopes: [],
  })
);

const account = (
  name: string,
  services: readonly string[],
  status: Account["status"]
): Account => ({
  account: name,
  connected_at: "2026-12-01T00:00:00.000Z",
  default: name === "personal",
  identity: { id: name, name },
  labels: [],
  scopes: [],
  service: "google",
  services,
  sign_in_url: "https://engine.example.com/connect/start",
  status,
});

test("the connected accounts with the service on, asked for by the suite", async () => {
  const asked: (string | undefined)[] = [];
  const connect = serve(
    implement(listAccounts, ({ service }) =>
      Effect.sync(() => {
        asked.push(service);
        return {
          accounts: [
            account("personal", ["gmail", "google-drive"], "connected"),
            account("files", ["google-drive"], "connected"),
            account("old", ["gmail"], "needs_sign_in"),
          ],
        };
      })
    )
  );
  const names = await Effect.runPromise(
    mail.connected.pipe(
      Effect.provide(connect.pipe(Layer.provideMerge(testLayer())))
    )
  );
  assert.deepEqual(names, ["personal"]);
  assert.deepEqual(asked, ["google"]);
});

test("a connect that does not answer means no accounts for now, not a failure", async () => {
  const names = await Effect.runPromise(
    mail.connected.pipe(Effect.provide(testLayer()))
  );
  assert.deepEqual(names, []);
});
