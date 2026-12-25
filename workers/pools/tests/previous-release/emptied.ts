// What a sign-out leaves in the vault. A release that does not know the empty record would call
// the slot broken, or let its old credential back in.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";

import { Effect } from "effect";

import type { Release } from "./release.ts";
import { secrets, vaultBackend } from "./vault.ts";

const account = "one";
const sealed = randomBytes(48).toString("base64url");

const signOut = async (release: Release, held: string) => {
  const written: string[] = [];
  let pending: boolean | "unknown" | undefined;
  const outcome = await Effect.runPromise(
    release.vaultDisconnect
      .disconnectAccount(
        {
          consumer: "pools",
          expectedBackend: vaultBackend,
          accounts: [account],
          stopping: () => false,
          snapshot: () => () => {
            /* No live answer to cut. */
          },
          cancel: () => {
            /* No sign-in to cancel. */
          },
          peer: {
            supportsDisconnect: async () => await Promise.resolve(true),
            signInPending: async () => await Promise.resolve(false),
            forget: async () => await Promise.resolve(true),
          },
          disconnect: (work) =>
            Effect.gen(function* clearSlot() {
              pending = yield* work.pending;
              yield* work.clear;
              return "disconnected" as const;
            }),
          replace: (_account, _expected, value) =>
            Effect.sync(() => {
              written.push(value);
              return "applied";
            }),
        },
        account,
        "administrator",
        () => Effect.void
      )
      .pipe(Effect.provide(secrets(release, held)))
  );
  assert.equal(outcome, "disconnected");
  const [record] = written;
  assert.ok(record !== undefined && written.length === 1);
  return { record, pending };
};

export const emptiedAcross = async (writes: Release, reads: Release) => {
  const { record, pending } = await signOut(writes, sealed);
  assert.equal(pending, true);
  // The other release sees a slot that is signed out already, and may clear it again.
  const again = await signOut(reads, record);
  assert.equal(again.pending, false);
};
