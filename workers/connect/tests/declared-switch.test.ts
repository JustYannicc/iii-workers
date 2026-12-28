import assert from "node:assert/strict";

import { Deferred, Effect, Exit, Fiber, Redacted } from "effect";
import { stateGet, stateSet } from "iii-effect/state";
import { onTestFinished, test } from "vitest";

import { findAccount, updateAccount } from "../src/accounts.ts";
import { Credentials } from "../src/credentials.ts";
import { syncDeclared } from "../src/declared-copies.ts";
import { copies, grantOf } from "../src/declared-copy-records.ts";
import { registerDeclared } from "../src/declared.ts";
import {
  checkAccountsLive,
  listAccountsLive,
  removeAccountLive,
  setDefaultAccountLive,
} from "../src/functions.ts";
import { listServicesLive } from "../src/services.ts";
import { tokenName } from "../src/token-store.ts";
import { lostBySwitch } from "../ui/src/declared.ts";
import { suitesOf } from "../ui/src/suites.ts";
import {
  accessOf,
  allow,
  FIXED,
  readOf,
  reviewFixture,
  under,
  world,
} from "./declared-review-world.ts";
import { inScope, makeWorld, open } from "./harness.ts";
import { startProvider } from "./provider.ts";

const provider = await startProvider();
const { operatorApp, signInOnPage, slack } = reviewFixture(provider);
const team = {
  description: slack,
  owner: "slack",
  store_as: { readers: ["slack"], secret: FIXED },
};
const choose = (account: string) =>
  setDefaultAccountLive.handler({ service: "slack", account });
const remove = (account: string) =>
  removeAccountLive.handler({ service: "slack", account });
const signIn = (account: string, id = account) =>
  Effect.gen(function* signsIn() {
    provider.person = { id, email: `${id}@example.com` };
    yield* signInOnPage(account);
  });
const setup = Effect.gen(function* setup() {
  yield* operatorApp;
  yield* registerDeclared;
  yield* signIn("work");
  yield* signIn("home");
});
const status = Effect.gen(function* status() {
  const { accounts } = yield* listAccountsLive.handler({});
  return {
    active: accounts.filter((a) => a.delivers).map((a) => a.account),
    pending: accounts.filter((a) => a.delivery_pending).map((a) => a.account),
  };
});

type Intercepted = Parameters<NonNullable<Parameters<typeof makeWorld>[1]>>[0];

/** The first state call `at` accepts waits, once armed, until the test lets it go on. */
const pausedWorld = (at: (call: Intercepted) => boolean) => {
  const reached = Effect.runSync(Deferred.make<true>());
  const resume = Effect.runSync(Deferred.make<true>());
  const pause = { armed: false };
  const made = makeWorld({}, (call, proceed) => {
    if (!pause.armed || !at(call)) {
      return proceed;
    }
    pause.armed = false;
    return Deferred.succeed(reached, true).pipe(
      Effect.andThen(Deferred.await(resume)),
      Effect.andThen(proceed)
    );
  });
  const { close, run } = open(made);
  onTestFinished(close);
  return { made, pause, reached, resume, run };
};

test("a switch that was slow to fetch its credential writes nothing over a newer confirmed choice", async () => {
  let chosen = false;
  // Its credential is fetched after the default is stored, and before the copies are written.
  const { made, pause, reached, resume, run } = pausedWorld(
    ({ functionId, payload }) => {
      if (functionId === stateSet.id && inScope("connect.defaults")(payload)) {
        chosen = true;
      }
      return (
        chosen &&
        functionId === stateGet.id &&
        inScope("connect.accounts")(payload)
      );
    }
  );
  const result = await run(
    Effect.gen(function* overtaken() {
      yield* setup;
      yield* signIn("extra");
      chosen = false;
      pause.armed = true;
      const earlier = yield* Effect.forkChild(choose("home"));
      yield* Deferred.await(reached);
      yield* choose("extra");
      assert.deepEqual(yield* status, { active: ["extra"], pending: [] });
      yield* Deferred.succeed(resume, true);
      yield* Fiber.join(earlier);
      assert.deepEqual(yield* status, { active: ["extra"], pending: [] });
      assert.equal(made.secrets.get(FIXED), accessOf(made, "extra"));
    }).pipe(under(readOf(team)))
  );
  assert.ok(Exit.isSuccess(result), String(result));
});

test("a newer choice made while a switch is writing its copy is written after it", async () => {
  const { made, pause, reached, resume, run } = pausedWorld(
    ({ functionId, payload }) =>
      functionId === stateGet.id && inScope("connect.declared-copies")(payload)
  );
  const result = await run(
    Effect.gen(function* queued() {
      yield* setup;
      yield* signIn("extra");
      pause.armed = true;
      const earlier = yield* Effect.forkChild(choose("home"));
      yield* Deferred.await(reached);
      const newer = yield* Effect.forkChild(choose("extra"));
      yield* Deferred.succeed(resume, true);
      yield* Fiber.join(earlier);
      yield* Fiber.join(newer);
      assert.deepEqual(yield* status, { active: ["extra"], pending: [] });
      assert.equal(made.secrets.get(FIXED), accessOf(made, "extra"));
    }).pipe(under(readOf(team)))
  );
  assert.ok(Exit.isSuccess(result), String(result));
});

test.each(["retry", "remove"])(
  "an unreadable write remains traceable for %s",
  async (action) => {
    const { made, run } = world();
    const result = await run(
      Effect.gen(function* readBack() {
        yield* setup;
        made.afterWrite = (name) => {
          if (name === FIXED) {
            made.refuseReads.add(name);
          }
        };
        yield* choose("home");
        made.afterWrite = undefined;
        assert.deepEqual(yield* status, { active: [], pending: ["home"] });
        made.refuseReads.delete(FIXED);
        if (action === "retry") {
          yield* checkAccountsLive.handler({});
          assert.deepEqual(yield* status, { active: ["home"], pending: [] });
        }
        yield* remove("work");
        yield* remove("home");
        assert.equal(made.secrets.has(FIXED), false);
      }).pipe(under(readOf(team)))
    );
    assert.ok(Exit.isSuccess(result), String(result));
  }
);

test("reusing a label cannot make the previous sign-in's copy active", async () => {
  const { made, run } = world();
  const result = await run(
    Effect.gen(function* reuse() {
      yield* setup;
      made.refuseRemoves.add(FIXED);
      made.afterWrite = (name) => {
        if (name === tokenName("slack", "work")) {
          made.failNextWrite = true;
        }
      };
      yield* remove("work");
      made.afterWrite = undefined;
      yield* signIn("work", "different");
      made.failNextWrite = true;
      yield* choose("work");
      assert.deepEqual(yield* status, { active: [], pending: ["work"] });
      made.refuseRemoves.delete(FIXED);
      yield* syncDeclared();
      assert.deepEqual(yield* status, { active: ["work"], pending: [] });
      assert.equal(made.secrets.get(FIXED), accessOf(made, "work"));
    }).pipe(under(readOf(team)))
  );
  assert.ok(Exit.isSuccess(result), String(result));
});

const FILES = "SLACK_FILES_COPY";
const SUITE = { id: "slack", name: "Slack" };
const files = {
  ...slack,
  id: "slack-files",
  name: "Slack files",
  suite: SUITE,
};
const both = readOf(
  { ...team, description: { ...slack, suite: SUITE } },
  {
    ...team,
    description: files,
    store_as: { readers: ["slack"], secret: FILES },
  }
);
/** Both services turned on for `account`, its copies written while it is the default. */
const signInToBoth = (account: string) =>
  Effect.gen(function* turnOn() {
    provider.person = { email: `${account}@example.com`, id: account };
    yield* signInOnPage(account, { ...slack, suite: SUITE });
    yield* signInOnPage(account, files);
    yield* syncDeclared();
  });

test.each([
  ["first", FIXED],
  ["second", FILES],
])(
  "when the %s copy of a suite cannot be written, no other account's stays beside the chosen one's",
  async (_which, failing) => {
    const { made, run } = world();
    const result = await run(
      Effect.gen(function* moveBoth() {
        yield* operatorApp;
        yield* registerDeclared;
        yield* signInToBoth("work");
        yield* signInToBoth("home");
        const work = accessOf(made, "work");
        assert.equal(made.secrets.get(FIXED), work);
        assert.equal(made.secrets.get(FILES), work);
        made.refuseWrites.add(failing);
        yield* choose("home");
        const home = accessOf(made, "home");
        const kept = [FIXED, FILES].flatMap(
          (name) => made.secrets.get(name) ?? []
        );
        assert.deepEqual(kept, [home]);
        assert.equal(made.secrets.has(failing), false);
        assert.deepEqual(yield* status, { active: [], pending: ["home"] });
        made.refuseWrites.delete(failing);
        yield* checkAccountsLive.handler({});
        assert.deepEqual(yield* status, { active: ["home"], pending: [] });
        assert.equal(made.secrets.get(FIXED), home);
        assert.equal(made.secrets.get(FILES), home);
      }).pipe(under(both))
    );
    assert.ok(Exit.isSuccess(result), String(result));
  }
);

test("while no copy of a suite can be written, all keep the account they had", async () => {
  const { made, run } = world();
  const result = await run(
    Effect.gen(function* neither() {
      yield* operatorApp;
      yield* registerDeclared;
      yield* signInToBoth("work");
      yield* signInToBoth("home");
      made.refuseWrites.add(FIXED).add(FILES);
      yield* choose("home");
      const work = accessOf(made, "work");
      assert.equal(made.secrets.get(FIXED), work);
      assert.equal(made.secrets.get(FILES), work);
      assert.deepEqual(yield* status, { active: [], pending: ["home"] });
    }).pipe(under(both))
  );
  assert.ok(Exit.isSuccess(result), String(result));
});

test("a service the chosen account has not turned on keeps no other account's copy, and leaves it active", async () => {
  const { made, run } = world();
  const result = await run(
    Effect.gen(function* oneOff() {
      yield* operatorApp;
      yield* registerDeclared;
      yield* signInToBoth("work");
      provider.person = { email: "home@example.com", id: "home" };
      yield* signInOnPage("home", { ...slack, suite: SUITE });
      yield* choose("home");
      assert.equal(made.secrets.get(FIXED), accessOf(made, "home"));
      assert.equal(made.secrets.has(FILES), false);
      assert.deepEqual(yield* status, { active: ["home"], pending: [] });
    }).pipe(under(both))
  );
  assert.ok(Exit.isSuccess(result), String(result));
});

/** What the page says before `name` becomes the default. */
const asked = (name: string) =>
  Effect.gen(function* asks() {
    const { accounts } = yield* listAccountsLive.handler({});
    const { services } = yield* listServicesLive.handler({});
    const suite = suitesOf(services, accounts).find(({ id }) => id === "slack");
    const row = suite?.accounts.find(({ account }) => account === name);
    assert.ok(suite !== undefined && row !== undefined);
    return lostBySwitch(suite, row);
  });

test.each(
  [true, false].flatMap((firstAsks) =>
    [true, false].flatMap((filesAsk) =>
      [true, false].map((filesOn) => ({ filesAsk, filesOn, firstAsks }))
    )
  )
)(
  "what a switch says will stop is what stops: first on an Allow $firstAsks, files on an Allow $filesAsk, files on $filesOn",
  async ({ filesAsk, filesOn, firstAsks }) => {
    const { made, run } = world();
    const first = { ...slack, suite: SUITE };
    const kept = (
      description: typeof files,
      secret: string,
      asks: boolean
    ) => ({
      description,
      owner: "slack",
      ...(asks
        ? { deliver_on_allow: { reader: "slack", secret } }
        : { store_as: { readers: ["slack"], secret } }),
    });
    const result = await run(
      Effect.gen(function* says() {
        yield* operatorApp;
        yield* registerDeclared;
        yield* signInToBoth("work");
        for (const [service, asks] of [
          ["slack", firstAsks],
          ["slack-files", filesAsk],
        ] as const) {
          if (asks) {
            assert.equal((yield* allow("work", service)).status_code, 200);
          }
        }
        if (filesOn) {
          yield* signInToBoth("home");
        } else {
          provider.person = { email: "home@example.com", id: "home" };
          yield* signInOnPage("home", first);
        }
        const work = accessOf(made, "work");
        assert.equal(made.secrets.get(FIXED), work);
        assert.equal(made.secrets.get(FILES), work);
        const said = yield* asked("home");
        yield* choose("home");
        const home = accessOf(made, "home");
        assert.equal(made.secrets.get(FIXED), firstAsks ? undefined : home);
        assert.equal(
          said?.includes("until you review") === true,
          firstAsks || (filesAsk && filesOn)
        );
        if (firstAsks) {
          assert.equal((yield* allow("home")).status_code, 200);
        }
        assert.equal(made.secrets.get(FIXED), home);
        // The switch is done: Files is here for the new account, or it was said to stop.
        const stopped = filesAsk || !filesOn;
        assert.equal(made.secrets.get(FILES), stopped ? undefined : home);
        assert.equal(
          said === undefined,
          !firstAsks && !stopped,
          said ?? "nothing said"
        );
        assert.equal(
          said?.includes("turned on for this account") === true,
          !filesOn
        );
      }).pipe(
        under(
          readOf(kept(first, FIXED, firstAsks), kept(files, FILES, filesAsk))
        )
      )
    );
    assert.ok(Exit.isSuccess(result), String(result));
  }
);

test("a switch to an account that needs a sign-in is said to be able to stop its services, which keep the account they had", async () => {
  const { made, run } = world();
  const result = await run(
    Effect.gen(function* waits() {
      yield* operatorApp;
      yield* registerDeclared;
      yield* signInToBoth("work");
      yield* signInToBoth("home");
      yield* updateAccount(yield* findAccount("slack", "home"), (account) => ({
        ...account,
        status: "needs_sign_in" as const,
      }));
      assert.equal(
        yield* asked("home"),
        "This account needs a sign-in first. Until then Slack and Slack files can stop working on this server."
      );
      yield* choose("home");
      const work = accessOf(made, "work");
      assert.equal(made.secrets.get(FIXED), work);
      assert.equal(made.secrets.get(FILES), work);
      yield* signInToBoth("home");
      const home = accessOf(made, "home");
      assert.equal(made.secrets.get(FIXED), home);
      assert.equal(made.secrets.get(FILES), home);
    }).pipe(under(both))
  );
  assert.ok(Exit.isSuccess(result), String(result));
});

test("a switch to an account connected somewhere other than the page is said to move nothing to it, which is so until it is signed in there", async () => {
  const { made, run } = world();
  const result = await run(
    Effect.gen(function* elsewhere() {
      yield* operatorApp;
      yield* registerDeclared;
      yield* signInToBoth("work");
      yield* signInToBoth("home");
      assert.equal(yield* asked("home"), undefined);
      // As an account is that was signed in anywhere else: without the page's mark.
      made.changeAccount("slack", "home", (stored) => {
        const { begun_on_page: _mark, ...rest } = stored;
        return rest;
      });
      assert.equal(
        yield* asked("home"),
        "This account was connected somewhere other than this page. Sign it in again here first. Until then Slack and Slack files can stop working on this server."
      );
      yield* choose("home");
      const work = accessOf(made, "work");
      assert.equal(made.secrets.get(FIXED), work);
      assert.equal(made.secrets.get(FILES), work);
      yield* signInToBoth("home");
      const home = accessOf(made, "home");
      assert.equal(made.secrets.get(FIXED), home);
      assert.equal(made.secrets.get(FILES), home);
      assert.equal(yield* asked("work"), undefined);
    }).pipe(under(both))
  );
  assert.ok(Exit.isSuccess(result), String(result));
});

test("switching back to an account connected somewhere other than the page says its own copies are not kept current", async () => {
  const { made, run } = world();
  const result = await run(
    Effect.gen(function* back() {
      yield* operatorApp;
      yield* registerDeclared;
      yield* signInToBoth("work");
      yield* signInToBoth("home");
      for (const name of ["work", "home"]) {
        made.changeAccount("slack", name, (stored) => {
          const { begun_on_page: _mark, ...rest } = stored;
          return rest;
        });
      }
      yield* choose("home");
      const work = accessOf(made, "work");
      assert.equal(made.secrets.get(FIXED), work);
      assert.equal(
        yield* asked("work"),
        "This account was connected somewhere other than this page. Sign it in again here first. Until then Slack and Slack files can stop working on this server."
      );
      yield* choose("work");
      assert.deepEqual(yield* status, { active: [], pending: ["work"] });
    }).pipe(under(both))
  );
  assert.ok(Exit.isSuccess(result), String(result));
});

test("switching back asks for no sign-in while the account's own copies still carry the Allow they were handed over with", async () => {
  const { made, run } = world();
  const result = await run(
    Effect.gen(function* handedOver() {
      yield* operatorApp;
      yield* registerDeclared;
      yield* signInToBoth("work");
      yield* signInToBoth("home");
      const { account_id, ...work } = yield* findAccount("slack", "work");
      assert.ok(account_id !== undefined);
      for (const copy of yield* copies.list) {
        yield* copies.set(copy.key, {
          ...copy,
          allowed: {
            account_id,
            grant: grantOf(work),
            reader: "slack",
            secret: copy.secret,
          },
        });
      }
      made.changeAccount("slack", "work", (stored) => {
        const { begun_on_page: _mark, ...rest } = stored;
        return rest;
      });
      // home can't take the copies over: they stay work's, Allow and all.
      yield* updateAccount(yield* findAccount("slack", "home"), (account) => ({
        ...account,
        status: "needs_sign_in" as const,
      }));
      yield* choose("home");
      assert.equal(yield* asked("work"), undefined);
      yield* choose("work");
      assert.deepEqual(yield* status, { active: ["work"], pending: [] });
      assert.equal(made.secrets.get(FIXED), accessOf(made, "work"));
      assert.equal(made.secrets.get(FILES), accessOf(made, "work"));
    }).pipe(under(both))
  );
  assert.ok(Exit.isSuccess(result), String(result));
});

test("a key connect took over moves with a switch, and is signed in on the page first only for a copy that waits for an Allow", async () => {
  const { made, run } = world();
  const result = await run(
    Effect.gen(function* takenOver() {
      yield* operatorApp;
      yield* registerDeclared;
      yield* signInToBoth("work");
      yield* signInToBoth("home");
      assert.equal((yield* allow("work", "slack-files")).status_code, 200);
      made.changeAccount("slack", "home", (stored) => {
        const { begun_on_page: _mark, ...rest } = stored;
        return {
          ...rest,
          secret: "secret://KEPT_KEY",
          taken_over: "secret://KEPT_KEY",
        };
      });
      const { services } = yield* listServicesLive.handler({});
      assert.deepEqual(
        services.map(({ declared, id }) => [
          id,
          declared?.sign_in_to_switch_accounts,
        ]),
        [
          ["slack", undefined],
          ["slack-files", ["home"]],
        ]
      );
      assert.equal(
        yield* asked("home"),
        "Slack files stops working on this server at once, until you sign in to this account again on this page, then review and allow it. Switching back needs a new Allow too."
      );
      yield* choose("home");
      assert.equal(made.secrets.get(FIXED), accessOf(made, "home"));
      assert.equal(made.secrets.has(FILES), false);
    }).pipe(
      under(
        readOf(
          { ...team, description: { ...slack, suite: SUITE } },
          {
            deliver_on_allow: { reader: "slack", secret: FILES },
            description: files,
            owner: "slack",
          }
        )
      )
    )
  );
  assert.ok(Exit.isSuccess(result), String(result));
});

test("a switch to an account with none of the copied services on is said to be able to stop them, and leaves their copies to run out", async () => {
  const { made, run } = world();
  const chats = {
    ...slack,
    id: "slack-chats",
    name: "Slack chats",
    suite: SUITE,
  };
  const copied = (description: typeof files, secret: string) => ({
    description,
    owner: "slack",
    store_as: { readers: ["slack"], secret },
  });
  const result = await run(
    Effect.gen(function* noneOn() {
      yield* operatorApp;
      yield* registerDeclared;
      yield* signInToBoth("work");
      provider.person = { email: "home@example.com", id: "home" };
      yield* signInOnPage("home", chats);
      const before = accessOf(made, "work");
      assert.equal(
        yield* asked("home"),
        "Slack and Slack files aren't turned on for this account and can stop working on this server."
      );
      yield* choose("home");
      assert.equal(made.secrets.get(FIXED), before);
      assert.equal(made.secrets.get(FILES), before);
      // Renewed for work alone: neither copy follows it any more.
      yield* (yield* Credentials).token(
        slack,
        yield* findAccount("slack", "work"),
        Redacted.make(before ?? "")
      );
      yield* syncDeclared();
      assert.notEqual(accessOf(made, "work"), before);
      assert.equal(made.secrets.get(FIXED), before);
      assert.equal(made.secrets.get(FILES), before);
    }).pipe(
      under(
        readOf(
          copied({ ...slack, suite: SUITE }, FIXED),
          copied(files, FILES),
          { description: chats, owner: "slack" }
        )
      )
    )
  );
  assert.ok(Exit.isSuccess(result), String(result));
});

test("a write connect stopped in the middle of is still its own to replace or delete", async () => {
  const { made, run } = world();
  const result = await run(
    Effect.gen(function* stopped() {
      yield* setup;
      // The store took home's credential, and connect stopped before it could say so.
      const [before] = yield* copies.list;
      assert.ok(before !== undefined);
      made.afterWrite = (name) => {
        if (name === FIXED) {
          made.refuseReads.add(name);
        }
      };
      yield* choose("home");
      made.afterWrite = undefined;
      made.refuseReads.delete(FIXED);
      const [during] = yield* copies.list;
      assert.equal(during?.account, "work");
      assert.equal(during.writing?.account, "home");
      yield* choose("work");
      assert.deepEqual(yield* status, { active: ["work"], pending: [] });
      assert.equal(made.secrets.get(FIXED), accessOf(made, "work"));
      const [after] = yield* copies.list;
      assert.equal(after?.writing, undefined);
    }).pipe(under(readOf(team)))
  );
  assert.ok(Exit.isSuccess(result), String(result));
});
