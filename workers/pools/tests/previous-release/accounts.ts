// Whether an account serves is decided by stored state: the credential journal, a grant's
// attempt, the route state. A release that reads it and decides otherwise is worse than one that
// refuses to start, since it would serve a signed-out account again and nothing would fail.
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";

import { Clock, Effect } from "effect";
import type { SqlClient } from "effect/sql";

import { checkForRestore, installed, takeOver } from "./pool.ts";
import type { Release } from "./release.ts";
import { ask, metered, openWriter, provider, serving } from "./writer.ts";
import type { Writer } from "./writer.ts";

const applied = Effect.succeed("applied" as const);
// Each account is brought into the state its name says.
const accounts = [
  "free",
  "renewing",
  "cut-off",
  "lost-reply",
  "signed-out",
  "signing-out",
  "still-signing-out",
  "unconfirmed",
  "granting",
  "limited",
  "switched-off",
];
const minute = 60_000;

const digest = "b".repeat(64);
const claim = ({ journal }: Writer, account: string) =>
  journal.perform(account, "refresh", applied, { step: "claim", digest });
const renew = (writer: Writer, account: string) =>
  claim(writer, account).pipe(
    Effect.andThen(
      writer.journal.perform(account, "refresh", applied, {
        step: "commit",
        digest,
      })
    )
  );

// The vault took the new credential and its answer was lost. The next writer finds the very
// record the journal names there, and the account serves again.
const renewed = randomBytes(48).toString("base64url");
const loseReply = (writer: Writer, account: string) =>
  claim(writer, account).pipe(
    Effect.andThen(
      Effect.flip(
        writer.journal.perform(account, "refresh", Effect.fail("lost"), {
          step: "commit",
          digest,
          fingerprint: writer.commits.prepare(account, renewed),
        })
      )
    )
  );

const signOut = (
  writer: Writer,
  account: string,
  clear: Effect.Effect<void, unknown>
) =>
  writer.journal.disconnect({
    account,
    actor: "administrator",
    stopping: () => false,
    pending: Effect.succeed(true),
    cut: () => {
      /* No live answer to cut. */
    },
    forget: Effect.void,
    clear,
    record: () => Effect.void,
  });

// No release redeems a grant yet, so the writer's login may not begin one. An operator's may.
const startGrant = (
  release: Release,
  { drain, token }: Writer,
  account: string
) =>
  Effect.gen(function* redeem() {
    assert.ok(drain);
    const now = yield* Clock.currentTimeMillis;
    const before = {
      remainingGrantCount: 1,
      windows: [{ balance: 0, nextRefillAt: now + 1, windowId: "week" }],
    };
    const { attempt } = yield* release.grantDrain.beginGrantDrain(
      token,
      drain,
      {
        attemptId: randomUUID(),
        createdAt: now,
        accountId: account,
        grantId: "grant",
        provider,
        before,
        expected: { ...before, remainingGrantCount: 0 },
        audit: {
          decisionId: randomUUID(),
          recordedAt: now,
          decision: "redeem",
          reason: "worthwhile",
          accountId: account,
          grantId: "grant",
          provider,
          redeemAt: now,
          blockedDemandBefore: 1,
          blockedDemandAfter: 0,
          expectedBlockedEvents: 1,
        },
      }
    );
    yield* release.grantDrain.stepGrantDrain(token, drain, attempt, now);
    yield* release.grantMoves.startGrantAttempt(token, attempt, now);
  });

// Every way the writer takes an account out, or leaves one in, by its own code.
const arrange = (writer: Writer) =>
  Effect.gen(function* bringAbout() {
    const { journal, routing } = writer;
    yield* journal.perform("free", "account.enroll", applied);
    yield* renew(writer, "renewing");
    // Its new credential was asked for and never came back.
    yield* claim(writer, "cut-off");
    yield* loseReply(writer, "lost-reply");
    yield* journal.perform("signed-out", "account.sign_in", applied);
    assert.equal(
      yield* signOut(writer, "signed-out", Effect.void),
      "disconnected"
    );
    for (const account of ["signing-out", "still-signing-out"]) {
      assert.equal(
        yield* signOut(writer, account, Effect.fail("store")),
        "disconnecting"
      );
    }
    yield* Effect.flip(
      journal.perform("unconfirmed", "account.sign_in", Effect.fail("lost"))
    );
    const now = yield* Clock.currentTimeMillis;
    const ticket = yield* routing.admit(ask(now, "limited"), () => Effect.void);
    yield* routing.finish(ticket, {
      kind: "rejected",
      retryAfterSeconds: 7200,
    });
    const { revision } = yield* routing.catalog(ask(now, "free").principal);
    yield* routing.setEnabled(ask(now, "free").verify, {
      provider,
      model: "switched-off",
      enabled: false,
      revision,
    });
    // A request under way when this writer stops.
    yield* routing.admit(ask(now, "free"), () => Effect.void);
  });

// A paid key may spend 100. The writer keeps the bill; the provider's answer never shows it.
const spend = (writer: Writer, micros: number) =>
  Effect.gen(function* askForMoney() {
    const now = yield* Clock.currentTimeMillis;
    const cost = { requests: 1, tokens: 5, micros };
    const ticket = yield* writer.routing.admit(
      {
        ...ask(now, metered.account),
        provider: metered.provider,
        metered: true,
        estimate: cost,
      },
      () => Effect.void
    );
    yield* writer.routing.finish(ticket, { kind: "completed", actual: cost });
  });
const refusal = <A, E extends { readonly _tag: string }, R>(
  effect: Effect.Effect<A, E, R>
) => Effect.flip(effect).pipe(Effect.map(({ _tag }) => _tag));

/** `writes` leaves the accounts in every state, `reads` takes the pool over, `writes` again. */
export const accountsAcross = async (writes: Release, reads: Release) => {
  const db = await installed();
  const generation = async (
    release: Release,
    use: (writer: Writer) => Effect.Effect<void, unknown, SqlClient.SqlClient>,
    granted?: string
  ) => {
    await takeOver(db, release);
    db.at(db.now() + minute);
    const writer = await db.as(
      "pool_writer",
      openWriter(release, [...accounts, metered.account], {
        record: renewed,
      }).pipe(Effect.tap(use))
    );
    if (granted !== undefined) {
      await db.as("postgres", startGrant(release, writer, granted));
    }
    await db.as("pool_writer", writer.close);
  };
  await generation(writes, (writer) =>
    Effect.gen(function* fresh() {
      assert.deepEqual(yield* serving(writer, accounts), accounts);
    })
  );
  const left = ["free", "renewing"];
  const recovered = [...left, "lost-reply"];
  await generation(
    writes,
    (writer) =>
      Effect.gen(function* change() {
        yield* arrange(writer);
        yield* spend(writer, 60);
        assert.deepEqual(yield* serving(writer, accounts), [
          ...left,
          "granting",
        ]);
      }),
    "granting"
  );
  await generation(reads, (writer) =>
    Effect.gen(function* goOn() {
      const { journal } = writer;
      assert.deepEqual(yield* serving(writer, accounts), recovered);
      assert.equal(yield* journal.available("signed-out"), "disconnected");
      for (const account of ["signing-out", "unconfirmed", "cut-off"]) {
        assert.equal(
          yield* refusal(journal.available(account)),
          "AccountBlocked"
        );
      }
      // Nobody signs in to an account that is still being signed out, or without the empty
      // record of one that was.
      for (const account of ["signing-out", "signed-out"]) {
        assert.equal(
          yield* refusal(journal.perform(account, "account.sign_in", applied)),
          "AccountBlocked"
        );
      }
      // 60 of 100 are spent.
      assert.equal(yield* refusal(spend(writer, 50)), "RoutingError");
      yield* spend(writer, 30);
      // Renewals go on, and a sign-out cut short can be finished.
      yield* renew(writer, "free");
      yield* renew(writer, "renewing");
      assert.equal(
        yield* signOut(writer, "signing-out", Effect.void),
        "disconnected"
      );
      // An administrator can still settle what nobody can vouch for.
      assert.equal(
        yield* signOut(writer, "unconfirmed", Effect.void),
        "disconnected"
      );
      assert.deepEqual(yield* serving(writer, accounts), recovered);
    })
  );
  await generation(writes, (writer) =>
    Effect.gen(function* takeBack() {
      const { journal } = writer;
      assert.deepEqual(yield* serving(writer, accounts), recovered);
      assert.equal(yield* journal.available("signing-out"), "disconnected");
      assert.equal(yield* refusal(spend(writer, 20)), "RoutingError");
      yield* spend(writer, 10);
      // The sign-out this release began is still its own to finish.
      assert.equal(
        yield* signOut(writer, "still-signing-out", Effect.void),
        "disconnected"
      );
      // Signing in again replaces the empty record a sign-out leaves.
      yield* journal.perform(
        "signed-out",
        "account.sign_in",
        applied,
        undefined,
        undefined,
        true
      );
      assert.deepEqual(yield* serving(writer, accounts), [
        ...recovered,
        "signed-out",
      ]);
    })
  );
  await takeOver(db, reads);
  await checkForRestore(db, reads);
};
