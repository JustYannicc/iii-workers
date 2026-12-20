import { listAccounts } from "connect/contracts";
import type { Account } from "connect/contracts";
// What the tests share: made-up accounts as connect lists them, and the worker's functions served
// beside a stand-in for connect::accounts::list.
import { Effect, Layer } from "effect";
import { implement, serve } from "iii-effect";

import { served } from "../src/served.ts";

export const account = (name: string, services: string[]): Account => ({
  account: name,
  connected_at: "2026-12-01T00:00:00.000Z",
  default: name === "personal",
  identity: { id: name, name: `${name}@example.com` },
  labels: [],
  scopes: [],
  service: "google",
  services,
  sign_in_url: `https://engine.example.com/connect/start?service=google-contacts&account=${name}`,
  status: "connected",
});

/** Every function with a fresh warm-up memory, and connect's account list as connect answers it. */
export const functions = (accounts: Account[] = []) =>
  Layer.mergeAll(
    served,
    serve(
      implement(listAccounts, (given) =>
        Effect.succeed({
          accounts: accounts.filter(
            (each) =>
              given.service === undefined || each.service === given.service
          ),
        })
      )
    )
  );
