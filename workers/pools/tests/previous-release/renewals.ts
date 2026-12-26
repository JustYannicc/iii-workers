// A renewal takes two writes, and a writer can stop at any point between them. What it leaves in
// the journal and in the vault decides whether the next one serves the account. Written here
// through the vault's own socket, as the proxy does, and not into the journal as `accounts.ts`.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";

import { Effect, Fiber, Redacted } from "effect";
import type { Scope } from "effect";
import type { SqlClient } from "effect/sql";

import { configFor, post } from "../../../gateway/tests/team-vault-fixture.ts";
import { file } from "./database.ts";
import type { Database } from "./database.ts";
import { checkForRestore, installed, takeOver } from "./pool.ts";
import { current } from "./release.ts";
import type { Release } from "./release.ts";
import { secretStore, vaultBackend } from "./vault.ts";
import { openWriter, serving } from "./writer.ts";

// `post` asks for the first one. The other shows that a held account costs only itself.
const account = "one";
const accounts = [account, "two"];
const minute = 60_000;
const sealed = () => randomBytes(48).toString("base64url");

/** Lets time pass in steps until it is so. */
const pass = (
  db: Database,
  done: () => boolean,
  { most, step }: { readonly most: number; readonly step: number },
  otherwise = "it never came"
) =>
  Effect.gen(function* stepOn() {
    const end = db.now() + most;
    while (!done()) {
      assert.ok(db.now() < end, otherwise);
      yield* db.pass(db.now() + step);
      yield* Effect.yieldNow;
    }
  });

let sockets = 0;
const openVault = (db: Database, release: Release, record: string) =>
  Effect.gen(function* serve() {
    const writer = yield* openWriter(release, accounts, { record });
    const store = secretStore(record);
    sockets += 1;
    const config = {
      ...configFor(file("")),
      vaultSocket: file(`vault-${sockets}`),
    };
    const vault = yield* release.vault
      .serveVault({
        consumer: "pools",
        accounts,
        serviceAccounts: [],
        inactiveAccounts: [],
        expectedBackend: vaultBackend,
        ttlMs: config.ttlMs,
        key: Redacted.value(config.credentials),
        socket: config.vaultSocket,
        audit: writer.journal,
        commitProof: writer.commits.prepare,
        check: Effect.void,
        holds: () => Effect.void,
        fresh: () => true,
        stopping: () => false,
        run: (task) => task,
        snapshot: () => () => {
          /* No live answer to cut. */
        },
        readiness: async () => await Promise.resolve(true),
        matchesSlots: async () => await Promise.resolve(true),
      })
      .pipe(Effect.provide(store.layer(release)));
    const claim = Effect.gen(function* claimRecord() {
      const value = sealed();
      const status = yield* post(
        config,
        { expected: store.record(), value },
        "claim"
      );
      assert.equal(status, 200);
      return value;
    });
    /** Sends the second write to a store that takes none, and goes on once it was tried. */
    const turnAway = (trouble: "refuses" | "hangs") =>
      Effect.gen(function* sendInVain() {
        const expected = yield* claim;
        const value = sealed();
        const before = store.writes();
        store.trouble(trouble);
        const commit = yield* Effect.forkScoped(
          post(config, { expected, value }, "commit")
        );
        const over = () => commit.pollUnsafe() !== undefined;
        yield* Effect.yieldNow.pipe(
          Effect.repeat({ while: () => store.writes() === before && !over() })
        );
        assert.ok(store.writes() > before);
        return { value, before, over, answer: Fiber.join(commit) };
      });
    /** The same with a writer that waits for its store, until it was tried so often. */
    const wait = (trouble: "refuses" | "hangs", tries: number) =>
      Effect.gen(function* waitForStore() {
        const { value, before, over, answer } = yield* turnAway(trouble);
        yield* pass(db, () => over() || store.writes() >= before + tries, {
          most: 60 * minute,
          step: minute / 4,
        });
        assert.equal(over(), false);
        const answered = pass(db, over, {
          most: 180 * minute,
          step: 5 * minute,
        }).pipe(Effect.andThen(answer));
        return { value, answered };
      });
    const peer = {
      supportsDisconnect: async () => await Promise.resolve(true),
      signInPending: async () => await Promise.resolve(false),
      forget: async () => await Promise.resolve(true),
    };
    return {
      writer,
      store,
      claim,
      turnAway,
      wait,
      commit: (expected: string, value: string) =>
        post(config, { expected, value }, "commit"),
      read: post(config),
      signIn: Effect.suspend(() =>
        post(config, { expected: store.record(), value: sealed() })
      ),
      signOut: vault.disconnect(
        account,
        "administrator",
        peer,
        () => Effect.void
      ),
    };
  });
type Vault = Effect.Success<ReturnType<typeof openVault>>;
type Use = Effect.Effect<void, unknown, SqlClient.SqlClient | Scope.Scope>;

interface Stop {
  readonly at: string;
  readonly leave: (vault: Vault, db: Database) => Use;
  /** Whether the next writer serves the account, or an administrator signed it out meanwhile. */
  readonly serves: boolean;
  readonly signedOut?: true;
  /** Whether it takes a writer that waits for its store, or one that gives up at once. */
  readonly waits?: boolean;
}
const stops: readonly Stop[] = [
  {
    at: "while the provider is asked",
    serves: false,
    leave: ({ claim }) => Effect.asVoid(claim),
  },
  {
    at: "with the new sign-in stored",
    serves: true,
    leave: ({ claim, commit, store }) =>
      Effect.gen(function* finish() {
        const value = sealed();
        assert.equal(yield* commit(yield* claim, value), 200);
        assert.equal(store.record(), value);
      }),
  },
  {
    at: "with the new sign-in stored and the answer lost",
    serves: true,
    waits: false,
    leave: ({ claim, commit, store }) =>
      Effect.gen(function* loseAnswer() {
        const value = sealed();
        const claimed = yield* claim;
        store.trouble("loses");
        assert.equal(yield* commit(claimed, value), 403);
        assert.equal(store.record(), value);
      }),
  },
  {
    at: "while it still looks for a new sign-in whose answer was lost",
    serves: true,
    waits: true,
    leave: ({ claim, commit, store }) =>
      Effect.gen(function* stopLooking() {
        const value = sealed();
        const claimed = yield* claim;
        store.trouble("loses");
        const answer = yield* Effect.forkScoped(commit(claimed, value));
        yield* Effect.yieldNow.pipe(
          Effect.repeat({ until: () => store.record() === value })
        );
        assert.equal(answer.pollUnsafe(), undefined);
      }),
  },
  {
    at: "as soon as its store refused the new sign-in",
    serves: false,
    waits: false,
    leave: ({ turnAway, store }, db) =>
      Effect.gen(function* giveUpAtOnce() {
        const { over, answer } = yield* turnAway("refuses");
        const claimed = store.record();
        yield* pass(
          db,
          over,
          { most: 60 * minute, step: minute },
          "This release waits for its store too: say so in `waitsForStore`"
        );
        assert.equal(yield* answer, 403);
        assert.equal(store.record(), claimed);
      }),
  },
  {
    at: "while a store at its limit refuses the new sign-in",
    serves: false,
    waits: true,
    leave: ({ wait }) => Effect.asVoid(wait("refuses", 4)),
  },
  {
    at: "while a hanging store has not taken it",
    serves: false,
    waits: true,
    leave: ({ wait }) => Effect.asVoid(wait("hangs", 2)),
  },
  {
    at: "after it gave up waiting",
    serves: false,
    waits: true,
    leave: ({ wait, store }) =>
      Effect.gen(function* giveUp() {
        const { answered } = yield* wait("refuses", 1);
        const before = store.writes();
        assert.equal(yield* answered, 403);
        assert.ok(store.writes() > before + 5);
      }),
  },
  {
    at: "after the store took it in the end",
    serves: true,
    waits: true,
    leave: ({ wait, store }) =>
      Effect.gen(function* outlast() {
        const { value, answered } = yield* wait("refuses", 3);
        store.trouble(undefined);
        assert.equal(yield* answered, 200);
        assert.equal(store.record(), value);
      }),
  },
  {
    at: "after the store took it in the end and the answer was lost",
    serves: true,
    waits: true,
    leave: ({ wait, store }) =>
      Effect.gen(function* outlastWithoutAnswer() {
        const { value, answered } = yield* wait("refuses", 3);
        store.trouble("loses");
        // It finds the write in the store's record.
        assert.equal(yield* answered, 200);
        assert.equal(store.record(), value);
      }),
  },
  {
    // The store holds a good sign-in for an account an administrator has shut.
    at: "with the new sign-in stored under a sign-out nobody has finished",
    serves: false,
    waits: true,
    leave: ({ wait, store, signOut }) =>
      Effect.gen(function* storeUnderSignOut() {
        const { value, answered } = yield* wait("refuses", 1);
        assert.equal(yield* signOut, "disconnecting");
        store.trouble(undefined);
        assert.equal(yield* answered, 403);
        assert.equal(store.record(), value);
      }),
  },
  {
    at: "after a sign-out while it waited",
    serves: false,
    signedOut: true,
    waits: true,
    leave: ({ wait, store, signOut }) =>
      Effect.gen(function* signOutMeanwhile() {
        const { answered } = yield* wait("refuses", 1);
        assert.equal(yield* signOut, "disconnecting");
        store.trouble(undefined);
        assert.equal(yield* answered, 403);
        assert.equal(yield* signOut, "disconnected");
      }),
  },
];

// 8fe0079860 gives up as soon as its store refuses. When the previous release is one that waits,
// this and the stop with `waits: false` go; that stop fails until they do.
const waitsForStore = (release: Release) => release === current;

/** Where a renewal of this release can stop. */
export const stopsOf = (release: Release) =>
  stops.filter(
    ({ waits }) => waits === undefined || waits === waitsForStore(release)
  );

const renew = ({ claim, commit, read }: Vault) =>
  Effect.gen(function* renewAgain() {
    assert.equal(yield* commit(yield* claim, sealed()), 200);
    assert.equal(yield* read, 200);
  });

/** `writes` stops in the middle of a renewal, `reads` takes the pool over, `writes` again. */
export const renewalAcross = async (
  { leave, serves, signedOut }: Stop,
  writes: Release,
  reads: Release
) => {
  const db = await installed();
  let record = sealed();
  const generation = async (release: Release, use: (vault: Vault) => Use) => {
    await takeOver(db, release);
    db.at(db.now() + minute);
    await db.as(
      "pool_writer",
      Effect.gen(function* oneGeneration() {
        const vault = yield* openVault(db, release, record);
        yield* use(vault);
        record = vault.store.record();
        vault.store.end();
        yield* vault.writer.close;
      }).pipe(Effect.scoped)
    );
  };
  await generation(writes, (vault) => leave(vault, db));
  await generation(reads, (vault) =>
    Effect.gen(function* takeOverRenewal() {
      const { writer, signIn, signOut } = vault;
      const left = record;
      assert.deepEqual(
        yield* serving(writer, accounts),
        serves ? accounts : ["two"]
      );
      if (!serves) {
        // Nothing but a sign-out opens it, and then a new sign-in.
        if (signedOut !== true) {
          assert.equal(yield* vault.read, 403);
          assert.equal(yield* signIn, 403);
          assert.equal(vault.store.record(), left);
          assert.equal(yield* signOut, "disconnected");
        }
        assert.equal(yield* signIn, 200);
        assert.deepEqual(yield* serving(writer, accounts), accounts);
      }
      yield* renew(vault);
    })
  );
  await generation(writes, (vault) =>
    Effect.gen(function* takeBack() {
      assert.deepEqual(yield* serving(vault.writer, accounts), accounts);
      yield* renew(vault);
    })
  );
  await takeOver(db, reads);
  await checkForRestore(db, reads);
};
