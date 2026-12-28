// A fixed-name copy follows its suite's default account whatever happens meanwhile: a check or a
// switch overtaken at any step, a renewal, a store that fails once, a declaration that moves the
// copy and back, a default nobody stored. What the list calls Active is always the credential the
// copy holds.
import assert from "node:assert/strict";

import { Deferred, Effect, Exit, Fiber, Redacted } from "effect";
import { onTestFinished, test } from "vitest";

import { findAccount, updateAccount } from "../src/accounts.ts";
import type { Service } from "../src/contracts.ts";
import { Credentials } from "../src/credentials.ts";
import { syncDeclared } from "../src/declared-copies.ts";
import { copies, grantOf } from "../src/declared-copy-records.ts";
import { takeOverDeliveries } from "../src/declared-deliveries.ts";
import type { Declarations } from "../src/declared-entries.ts";
import { keptElsewhereFor } from "../src/declared-gate.ts";
import { registerDeclared, replaceConsentLive } from "../src/declared.ts";
import {
  listAccountsLive,
  removeAccountLive,
  renameAccountLive,
  setDefaultAccountLive,
} from "../src/functions.ts";
import { bindKey } from "../src/key-bindings-store.ts";
import { destinationsOf } from "../src/key-bindings.ts";
import { linkKeyLive, linkNewKeyLive } from "../src/keys.ts";
import { listServicesLive } from "../src/services.ts";
import { keyName } from "../src/token-store.ts";
import {
  accessOf,
  allow,
  answer,
  ask,
  FIXED,
  readOf,
  reviewFixture,
  rowOf,
  tailnetAddress,
  under,
  world,
} from "./declared-review-world.ts";
import { makeWorld, open } from "./harness.ts";
import { startProvider } from "./provider.ts";
import { renamedBefore } from "./renamed-before.ts";

const provider = await startProvider();
const { onAllow, operatorApp, signInOnPage, slack } = reviewFixture(provider);
const ADDRESS = tailnetAddress("connect", "example");
type World = ReturnType<typeof makeWorld>;

const keptAs = (secret: string, readers: readonly string[] = ["slack"]) => ({
  description: slack,
  owner: "slack",
  store_as: { readers, secret },
});
const team = readOf(keptAs(FIXED));
const UNREADABLE: Declarations = { ...readOf(), file: "unreadable" };

const choose = (account: string) =>
  setDefaultAccountLive.handler({ account, service: "slack" });
const remove = (account: string) =>
  removeAccountLive.handler({ account, service: "slack" });
const signIn = (account: string, id = account, service = slack) =>
  Effect.gen(function* signsIn() {
    provider.person = { email: `${id}@example.com`, id };
    yield* signInOnPage(account, service);
  });
const setup = Effect.gen(function* setsUp() {
  yield* operatorApp;
  yield* registerDeclared;
  yield* signIn("work");
  yield* signIn("home");
});
const status = Effect.gen(function* readStatus() {
  const { accounts } = yield* listAccountsLive.handler({});
  const named = (flag: "delivers" | "delivery_pending") =>
    accounts.filter((row) => row[flag] === true).map((row) => row.account);
  return { active: named("delivers"), pending: named("delivery_pending") };
});
/** The service refuses the token it gave last, so connect renews it. */
const renew = (made: World, account: string) =>
  Effect.gen(function* renews() {
    yield* (yield* Credentials).token(
      slack,
      yield* findAccount("slack", account),
      Redacted.make(accessOf(made, account) ?? "")
    );
  });
/** The store takes the next value under `name`, and does not say what it holds until told to. */
const unreadAfterWrite = (made: World, name: string) => {
  made.afterWrite = (written) => {
    if (written === name) {
      made.refuseReads.add(name);
    }
  };
};
const readsAgain = (made: World, name: string) => {
  made.afterWrite = undefined;
  made.refuseReads.delete(name);
};
const passes = async <A, E>(exit: Promise<Exit.Exit<A, E>>) => {
  const result = await exit;
  assert.ok(Exit.isSuccess(result), String(result));
  return result.value;
};

/** How long a change may take to finish in memory before it is taken to wait for the other. */
const TURNS = 400;

/**
 * Runs `older`, held at its `at`th state call, while `newer` runs, then lets it finish: whether it
 * got that far. A `newer` that has to wait for `older` finishes after it.
 */
const overtakenWorld = () => {
  const held = {
    at: 0,
    calls: 0,
    reached: Effect.runSync(Deferred.make<true>()),
    resume: Effect.runSync(Deferred.make<true>()),
  };
  const made = makeWorld(
    { allow_logins: ["op@example.com"], public_address: ADDRESS },
    (_call, proceed) => {
      if (held.at === 0) {
        return proceed;
      }
      held.calls += 1;
      if (held.calls !== held.at) {
        return proceed;
      }
      held.at = 0;
      const { reached, resume } = held;
      return Deferred.succeed(reached, true).pipe(
        Effect.andThen(Deferred.await(resume)),
        Effect.andThen(proceed)
      );
    }
  );
  const { close, run } = open(made);
  onTestFinished(close);
  const overtake = <A, E, R, B, F, S>(
    at: number,
    older: Effect.Effect<A, E, R>,
    newer: Effect.Effect<B, F, S>
  ) =>
    Effect.gen(function* overtakes() {
      held.at = at;
      held.calls = 0;
      held.reached = yield* Deferred.make<true>();
      held.resume = yield* Deferred.make<true>();
      const first = yield* Effect.forkChild(older);
      const reached = yield* Effect.raceFirst(
        Deferred.await(held.reached),
        Fiber.await(first).pipe(Effect.as(false))
      );
      held.at = 0;
      if (reached) {
        const second = yield* Effect.forkChild(newer);
        for (
          let turn = 0;
          turn < TURNS && second.pollUnsafe() === undefined;
          turn += 1
        ) {
          yield* Effect.yieldNow;
        }
        yield* Deferred.succeed(held.resume, true);
        yield* Fiber.join(second);
      }
      yield* Fiber.join(first);
      return reached;
    });
  return { made, overtake, run };
};

test("a check overtaken by a newer choice at any step leaves the newer one in place", async () => {
  const { made, overtake, run } = overtakenWorld();
  const steps = await passes(
    run(
      Effect.gen(function* everyStep() {
        yield* setup;
        let at = 1;
        for (;;) {
          yield* choose("work");
          yield* renew(made, "work");
          const reached = yield* overtake(at, syncDeclared(), choose("home"));
          if (!reached) {
            return at;
          }
          assert.equal(
            made.secrets.get(FIXED),
            accessOf(made, "home"),
            `${at}`
          );
          assert.deepEqual(
            yield* status,
            { active: ["home"], pending: [] },
            `${at}`
          );
          at += 1;
        }
      }).pipe(under(team))
    )
  );
  assert.ok(steps > 10, `${steps} steps`);
});

test("a check overtaken by a renewal at any step never leaves an older token called Active", async () => {
  const { made, overtake, run } = overtakenWorld();
  const steps = await passes(
    run(
      Effect.gen(function* everyStep() {
        yield* setup;
        let at = 1;
        for (;;) {
          yield* renew(made, "work");
          const reached = yield* overtake(
            at,
            syncDeclared(),
            renew(made, "work")
          );
          if (!reached) {
            return at;
          }
          const { active } = yield* status;
          assert.ok(
            active.length === 0 ||
              made.secrets.get(FIXED) === accessOf(made, "work"),
            `${at}`
          );
          yield* syncDeclared();
          assert.deepEqual(yield* status, { active: ["work"], pending: [] });
          assert.equal(made.secrets.get(FIXED), accessOf(made, "work"));
          at += 1;
        }
      }).pipe(under(team))
    )
  );
  assert.ok(steps > 10, `${steps} steps`);
});

test("a check overtaken by a switch away and back never restores what the person has to allow again", async () => {
  const { made, overtake, run } = overtakenWorld();
  const steps = await passes(
    run(
      Effect.gen(function* everyStep() {
        yield* setup;
        let at = 1;
        for (;;) {
          assert.equal((yield* allow("work")).status_code, 200);
          assert.equal(made.secrets.get(FIXED), accessOf(made, "work"));
          yield* renew(made, "work");
          const reached = yield* overtake(
            at,
            syncDeclared(),
            choose("home").pipe(Effect.andThen(choose("work")))
          );
          if (!reached) {
            return at;
          }
          assert.equal(made.secrets.has(FIXED), false, `${at}`);
          at += 1;
        }
      }).pipe(under(readOf(onAllow(FIXED))))
    )
  );
  assert.ok(steps > 10, `${steps} steps`);
});

test("a check overtaken by a switch the person allows at any step leaves the allowed copy in place", async () => {
  const { made, overtake, run } = overtakenWorld();
  const steps = await passes(
    run(
      Effect.gen(function* everyStep() {
        yield* setup;
        let at = 1;
        for (;;) {
          yield* choose("work");
          assert.equal((yield* allow("work")).status_code, 200);
          const reached = yield* overtake(
            at,
            syncDeclared(),
            choose("home").pipe(Effect.andThen(allow("home")))
          );
          if (!reached) {
            return at;
          }
          assert.equal(
            made.secrets.get(FIXED),
            accessOf(made, "home"),
            `${at}`
          );
          at += 1;
        }
      }).pipe(under(readOf(onAllow(FIXED))))
    )
  );
  assert.ok(steps > 10, `${steps} steps`);
});

test("a copy someone else wrote over is not Active", async () => {
  const { made, run } = world();
  await passes(
    run(
      Effect.gen(function* overwritten() {
        yield* setup;
        made.secrets.set(FIXED, "someone-elses");
        assert.deepEqual(yield* status, { active: [], pending: ["work"] });
      }).pipe(under(team))
    )
  );
});

test("a list asked without delivery says nothing of the copies and reads no secret", async () => {
  const { made, run } = world();
  await passes(
    run(
      Effect.gen(function* withoutDelivery() {
        yield* setup;
        yield* syncDeclared();
        const before = made.reads;
        const { accounts } = yield* listAccountsLive.handler({
          delivery: false,
        });
        assert.equal(made.reads, before);
        assert.deepEqual(
          accounts.map((row) => [
            row.account,
            row.delivers,
            row.delivery_pending,
          ]),
          [
            ["home", undefined, undefined],
            ["work", undefined, undefined],
          ]
        );
        const { active, pending } = yield* status;
        assert.deepEqual([...active, ...pending], ["work"]);
        assert.ok(made.reads > before);
      }).pipe(under(team))
    )
  );
});

test("services asked without delivery say whose a copy is and ask the secret store nothing", async () => {
  const { made, run } = world();
  await passes(
    run(
      Effect.gen(function* withoutDelivery() {
        yield* setup;
        yield* syncDeclared();
        const asked = yield* rowOf;
        const before = made.reads;
        assert.ok(before > 0);
        // Whatever the store were asked now would fail, and show on the row.
        made.readsDown = true;
        const row = (yield* listServicesLive.handler({
          delivery: false,
        })).services.find(({ id }) => id === slack.id)?.declared;
        assert.equal(made.reads, before);
        assert.equal(row?.kept_for, "work");
        assert.equal(row.kept_unknown, undefined);
        assert.deepEqual(row, asked);
      }).pipe(under(team))
    )
  );
});

test("a value never read back goes with its entry", async () => {
  const { made, run } = world();
  await passes(
    run(
      Effect.gen(function* entryGone() {
        yield* setup.pipe(under(team));
        unreadAfterWrite(made, FIXED);
        yield* choose("home").pipe(under(team));
        readsAgain(made, FIXED);
        assert.equal(made.secrets.get(FIXED), accessOf(made, "home"));
        yield* syncDeclared().pipe(under(readOf()));
        assert.equal(made.secrets.has(FIXED), false);
      })
    )
  );
});

test("a hand-over onto a copy keeps the value that was never read back", async () => {
  const { made, run } = world();
  await passes(
    run(
      Effect.gen(function* handedOver() {
        yield* setup;
        unreadAfterWrite(made, FIXED);
        yield* choose("home");
        readsAgain(made, FIXED);
        const [before] = yield* copies.list;
        assert.ok(before?.writing !== undefined);
        yield* takeOverDeliveries(
          "slack",
          { readers: ["slack"], secret: FIXED },
          [
            {
              account: "work",
              confirmed_at: before.at,
              bindings: [],
              key: "slack:work",
              secret: FIXED,
              service: "slack",
              suite: "slack",
              worker: "slack",
              written: before.written,
            },
          ]
        );
        const [after] = yield* copies.list;
        assert.deepEqual(after?.writing, before.writing);
      }).pipe(under(team))
    )
  );
});

test("an account that needs its person is neither Active nor called a switch under way", async () => {
  const { run } = world();
  await passes(
    run(
      Effect.gen(function* signedOut() {
        yield* setup;
        assert.deepEqual(yield* status, { active: ["work"], pending: [] });
        yield* updateAccount(
          yield* findAccount("slack", "work"),
          (account) => ({
            ...account,
            status: "needs_sign_in",
          })
        );
        assert.deepEqual(yield* status, { active: [], pending: [] });
      }).pipe(under(team))
    )
  );
});

test("a copy its account may no longer write is not Active, though it holds what connect wrote", async () => {
  const { run } = world();
  await passes(
    run(
      Effect.gen(function* unmarked() {
        yield* setup;
        yield* updateAccount(
          yield* findAccount("slack", "work"),
          ({ begun_on_page: _mark, ...account }) => account
        );
        assert.deepEqual(yield* status, { active: [], pending: ["work"] });
      }).pipe(under(team))
    )
  );
});

test("a token renewed while the copy cannot be read is pending until a check writes it", async () => {
  const { made, run } = world();
  await passes(
    run(
      Effect.gen(function* behind() {
        yield* setup;
        made.refuseReads.add(FIXED);
        yield* renew(made, "work");
        yield* syncDeclared();
        made.refuseReads.delete(FIXED);
        assert.deepEqual(yield* status, { active: [], pending: ["work"] });
        yield* syncDeclared();
        assert.deepEqual(yield* status, { active: ["work"], pending: [] });
        assert.equal(made.secrets.get(FIXED), accessOf(made, "work"));
      }).pipe(under(team))
    )
  );
});

test("a token that is always due for renewal still reaches its copy, and its person's Allow", async () => {
  const { lifetime } = provider;
  onTestFinished(() => {
    provider.lifetime = lifetime;
  });
  // Shorter than connect renews ahead, so every fetch renews it.
  provider.lifetime = 100;
  const plain = world();
  await passes(
    plain.run(
      Effect.gen(function* short() {
        yield* setup;
        assert.equal(
          plain.made.secrets.get(FIXED),
          accessOf(plain.made, "work")
        );
        yield* syncDeclared();
        assert.equal(
          plain.made.secrets.get(FIXED),
          accessOf(plain.made, "work")
        );
        yield* choose("home");
        assert.equal(
          plain.made.secrets.get(FIXED),
          accessOf(plain.made, "home")
        );
      }).pipe(under(team))
    )
  );
  const reviewed = world();
  await passes(
    reviewed.run(
      Effect.gen(function* allowed() {
        yield* setup;
        assert.equal((yield* allow("work")).status_code, 200);
        yield* syncDeclared();
        assert.equal(
          reviewed.made.secrets.get(FIXED),
          accessOf(reviewed.made, "work")
        );
      }).pipe(under(readOf(onAllow(FIXED))))
    )
  );
});

test("a suite left without a stored default keeps the account its copy is for", async () => {
  const { made, run } = world();
  await passes(
    run(
      Effect.gen(function* keepsHolder() {
        yield* setup;
        yield* choose("home");
        const held = made.secrets.get(FIXED);
        // As an earlier connect left it: the default removed, and nobody promoted.
        made.lose("connect.defaults");
        yield* syncDeclared();
        assert.equal(made.secrets.get(FIXED), held);
        assert.deepEqual(yield* status, { active: ["home"], pending: [] });
      }).pipe(under(team))
    )
  );
});

test("a copy moved to another name and back before its write was read is kept current where it is", async () => {
  const { made, run } = world();
  const other = "SLACK_OTHER_COPY";
  await passes(
    run(
      Effect.gen(function* thereAndBack() {
        yield* setup.pipe(under(team));
        unreadAfterWrite(made, other);
        yield* registerDeclared.pipe(under(readOf(keptAs(other))));
        readsAgain(made, other);
        assert.ok(made.secrets.has(FIXED) && made.secrets.has(other));
        yield* renew(made, "work");
        yield* registerDeclared.pipe(under(team));
        assert.equal(made.secrets.get(FIXED), accessOf(made, "work"));
        assert.equal(made.secrets.has(other), false);
        assert.deepEqual(yield* status.pipe(under(team)), {
          active: ["work"],
          pending: [],
        });
      })
    )
  );
});

test("adding an account to a suite with no stored default keeps the copy with the account it had", async () => {
  const { made, run } = world();
  await passes(
    run(
      Effect.gen(function* noDefault() {
        yield* setup.pipe(under(team));
        // While the file does not read, nothing says the suite has a copy, so nobody is promoted.
        yield* remove("work").pipe(under(UNREADABLE));
        yield* signIn("extra").pipe(under(team));
        const { accounts } = yield* listAccountsLive
          .handler({})
          .pipe(under(team));
        assert.equal(
          accounts.find((row) => row.default === true)?.account,
          "home"
        );
        yield* syncDeclared().pipe(under(team));
        assert.deepEqual(yield* status.pipe(under(team)), {
          active: ["home"],
          pending: [],
        });
        assert.equal(made.secrets.get(FIXED), accessOf(made, "home"));
        // Removed the same way with two left: the check takes the oldest.
        yield* signIn("late").pipe(under(team));
        yield* remove("home").pipe(under(UNREADABLE));
        yield* syncDeclared().pipe(under(team));
        assert.deepEqual(yield* status.pipe(under(team)), {
          active: ["extra"],
          pending: [],
        });
      })
    )
  );
});

test("renaming an account keeps the Allow its copy was handed over with", async () => {
  const { made, run } = world();
  await passes(
    run(
      Effect.gen(function* renamed() {
        yield* setup;
        const record = yield* findAccount("slack", "work");
        const [copy] = yield* copies.list;
        assert.ok(copy !== undefined && record.account_id !== undefined);
        yield* copies.set(copy.key, {
          ...copy,
          allowed: {
            account_id: record.account_id,
            grant: grantOf(record),
            reader: "slack",
            secret: FIXED,
          },
        });
        yield* updateAccount(
          record,
          ({ begun_on_page: _mark, ...account }) => account
        );
        unreadAfterWrite(made, FIXED);
        yield* renameAccountLive.handler({
          account: "work",
          service: "slack",
          to: "office",
        });
        readsAgain(made, FIXED);
        yield* syncDeclared();
        yield* renew(made, "work");
        yield* syncDeclared();
        assert.equal(made.secrets.get(FIXED), accessOf(made, "work"));
        assert.deepEqual(yield* status, { active: ["work"], pending: [] });
      }).pipe(under(team))
    )
  );
});

const rename = (account: string, to: string) =>
  renameAccountLive.handler({ account, service: "slack", to });
/** What the person allowed, as its copy keeps it. */
const allowedNow = copies.list.pipe(
  Effect.map((kept) =>
    kept.flatMap(({ account, reviewed }) =>
      reviewed === undefined ? [] : [{ account, id: reviewed.account_id }]
    )
  )
);
const idOf = (account: string) =>
  findAccount("slack", account).pipe(
    Effect.map(({ account_id: id }) => {
      assert.ok(id !== undefined);
      return id;
    })
  );
const allowed = under(readOf(onAllow(FIXED)));

test("renaming the active account keeps the person's Allow, and its copy goes on being renewed", async () => {
  const { made, run } = world();
  await passes(
    run(
      Effect.gen(function* renamed() {
        yield* setup;
        assert.equal((yield* allow("work")).status_code, 200);
        const id = yield* idOf("work");
        const held = made.secrets.get(FIXED);
        assert.ok(held !== undefined);
        yield* rename("work", "office");
        assert.equal(made.secrets.get(FIXED), held);
        assert.deepEqual(yield* allowedNow, [{ account: "work", id }]);
        assert.deepEqual(yield* status, { active: ["work"], pending: [] });
        assert.equal((yield* rowOf)?.review_accounts, undefined);
        yield* renew(made, "work");
        yield* syncDeclared();
        assert.notEqual(made.secrets.get(FIXED), held);
        assert.equal(made.secrets.get(FIXED), accessOf(made, "work"));
        assert.deepEqual(yield* status, { active: ["work"], pending: [] });
      }).pipe(allowed)
    )
  );
});

test("an account given an allowed one's title has none of its Allow, and the title makes neither the default", async () => {
  const { made, run } = world();
  await passes(
    run(
      Effect.gen(function* titleMoves() {
        yield* setup;
        assert.equal((yield* allow("work")).status_code, 200);
        const id = yield* idOf("work");
        const held = made.secrets.get(FIXED);
        assert.ok(held !== undefined);
        yield* rename("work", "office");
        // Its stored name and the title it has are nobody else's to take.
        for (const taken of ["work", "office"]) {
          assert.ok(Exit.isFailure(yield* Effect.exit(rename("home", taken))));
        }
        yield* rename("work", "elsewhere");
        yield* Effect.exit(rename("home", "office"));
        yield* Effect.exit(choose("office"));
        assert.notEqual((yield* ask("office")).status_code, 200);
        yield* syncDeclared();
        assert.equal(made.secrets.get(FIXED), held);
        assert.deepEqual(yield* allowedNow, [{ account: "work", id }]);
        assert.deepEqual(yield* status, { active: ["work"], pending: [] });
        yield* choose("home");
        assert.equal(made.secrets.has(FIXED), false);
        assert.deepEqual(yield* allowedNow, []);
      }).pipe(allowed)
    )
  );
});

test.each(["work", "office"])(
  "a question asked for %s allows the account it showed alone, whatever is renamed before the answer",
  async (shownAs) => {
    const { made, run } = world();
    await passes(
      run(
        Effect.gen(function* late() {
          yield* setup;
          const id = yield* idOf("work");
          yield* rename("work", "office");
          const shown = yield* ask(shownAs);
          yield* rename("work", "elsewhere");
          yield* Effect.exit(rename("home", "office"));
          yield* answer(shown.offer);
          assert.deepEqual(
            (yield* allowedNow).filter((each) => each.id !== id),
            []
          );
          const home = accessOf(made, "home");
          assert.ok(home !== undefined);
          assert.notEqual(made.secrets.get(FIXED), home);
          // Chosen meanwhile, the other account has none of the answer either.
          yield* choose("home");
          assert.equal(made.secrets.has(FIXED), false);
          assert.notEqual((yield* answer(shown.offer)).status_code, 200);
          assert.equal(made.secrets.has(FIXED), false);
        }).pipe(allowed)
      )
    );
  }
);

/** The steps are shared out, so that no one test holds a check at all of them. */
const LANES = 4;

test.each(
  (["the rename", "the check"] as const).flatMap((older) =>
    Array.from({ length: LANES }, (_, lane) => ({ first: lane + 1, older }))
  )
)(
  "a rename and a check that meet at any step of $older keep the Allow, from step $first",
  async ({ first, older }) => {
    const { made, overtake, run } = overtakenWorld();
    const steps = await passes(
      run(
        Effect.gen(function* everyStep() {
          yield* setup;
          assert.equal((yield* allow("work")).status_code, 200);
          const id = yield* idOf("work");
          let at = first;
          for (;;) {
            yield* renew(made, "work");
            const renames = rename("work", `office-${at}`);
            const reached = yield* older === "the rename"
              ? overtake(at, renames, syncDeclared())
              : overtake(at, syncDeclared(), renames);
            if (!reached) {
              return at;
            }
            assert.deepEqual(
              yield* allowedNow,
              [{ account: "work", id }],
              `${at}`
            );
            assert.equal(
              made.secrets.get(FIXED),
              accessOf(made, "work"),
              `${at}`
            );
            assert.deepEqual(
              yield* status,
              { active: ["work"], pending: [] },
              `${at}`
            );
            at += LANES;
          }
        }).pipe(allowed)
      )
    );
    assert.ok(steps > 10, `${steps} steps`);
  }
);

const titleOf = (account: string) =>
  findAccount("slack", account).pipe(Effect.map(({ title }) => title));

test.each(
  (["work", "home"] as const).flatMap((renamed) =>
    (["the rename", "the switch"] as const).flatMap((older) =>
      Array.from({ length: LANES }, (_, lane) => ({
        first: lane + 1,
        older,
        renamed,
      }))
    )
  )
)(
  "a switch and a rename of $renamed that meet at any step of $older both hold, and the Allow ends, from step $first",
  async ({ first, older, renamed }) => {
    const { made, overtake, run } = overtakenWorld();
    const steps = await passes(
      run(
        Effect.gen(function* everyStep() {
          yield* setup;
          let at = first;
          for (;;) {
            yield* choose("work");
            assert.equal((yield* allow("work")).status_code, 200);
            const title = `name-${at}`;
            const renames = rename(renamed, title);
            const reached = yield* older === "the rename"
              ? overtake(at, renames, choose("home"))
              : overtake(at, choose("home"), renames);
            if (!reached) {
              return at;
            }
            assert.equal(yield* titleOf(renamed), title, `${at}`);
            assert.deepEqual(
              yield* status,
              { active: [], pending: ["home"] },
              `${at}`
            );
            assert.deepEqual(yield* allowedNow, [], `${at}`);
            assert.equal(made.secrets.has(FIXED), false, `${at}`);
            at += LANES;
          }
        }).pipe(allowed)
      )
    );
    assert.ok(steps > 5, `${steps} steps`);
  }
);

const keyService: Service = {
  api: { base_url: provider.service.api.base_url },
  auth: { in: "header", name: "x-api-key", type: "api_key" },
  connecting: { key_from: { url: "https://example.com/keys" } },
  id: "slack",
  name: "Slack",
};
const keyed = readOf({ ...keptAs(FIXED), description: keyService });
/** A key the person keeps in the store, linked by its reference on the page. */
const linkKept = (account: string, name = `KEPT_${account.toUpperCase()}`) =>
  Effect.gen(function* links() {
    yield* bindKey(name, "slack", undefined, destinationsOf(keyService));
    yield* linkKeyLive.handler({
      account,
      secret: `secret://${name}`,
      service: "slack",
    });
  });

test.each(
  (["the rename", "the link"] as const).flatMap((older) =>
    Array.from({ length: LANES }, (_, lane) => ({ first: lane + 1, older }))
  )
)(
  "a key linked by reference and a rename that meet at any step of $older: the new key ends the Allow, or the link says no and changes nothing, from step $first",
  async ({ first, older }) => {
    const { made, overtake, run } = overtakenWorld();
    const steps = await passes(
      run(
        Effect.gen(function* everyStep() {
          yield* registerDeclared;
          let at = first;
          for (;;) {
            made.secrets.set("KEPT_WORK", `old-${at}`);
            made.secrets.set("KEPT_NEW", `new-${at}`);
            yield* linkKept("work");
            assert.equal((yield* allow("work")).status_code, 200);
            assert.equal(made.secrets.get(FIXED), `old-${at}`);
            const title = `name-${at}`;
            const renames = rename("work", title);
            let linked = false;
            const links = Effect.exit(linkKept("work", "KEPT_NEW")).pipe(
              Effect.tap((exit) =>
                Effect.sync(() => {
                  linked = Exit.isSuccess(exit);
                })
              )
            );
            const reached = yield* older === "the rename"
              ? overtake(at, renames, links)
              : overtake(at, links, renames);
            if (!reached) {
              return at;
            }
            const record = yield* findAccount("slack", "work");
            assert.equal(record.title, title, `${at}`);
            // Refused, it has to be pressed again: the old key and its Allow are still together.
            assert.equal(
              record.secret,
              linked ? "secret://KEPT_NEW" : "secret://KEPT_WORK",
              `${at}`
            );
            assert.equal((yield* allowedNow).length, linked ? 0 : 1, `${at}`);
            assert.equal(
              made.secrets.get(FIXED),
              linked ? undefined : `old-${at}`,
              `${at}`
            );
            at += LANES;
          }
        }).pipe(under(readOf({ ...onAllow(FIXED), description: keyService })))
      )
    );
    assert.ok(steps > 5, `${steps} steps`);
  }
);

test("a removed account's copy goes though a new account has its name and cannot be written yet", async () => {
  const { made, run } = world();
  await passes(
    run(
      Effect.gen(function* sameName() {
        yield* operatorApp;
        yield* registerDeclared;
        yield* signIn("work");
        made.refuseRemoves.add(FIXED);
        made.refuseWrites.add(FIXED);
        yield* remove("work");
        yield* signIn("work", "somebody-else");
        assert.ok(made.secrets.has(FIXED));
        assert.deepEqual(yield* status, { active: [], pending: ["work"] });
        made.refuseRemoves.delete(FIXED);
        yield* syncDeclared();
        assert.equal(made.secrets.has(FIXED), false);
      }).pipe(under(team))
    )
  );
});

test("a value never read back goes with the last account, though nothing more can be written", async () => {
  const { made, run } = world();
  await passes(
    run(
      Effect.gen(function* unreadThenGone() {
        yield* setup;
        unreadAfterWrite(made, FIXED);
        yield* choose("home");
        readsAgain(made, FIXED);
        assert.equal(made.secrets.get(FIXED), accessOf(made, "home"));
        made.refuseWrites.add(FIXED);
        yield* remove("home");
        assert.equal(made.secrets.has(FIXED), false);
      }).pipe(under(team))
    )
  );
});

test("a reader the entry dropped loses the copy though the write that added it was never read back", async () => {
  const { made, run } = world();
  await passes(
    run(
      Effect.gen(function* dropped() {
        yield* setup.pipe(under(readOf(keptAs(FIXED, []))));
        unreadAfterWrite(made, FIXED);
        yield* registerDeclared.pipe(under(team));
        readsAgain(made, FIXED);
        yield* updateAccount(
          yield* findAccount("slack", "work"),
          (account) => ({
            ...account,
            status: "needs_sign_in",
          })
        );
        yield* registerDeclared.pipe(under(readOf(keptAs(FIXED, []))));
        assert.equal(made.secrets.has(FIXED), false);
      })
    )
  );
});

const give = (key: string) =>
  linkNewKeyLive.handler({ key, service: "network-join" });

test("a key given once and never read back is connect's own to give again", async () => {
  const { made, run } = world();
  const once = {
    description: {
      api: { base_url: "https://join.example.com" },
      auth: { in: "header", name: "x-api-key", type: "api_key" },
      connecting: { key_from: { url: "https://join.example.com/keys" } },
      id: "network-join",
      name: "Network join",
    },
    kind: "one_time",
    owner: "connect",
    store_as: { readers: [], secret: "NETWORK_JOIN_KEY_COPY" },
  };
  await passes(
    run(
      Effect.gen(function* twice() {
        yield* registerDeclared;
        unreadAfterWrite(made, "NETWORK_JOIN_KEY_COPY");
        assert.ok(Exit.isFailure(yield* Effect.exit(give("first"))));
        readsAgain(made, "NETWORK_JOIN_KEY_COPY");
        yield* give("second");
        assert.equal(made.secrets.get("NETWORK_JOIN_KEY_COPY"), "second");
      }).pipe(under(readOf(once)))
    )
  );
});

const FILES = "SLACK_FILES_COPY";
const suite = { id: "slack", name: "Slack" };
const teamService = { ...slack, suite };
const filesService = { ...teamService, id: "slack-files", name: "Slack files" };
const both = readOf(
  { ...keptAs(FIXED), description: teamService },
  { ...keptAs(FILES), description: filesService }
);
const signInToBoth = (account: string) =>
  Effect.gen(function* turnsOn() {
    yield* signIn(account, account, teamService);
    yield* signIn(account, account, filesService);
    yield* syncDeclared();
  });

test("another account's copy goes when the first may have moved but could not be read back", async () => {
  const { made, run } = world();
  await passes(
    run(
      Effect.gen(function* halfRead() {
        yield* operatorApp;
        yield* registerDeclared;
        yield* signInToBoth("work");
        yield* signInToBoth("home");
        unreadAfterWrite(made, FIXED);
        made.refuseWrites.add(FILES);
        yield* choose("home");
        assert.equal(made.secrets.get(FIXED), accessOf(made, "home"));
        assert.equal(made.secrets.has(FILES), false);
        assert.deepEqual(yield* status, { active: [], pending: ["home"] });
      }).pipe(under(both))
    )
  );
});

test("signing the chosen account in again moves every copy of its suite at once", async () => {
  const { made, run } = world();
  await passes(
    run(
      Effect.gen(function* again() {
        yield* operatorApp;
        yield* registerDeclared;
        yield* signInToBoth("work");
        yield* signInToBoth("home");
        made.refuseWrites.add(FIXED).add(FILES);
        yield* choose("home");
        assert.equal(made.secrets.get(FILES), accessOf(made, "work"));
        made.refuseWrites.clear();
        yield* signIn("home", "home", teamService);
        assert.equal(made.secrets.get(FIXED), accessOf(made, "home"));
        assert.equal(made.secrets.get(FILES), accessOf(made, "home"));
        assert.deepEqual(yield* status, { active: ["home"], pending: [] });
      }).pipe(under(both))
    )
  );
});

test("a service turned off loses the copy it can no longer renew, and leaves the account active", async () => {
  const { made, run } = world();
  await passes(
    run(
      Effect.gen(function* turnedOff() {
        yield* operatorApp;
        yield* registerDeclared;
        yield* signInToBoth("work");
        assert.ok(made.secrets.has(FILES));
        yield* updateAccount(
          yield* findAccount("slack", "work"),
          (account) => ({
            ...account,
            on: Object.fromEntries(
              Object.entries(account.on ?? {}).filter(([id]) => id === "slack")
            ),
          })
        );
        yield* syncDeclared();
        assert.equal(made.secrets.has(FILES), false);
        assert.deepEqual(yield* status, { active: ["work"], pending: [] });
      }).pipe(under(both))
    )
  );
});

test("a check overtaken by a rotated key at any step never puts the older key back", async () => {
  const { made, overtake, run } = overtakenWorld();
  const steps = await passes(
    run(
      Effect.gen(function* everyStep() {
        yield* registerDeclared;
        made.secrets.set("KEPT_WORK", "key-0");
        yield* linkKept("work");
        let at = 1;
        for (;;) {
          const rotated = `key-${at}`;
          const reached = yield* overtake(
            at,
            syncDeclared(),
            Effect.sync(() => {
              made.secrets.set("KEPT_WORK", rotated);
            }).pipe(Effect.andThen(syncDeclared()))
          );
          if (!reached) {
            return at;
          }
          assert.equal(made.secrets.get(FIXED), rotated, `${at}`);
          assert.deepEqual(yield* status, { active: ["work"], pending: [] });
          at += 1;
        }
      }).pipe(under(keyed))
    )
  );
  assert.ok(steps > 10, `${steps} steps`);
});

test("linking another key by reference to a suite with no stored default keeps the account it had", async () => {
  const { made, run } = world();
  made.secrets.set("KEPT_WORK", "key-work");
  made.secrets.set("KEPT_HOME", "key-home");
  await passes(
    run(
      Effect.gen(function* linked() {
        yield* registerDeclared;
        yield* linkKept("work");
        yield* syncDeclared();
        made.lose("connect.defaults");
        yield* linkKept("home");
        assert.deepEqual(yield* status, { active: ["work"], pending: [] });
        assert.equal(made.secrets.get(FIXED), "key-work");
      }).pipe(under(keyed))
    )
  );
});

const refusal = <A, E>(exit: Exit.Exit<A, E>) =>
  Exit.isFailure(exit) ? String(exit.cause) : "";

const paste = (
  key: string,
  to: { readonly account?: string; readonly replace?: string } = {}
) => linkNewKeyLive.handler({ ...to, key, service: "slack" });
const accountNames = listAccountsLive
  .handler({})
  .pipe(Effect.map(({ accounts }) => accounts.map(({ account }) => account)));

test("another account is added unasked beside a key kept elsewhere, which only the chosen account's paste replaces", async () => {
  const { made, run } = world();
  await passes(
    run(
      Effect.gen(function* besides() {
        yield* registerDeclared;
        yield* paste("key-first");
        const [first] = yield* accountNames;
        made.secrets.set(FIXED, "kept-by-hand");
        yield* paste("key-second");
        const second = (yield* accountNames).find((name) => name !== first);
        assert.ok(first !== undefined && second !== undefined);
        assert.equal(yield* keptElsewhereFor(keyService, first), true);
        assert.equal(yield* keptElsewhereFor(keyService, second), false);
        yield* paste("key-second-new", { account: second });
        const refused = yield* Effect.exit(
          paste("key-first-new", { account: first })
        );
        assert.match(refusal(refused), /already kept/u);
        assert.equal(made.secrets.get(FIXED), "kept-by-hand");
        // Refused before anything is kept: the account still holds the key it had.
        const { secret } = yield* findAccount("slack", first);
        assert.equal(made.secrets.get(keyName(secret) ?? ""), "key-first");
        const { consent } = yield* replaceConsentLive.handler({
          account: first,
          service: "slack",
        });
        yield* paste("key-first-new", { account: first, replace: consent });
        assert.equal(made.secrets.get(FIXED), "key-first-new");
      }).pipe(under(keyed))
    )
  );
});

test("a consent asked by the name an account was given is for the copy under its stored name", async () => {
  const { made, run } = world();
  const eachItsOwn = readOf({
    description: {
      ...keyService,
      deliver: { secret: "SLACK_{ACCOUNT}_USER_TOKEN", worker: "slack" },
    },
    owner: "slack",
  });
  await passes(
    run(
      Effect.gen(function* byTitle() {
        yield* registerDeclared;
        yield* paste("key-first");
        const [first] = yield* accountNames;
        assert.ok(first !== undefined);
        const copy = `SLACK_${first.toUpperCase().replaceAll("-", "_")}_USER_TOKEN`;
        assert.equal(made.secrets.get(copy), "key-first");
        yield* rename(first, "mine");
        made.secrets.set(copy, "kept-by-hand");
        const { consent } = yield* replaceConsentLive.handler({
          account: "mine",
          service: "slack",
        });
        yield* paste("key-new", { account: "mine", replace: consent });
        assert.equal(made.secrets.get(copy), "key-new");
        assert.deepEqual(yield* accountNames, [first]);
      }).pipe(under(eachItsOwn))
    )
  );
});

test("a name declared for one account asks nothing of the others, there or not", async () => {
  const { made, run } = world();
  const named = readOf({
    description: {
      ...keyService,
      deliver: { account: "team", secret: FIXED, worker: "slack" },
    },
    owner: "slack",
  });
  await passes(
    run(
      Effect.gen(function* besidesNamed() {
        yield* registerDeclared;
        yield* paste("key-first");
        const [first] = yield* accountNames;
        assert.ok(first !== undefined && first !== "team");
        made.secrets.set(FIXED, "kept-by-hand");
        // The one the name is for is not there yet.
        assert.equal(yield* keptElsewhereFor(keyService, first), false);
        assert.equal(yield* keptElsewhereFor(keyService, "team"), true);
        yield* paste("key-first-new", { account: first });
        made.secrets.set("KEPT_TEAM", "key-team");
        yield* linkKept("team");
        yield* syncDeclared();
        assert.equal((yield* rowOf)?.copy_account, "team");
        yield* paste("key-another");
        const refused = yield* Effect.exit(
          paste("key-team-new", { account: "team" })
        );
        assert.match(refusal(refused), /already kept/u);
        assert.equal(made.secrets.get(FIXED), "kept-by-hand");
      }).pipe(under(named))
    )
  );
});

test("the list says whose a copy is by the account, whatever it is called now", async () => {
  const { run } = world();
  await passes(
    run(
      Effect.gen(function* renamed() {
        yield* setup;
        assert.equal((yield* rowOf)?.kept_for, "work");
        // One that waits for its person writes nothing, so its copy keeps the name it had.
        yield* updateAccount(
          yield* findAccount("slack", "work"),
          (account) => ({ ...account, status: "needs_sign_in" as const })
        );
        yield* renamedBefore("slack", "work", "old");
        yield* renamedBefore("slack", "home", "work");
        assert.equal((yield* rowOf)?.kept_for, "old");
        yield* choose("work");
        assert.equal((yield* rowOf)?.kept_for, "work");
      }).pipe(under(team))
    )
  );
});
