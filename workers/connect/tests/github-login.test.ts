// Whose GitHub login connect asks GitHub with for a socket of its own (src/github-login.ts): that of
// the account the declared copy is for, on the copy's terms, and why when it cannot say.
import assert from "node:assert/strict";

import { Effect, Option, Redacted, Struct } from "effect";
import { test } from "vitest";

import { codeSignInLive } from "../src/code-sign-in.ts";
import { Declared, judge } from "../src/declared-entries.ts";
import type { Declarations } from "../src/declared-entries.ts";
import { removeAccountLive, setDefaultAccountLive } from "../src/functions.ts";
import { login } from "../src/github-login.ts";
import { entryAt, FIRST, SECOND, world } from "./github-sign-in-world.ts";

/** The login's token; none when nobody is connected. */
const whose = login().pipe(
  Effect.map(Option.map(({ token }) => Redacted.value(token))),
  Effect.map(Option.getOrUndefined)
);
/** Why connect cannot say. */
const whyNot = whose.pipe(
  Effect.flip,
  Effect.map((failure) =>
    failure._tag === "NotKnown" ? failure.why : failure._tag
  )
);

test("an account that waits for its person, was not connected on the page or is gone gives nothing", async () => {
  const { connect, made, run } = await world();
  assert.equal(await run(whose), undefined);
  const { account } = await connect();
  assert.equal(await run(whose), FIRST);
  made.changeAccount("github", account, (record) => ({
    ...record,
    status: "needs_sign_in",
  }));
  assert.equal(await run(whyNot), "SignInRequired");
  made.changeAccount("github", account, (record) => ({
    ...Struct.omit(record, ["begun_on_page"]),
    status: "connected",
  }));
  assert.equal(await run(whose), undefined);
  made.changeAccount("github", account, (record) => ({
    ...record,
    begun_on_page: true,
  }));
  assert.equal(await run(whose), FIRST);
  await run(removeAccountLive.handler({ account, service: "github" }));
  assert.equal(await run(whose), undefined);
});

/** Two people connected, the first of them the default, with their copies in `secret`. */
const two = async (secret: string) => {
  const made = await world(
    {},
    {
      entries: (origin) => [
        { ...entryAt(origin), store_as: { readers: ["github"], secret } },
      ],
    }
  );
  await made.connect();
  const { attempt } = await made.run(
    codeSignInLive.handler({ account: "other", service: "github" })
  );
  await made.github.enter(SECOND, { id: 8, login: "grace" });
  assert.equal(await made.ended(attempt), "done");
  return made;
};

test.each(["GH_TOKEN", "GH_{ACCOUNT}_TOKEN"])(
  "of several accounts it is the default one's, with its copy in %s",
  async (secret) => {
    const { run } = await two(secret);
    assert.equal(await run(whose), FIRST);
    await run(
      setDefaultAccountLive.handler({ account: "other", service: "github" })
    );
    assert.equal(await run(whose), SECOND);
  }
);

test("with several accounts and none chosen it is nobody's, one called main included", async () => {
  const { made, run } = await two("GH_{ACCOUNT}_TOKEN");
  made.lose("connect.defaults");
  assert.equal(await run(whyNot), "none of its accounts is the default");
});

test("a declaration that was refused, does not read or is not taken yet is never told as nobody connected", async () => {
  const { connect, run } = await world();
  await connect();
  const whyWith = async (change: (now: Declarations) => Declarations) =>
    await run(
      Effect.gen(function* changed() {
        const now = yield* Declared;
        return yield* whyNot.pipe(Effect.provideService(Declared, change(now)));
      })
    );
  assert.equal(
    await whyWith((now) => ({ ...now, outcomes: new Map() })),
    "its declaration is not taken yet"
  );
  // As the judge at start leaves one: without where its copy goes.
  assert.equal(
    await whyWith((now) => ({
      ...now,
      entries: now.entries.map(({ handover: _none, ...entry }) => ({
        ...entry,
        reason: "readers_not_owner",
      })),
      outcomes: new Map([[0, { reason: "readers_not_owner" }]]),
    })),
    "its declaration is refused: readers_not_owner"
  );
  // As connect leaves one it could not register.
  assert.equal(
    await whyWith((now) => ({
      ...now,
      outcomes: new Map([[0, { reason: "description_refused" }]]),
    })),
    "its declaration is refused: description_refused"
  );
  assert.equal(
    await whyWith((now) => ({ ...now, entries: [], file: "unreadable" })),
    "the declarations do not read"
  );
  // As the judge itself leaves one it cannot read, and a file that names none.
  assert.equal(
    await whyWith((now) => ({
      ...now,
      entries: judge([{ description: { id: "github" }, owner: "github" }]),
    })),
    "a declaration does not read"
  );
  assert.equal(
    await whyWith((now) => ({ ...now, entries: [] })),
    "no declaration signs in to GitHub with gh"
  );
  // Accepted, and nobody but connect was to have it.
  assert.equal(
    await whyWith((now) => ({
      ...now,
      entries: now.entries.map(({ handover: _none, ...entry }) => entry),
    })),
    "its declaration keeps no copy"
  );
});

test("an entry that was refused does not hide one that was taken", async () => {
  const { connect, run } = await world();
  await connect();
  const token = await run(
    Effect.gen(function* behind() {
      const now = yield* Declared;
      const [entry] = now.entries;
      assert.ok(entry);
      const { handover: _none, ...judged } = entry;
      return yield* whose.pipe(
        Effect.provideService(Declared, {
          ...now,
          entries: [
            { ...judged, id: "first", index: 7, reason: "id_twice" },
            ...now.entries,
          ],
        })
      );
    })
  );
  assert.equal(token, FIRST);
});
