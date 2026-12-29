// What a worker said of an account is void at once when what it rests on changes: the list says
// Checking then, and never what was true of the account before.
import assert from "node:assert/strict";

import { Effect, Exit, Schema } from "effect";
import { defineFunction, implement, serve, waitFor } from "iii-effect";
import { onTestFinished, test } from "vitest";

import { isServiceAccount } from "../src/contracts.ts";
import { copies } from "../src/declared-copy-records.ts";
import { takeBack } from "../src/declared-copy-writes.ts";
import { registerDeclared } from "../src/declared.ts";
import {
  listAccountsLive,
  removeAccountLive,
  renameAccountLive,
  setDefaultAccountLive,
} from "../src/functions.ts";
import { LastAnswers } from "../src/last-answers.ts";
import { workersCameBack } from "../src/worker-changes.ts";
import {
  allow,
  FIXED,
  PER_ACCOUNT,
  readOf,
  reviewFixture,
  under,
  world,
} from "./declared-review-world.ts";
import { startProvider } from "./provider.ts";

const provider = await startProvider();
const { onAllow, operatorApp, signInOnPage, slack } = reviewFixture(provider);

const PEOPLE = { home: "u-home", work: "u-work" };
type Name = keyof typeof PEOPLE;

const signsIn = (name: Name) =>
  Effect.suspend(() => {
    provider.person = { email: `${name}@example.com`, id: PEOPLE[name] };
    return signInOnPage(name);
  });

/** The worker acts as everybody, however often it is asked. */
const who = serve(
  implement(
    defineFunction({
      description: "Says who it acts as.",
      id: "slack::who",
      input: Schema.Struct({}),
      output: Schema.Json,
    }),
    () => Effect.succeed({ ids: Object.values(PEOPLE) })
  )
);

/** The accounts the list says Checking of. */
const checking = listAccountsLive.handler({}).pipe(
  Effect.map(({ accounts }) =>
    accounts
      .filter(isServiceAccount)
      .filter((row) => row.use_checking === true)
      .map(({ account }) => account)
  )
);

const at = (account: Name) => ({ account, service: "slack" });

const givenCopy = Effect.gen(function* theirs() {
  const kept = (yield* copies.list).find(({ account }) => account === "work");
  assert.ok(kept !== undefined);
  return kept;
});

const entryWith = (secret: string) => ({
  ...onAllow(secret),
  acts_as: { people: "ids.*", read: "slack::who" },
  description: slack,
});

const CHANGES = {
  "a new sign-in": {
    act: signsIn("work"),
    secret: PER_ACCOUNT,
    leaves: ["work"],
  },
  "a rename": {
    act: renameAccountLive.handler({ ...at("work"), to: "Office" }),
    secret: PER_ACCOUNT,
    leaves: ["work"],
  },
  "a removal": {
    act: removeAccountLive.handler(at("home")),
    secret: PER_ACCOUNT,
    leaves: [],
  },
  "the removal of the account a copy of one name is for": {
    act: removeAccountLive.handler(at("work")),
    secret: FIXED,
    leaves: ["home"],
  },
  "Make default": {
    act: setDefaultAccountLive.handler(at("home")),
    secret: FIXED,
    leaves: ["home"],
  },
  "an Allow that is given": {
    act: allow("home"),
    secret: PER_ACCOUNT,
    leaves: ["home"],
  },
  "an Allow that is taken back": {
    act: givenCopy.pipe(Effect.flatMap(takeBack)),
    secret: PER_ACCOUNT,
    leaves: ["work"],
  },
  "an Allow that is taken back and given again": {
    act: givenCopy.pipe(
      Effect.flatMap(takeBack),
      Effect.andThen(allow("work"))
    ),
    secret: PER_ACCOUNT,
    leaves: ["work"],
  },
  "its worker connecting again": {
    act: workersCameBack(new Set(["slack"])),
    secret: PER_ACCOUNT,
    leaves: ["home", "work"],
  },
  "another worker connecting": {
    act: workersCameBack(new Set(["mail"])),
    secret: PER_ACCOUNT,
    leaves: [],
  },
};

test.each(Object.entries(CHANGES))(
  "after %s the list says at once whom it can't tell of",
  async (_what, { act, leaves, secret }) => {
    const { run } = world();
    onTestFinished(() => {
      provider.person = { email: "ada@example.com", id: "u-1" };
    });
    const exit = await run(
      Effect.gen(function* changing() {
        yield* operatorApp;
        yield* registerDeclared;
        yield* signsIn("work");
        yield* signsIn("home");
        yield* allow("work");
        const { uses } = yield* LastAnswers;
        const settled = waitFor("the answer", () => !uses.isAsking());
        yield* checking;
        yield* settled;
        assert.deepEqual(yield* checking, []);
        yield* settled;
        yield* act;
        assert.deepEqual(yield* checking, leaves);
        yield* settled;
        assert.deepEqual(yield* checking, []);
      }).pipe(Effect.provide(who), under(readOf(entryWith(secret))))
    );
    assert.ok(Exit.isSuccess(exit), String(exit));
  }
);
