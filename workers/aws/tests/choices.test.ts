// A person's choices belong to the account connect knows by its own id: a rename keeps them, and
// whoever has the name next starts with none of them.
import assert from "node:assert/strict";

import { Effect, Schema } from "effect";
import type { Result } from "effect";
import { TestClock } from "effect/testing";
import { call } from "iii-effect";
import { test } from "vitest";

import { checkAccounts } from "../src/check-contract.ts";
import { SCOPE } from "../src/choices.ts";
import {
  ConnectNotReady,
  getTasks,
  listAccounts,
  refreshAccounts,
  ServiceUnavailable,
  setDefault,
  setProduction,
  SignInRequired,
} from "../src/contracts.ts";
import { standIn, WORK_ID } from "./stand-in.ts";
import type { FakeSignIn } from "./stand-in.ts";

const SANDBOX = "123456789012";
const OTHER: FakeSignIn = {
  connectedAt: "2026-03-01T00:00:00.000Z",
  id: "7d9e2f34-1111-4222-8333-944455556666",
  name: "work",
};

type World = ReturnType<typeof standIn>;

/** Mark the sandbox as production and make it the default, as the person does on the page. */
const chooseIn = async ({ run }: World, account: string) => {
  const marked = await run(
    call(setProduction, { account, aws_account_id: SANDBOX, production: true })
  );
  assert.ok(marked._tag === "Success", JSON.stringify(marked));
  const chosen = await run(
    call(setDefault, { account, aws_account: SANDBOX, role: "Admin" })
  );
  assert.ok(chosen._tag === "Success", JSON.stringify(chosen));
};

/** The sandbox's mark and the default, as a sign-in sees them. */
const seenBy = async ({ run }: World, account: string) => {
  const listed = await run(call(listAccounts, { account }));
  assert.ok(listed._tag === "Success", JSON.stringify(listed));
  return {
    default: listed.success.default,
    production: listed.success.accounts.find(
      (each) => each.account_id === SANDBOX
    )?.production,
  };
};

const productionFor = async (world: World, account: string) => {
  const { production } = await seenBy(world, account);
  return production;
};

const rename = ({ fake }: World, from: string, to: string) => {
  fake.signIns = fake.signIns.map((each) =>
    each.name === from ? { ...each, name: to } : each
  );
};

const CHOSEN = {
  default: { account_id: SANDBOX, role: "Admin" },
  production: true,
};
const NOTHING_CHOSEN = { default: null, production: false };

test("a renamed sign-in keeps its production marks and default", async () => {
  const world = standIn();
  await chooseIn(world, "work");
  rename(world, "work", "home");
  assert.deepEqual(await seenBy(world, "home"), CHOSEN);
});

test("a sign-in that takes a renamed one's old name gets none of its choices, and costs it none", async () => {
  const world = standIn();
  await chooseIn(world, "work");
  rename(world, "work", "home");
  world.fake.signIns.push({ ...OTHER });
  assert.deepEqual(await seenBy(world, "work"), NOTHING_CHOSEN);
  assert.deepEqual(await seenBy(world, "home"), CHOSEN);
});

test("a sign-in that takes the name in the same instant and at the same portal inherits nothing", async () => {
  const world = standIn();
  await chooseIn(world, "work");
  const [first] = world.fake.signIns;
  assert.ok(first !== undefined);
  rename(world, "work", "home");
  world.fake.signIns.push({ ...OTHER, connectedAt: first.connectedAt });
  assert.deepEqual(await seenBy(world, "work"), NOTHING_CHOSEN);
});

// What an earlier version left: one entry per sign-in, under its name.

const OWN = `account/${WORK_ID}`;
const NAMED = "choices/work";
const WORK_IDENTITY = "1 2026-01-01T00:00:00.000Z";

/** Every field an earlier version read of its entry; it read past any other. */
const Entry = Schema.Struct({
  accounts: Schema.Array(Schema.Unknown),
  default: Schema.optionalKey(Schema.Unknown),
  identity: Schema.optionalKey(Schema.String),
  marks: Schema.Record(Schema.String, Schema.Boolean),
  refreshed_at: Schema.optionalKey(Schema.String),
});
const Stored = Schema.Struct({ value: Schema.NullOr(Schema.String) });

const textAt = ({ state }: World, key: string) =>
  Schema.decodeUnknownSync(Stored)(state("state::get", { key, scope: SCOPE }))
    .value;

const entryAt = (world: World, key: string) =>
  Schema.decodeUnknownSync(Schema.fromJsonString(Entry))(textAt(world, key));

/** The entry as an earlier version writes it, marking the sandbox and making it the default. */
const earlierEntry = (change: Partial<typeof Entry.Type> = {}) =>
  JSON.stringify({
    accounts: [
      {
        account_id: SANDBOX,
        account_name: "Sandbox",
        roles: ["ReadOnly", "Admin"],
      },
      {
        account_id: "111122223333",
        account_name: "shop-prod",
        roles: ["ReadOnly"],
      },
    ],
    changed_at: "2026-01-02T00:00:00.000Z",
    default: CHOSEN.default,
    identity: WORK_IDENTITY,
    marks: { [SANDBOX]: true },
    refreshed_at: "2026-01-02T00:00:00.000Z",
    ...change,
  });

const put = ({ state }: World, key: string, value: string) => {
  state("state::set", { key, scope: SCOPE, value });
};

/** What listing, refreshing and unmarking answer, all asked at once. */
const eachCall = async ({ run }: World) =>
  await Promise.all([
    run(call(listAccounts, {})),
    run(call(refreshAccounts, {})),
    run(call(setProduction, { aws_account_id: SANDBOX, production: false })),
  ]);

test("choices an earlier version saved under the name go to the account that has it, once", async () => {
  const world = standIn();
  put(world, NAMED, earlierEntry());
  assert.deepEqual(await seenBy(world, "work"), CHOSEN);
  // From the entry, not the portal; a change since is not undone by reading the old entry again.
  assert.equal(world.sent.length, 0);
  const unmarked = await world.run(
    call(setProduction, { aws_account_id: SANDBOX, production: false })
  );
  assert.ok(unmarked._tag === "Success");
  assert.equal(await productionFor(world, "work"), false);
  rename(world, "work", "home");
  assert.deepEqual(await seenBy(world, "home"), {
    ...CHOSEN,
    production: false,
  });
});

test("a refresh as the first call after the update keeps the earlier version's choices", async () => {
  const world = standIn();
  put(world, NAMED, earlierEntry());
  const refreshed = await world.run(call(refreshAccounts, {}));
  assert.ok(refreshed._tag === "Success");
  assert.deepEqual(await seenBy(world, "work"), CHOSEN);
});

test("an account renamed before the update: its old entry goes to nobody and is left as it is", async () => {
  const world = standIn();
  const old = earlierEntry();
  put(world, NAMED, old);
  rename(world, "work", "home");
  world.fake.signIns.push({ ...OTHER });
  assert.deepEqual(await seenBy(world, "home"), NOTHING_CHOSEN);
  assert.deepEqual(await seenBy(world, "work"), NOTHING_CHOSEN);
  assert.equal(textAt(world, NAMED), old);
});

test("an account renamed before the update gets its choices once it is called by the old name again", async () => {
  const world = standIn();
  put(world, NAMED, earlierEntry());
  rename(world, "work", "home");
  assert.deepEqual(await seenBy(world, "home"), NOTHING_CHOSEN);
  rename(world, "home", "work");
  assert.equal(await productionFor(world, "work"), true);
  rename(world, "work", "home");
  assert.equal(await productionFor(world, "home"), true);
});

test("an entry already taken over goes to no other account, even one alike in portal and time", async () => {
  const world = standIn();
  put(world, NAMED, earlierEntry());
  assert.deepEqual(await seenBy(world, "work"), CHOSEN);
  rename(world, "work", "home");
  world.fake.signIns.push({
    ...OTHER,
    connectedAt: "2026-01-01T00:00:00.000Z",
  });
  assert.deepEqual(await seenBy(world, "work"), NOTHING_CHOSEN);
  assert.deepEqual(await seenBy(world, "home"), CHOSEN);
});

test("another process takes the choices over and changes them in between: its change stays", async () => {
  const world = standIn();
  put(world, NAMED, earlierEntry());
  let raced = false;
  world.fake.stateFails = (functionId, key) => {
    // Between this process's read of the account's key and its write.
    if (functionId === "state::compare-and-set" && key === OWN && !raced) {
      raced = true;
      put(
        world,
        OWN,
        earlierEntry({
          default: { account_id: "111122223333", role: "ReadOnly" },
          marks: { "111122223333": true, [SANDBOX]: true },
        })
      );
    }
    return false;
  };
  assert.deepEqual(await seenBy(world, "work"), {
    default: { account_id: "111122223333", role: "ReadOnly" },
    production: true,
  });
  assert.ok(raced);
  assert.deepEqual(entryAt(world, OWN).marks, {
    "111122223333": true,
    [SANDBOX]: true,
  });
});

test("many first calls at once after the update all see the choices, and a mark made among them stays", async () => {
  const world = standIn();
  put(world, NAMED, earlierEntry());
  const [marked, ...seen] = await Promise.all([
    world.run(
      call(setProduction, { aws_account_id: "111122223333", production: true })
    ),
    ...Array.from({ length: 8 }, async () => await seenBy(world, "work")),
  ]);
  assert.ok(marked._tag === "Success");
  assert.deepEqual(
    seen,
    seen.map(() => CHOSEN)
  );
  assert.deepEqual(entryAt(world, OWN).marks, {
    "111122223333": true,
    [SANDBOX]: true,
  });
});

test.each([
  ["reading the account's entry", "state::get", OWN],
  ["reading the earlier version's entry", "state::get", NAMED],
  ["writing the account's entry", "state::compare-and-set", OWN],
  ["marking the earlier entry", "state::compare-and-set", NAMED],
])(
  "a store that does not answer is a refusal, never no choices: %s",
  async (_step, functionId, key) => {
    const world = standIn();
    put(world, NAMED, earlierEntry());
    world.fake.stateFails = (id, at) => id === functionId && at === key;
    for (const refused of await eachCall(world)) {
      assert.ok(
        refused._tag === "Failure" &&
          refused.failure instanceof ServiceUnavailable,
        JSON.stringify(refused)
      );
    }
    // Back again: nothing was lost or half done.
    world.fake.stateFails = () => false;
    assert.deepEqual(await seenBy(world, "work"), CHOSEN);
  }
);

test("a sign-in removed and connected again under its name starts over", async () => {
  const world = standIn();
  put(world, NAMED, earlierEntry());
  assert.deepEqual(await seenBy(world, "work"), CHOSEN);
  world.fake.signIns = [{ ...OTHER }];
  assert.deepEqual(await seenBy(world, "work"), NOTHING_CHOSEN);
});

test("a connect that gives no account id is refused, with every entry left as it is", async () => {
  const world = standIn();
  const old = earlierEntry();
  put(world, NAMED, old);
  world.fake.signIns = [
    { connectedAt: "2026-01-01T00:00:00.000Z", id: undefined, name: "work" },
  ];
  for (const refused of await eachCall(world)) {
    assert.ok(
      refused._tag === "Failure" && refused.failure instanceof ConnectNotReady,
      JSON.stringify(refused)
    );
    assert.match(refused.failure.message, /needs a newer connect/u);
  }
  assert.equal(textAt(world, NAMED), old);
  assert.equal(textAt(world, OWN), null);
});

test("an earlier version put back finds its entry as it was; what it marks then joins the rest after the next update", async () => {
  const world = standIn();
  put(world, NAMED, earlierEntry());
  await seenBy(world, "work");
  const left = entryAt(world, NAMED);
  assert.deepEqual(left, {
    accounts: left.accounts,
    default: CHOSEN.default,
    identity: WORK_IDENTITY,
    marks: { [SANDBOX]: true },
    refreshed_at: "2026-01-02T00:00:00.000Z",
  });
  // Marked here, then the earlier version runs, unmarks one account and marks another.
  const marked = await world.run(
    call(setProduction, { aws_account_id: "111122223333", production: false })
  );
  assert.ok(marked._tag === "Success");
  put(
    world,
    NAMED,
    earlierEntry({ marks: { "111122223333": true, [SANDBOX]: false } })
  );
  // Where the two differ, the account is production.
  const listed = await world.run(call(listAccounts, {}));
  assert.ok(listed._tag === "Success");
  assert.deepEqual(
    listed.success.accounts.map((each) => each.production),
    [true, true]
  );
  // Joined once: unmarking it now holds.
  await world.run(
    call(setProduction, { aws_account_id: SANDBOX, production: false })
  );
  assert.equal(await productionFor(world, "work"), false);
});

test("the scheduled check follows a renamed sign-in, takes over earlier entries, and tells changes under the new name", async () => {
  const world = standIn();
  put(world, NAMED, earlierEntry());
  await world.run(call(checkAccounts, {}));
  // Read long ago, so read again now; the marks stay.
  assert.ok(world.sent.length > 0);
  assert.deepEqual(entryAt(world, OWN).marks, { [SANDBOX]: true });
  world.fake.accounts = [
    { id: SANDBOX, name: "Sandbox", roles: ["ReadOnly", "Admin"] },
  ];
  world.fake.raiseFails = 1;
  await world.run(call(refreshAccounts, {}));
  assert.deepEqual(world.raised, []);
  rename(world, "work", "home");
  put(
    world,
    OWN,
    JSON.stringify({
      ...JSON.parse(textAt(world, OWN) ?? ""),
      refreshed_at: "2026-01-02T00:00:00.000Z",
    })
  );
  await world.run(call(checkAccounts, {}));
  assert.deepEqual(world.raised, [
    {
      accounts_added: [],
      accounts_removed: ["111122223333"],
      roles: [],
      sign_in: "home",
    },
  ]);
  assert.deepEqual(await seenBy(world, "home"), CHOSEN);
});

test("the scheduled check asks AWS nothing for a sign-in that was never listed", async () => {
  const world = standIn();
  await world.run(call(checkAccounts, {}));
  assert.equal(world.sent.length, 0);
  assert.equal(textAt(world, OWN), null);
});

test("a call takes over the choices of a sign-in that has expired, so a rename before signing in again keeps them", async () => {
  const world = standIn({ needsSignIn: true });
  put(world, NAMED, earlierEntry());
  const result = await world.run(call(listAccounts, {}));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof SignInRequired
  );
  rename(world, "work", "home");
  world.fake.needsSignIn = false;
  assert.deepEqual(await seenBy(world, "home"), CHOSEN);
});

test("so does the scheduled check, asking AWS nothing", async () => {
  const world = standIn({ needsSignIn: true });
  put(world, NAMED, earlierEntry());
  await world.run(call(checkAccounts, {}));
  assert.equal(world.sent.length, 0);
  rename(world, "work", "home");
  world.fake.needsSignIn = false;
  assert.deepEqual(await seenBy(world, "home"), CHOSEN);
});

test("an expired sign-in still says to sign in when its earlier choices cannot be taken over yet", async () => {
  const world = standIn({ needsSignIn: true, stateFails: () => true });
  const old = earlierEntry();
  put(world, NAMED, old);
  const result = await world.run(call(listAccounts, {}));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof SignInRequired
  );
  assert.equal(textAt(world, NAMED), old);
});

test.each([
  ["before this one reads the account's entry", "state::get"],
  ["before this one writes it", "state::compare-and-set"],
])(
  "an account unmarked right after another process took the choices over stays unmarked: %s",
  async (_when, at) => {
    const world = standIn();
    put(world, NAMED, earlierEntry());
    let raced = false;
    world.fake.stateFails = (functionId, key) => {
      if (functionId === at && key === OWN && !raced) {
        raced = true;
        // The other process: took the entry over, marked it, and the person unmarked the sandbox.
        put(world, OWN, earlierEntry({ marks: { [SANDBOX]: false } }));
        put(
          world,
          NAMED,
          JSON.stringify({ ...JSON.parse(earlierEntry()), taken_over: true })
        );
      }
      return false;
    };
    assert.equal(await productionFor(world, "work"), false);
    assert.ok(raced);
  }
);

/** While AWS is asked for `path`, the sign-in is renamed and another takes its name. */
const swapNamesDuring = (world: World, path: string) => {
  let swapped = false;
  world.fake.whenAsked = (sent) => {
    if (sent.path === path && !swapped) {
      swapped = true;
      rename(world, "work", "home");
      world.fake.signIns.push({
        ...OTHER,
        accounts: [{ id: SANDBOX, name: "Sandbox", roles: ["ReadOnly"] }],
      });
    }
  };
};

/** What another sign-in answered, having taken the name meanwhile, is not saved as this one's. */
const savedNothing = async (
  world: World,
  path: string,
  ask: () => Promise<Result.Result<unknown, unknown>>
) => {
  await chooseIn(world, "work");
  const before = textAt(world, OWN);
  swapNamesDuring(world, path);
  const result = await ask();
  assert.equal(textAt(world, OWN), before);
  assert.deepEqual(world.raised, []);
  assert.ok(
    result._tag === "Failure" && result.failure instanceof ServiceUnavailable,
    JSON.stringify(result)
  );
  assert.match(result.failure.message, /renamed/u);
  assert.deepEqual(await seenBy(world, "home"), CHOSEN);
};

test("a refresh another sign-in answers, having taken the name meanwhile, saves and tells nothing", async () => {
  const world = standIn();
  await savedNothing(
    world,
    "/assignment/accounts",
    async () => await world.run(call(refreshAccounts, { account: "work" }))
  );
});

test("a call whose roles another sign-in answers, having taken the name meanwhile, saves and tells nothing", async () => {
  const world = standIn();
  const asked = call(getTasks, {
    account: "work",
    arguments: {},
    aws_account: SANDBOX,
    role: "ReadOnly",
  });
  await savedNothing(
    world,
    "/assignment/roles",
    async () => await world.run(asked)
  );
});

test("an ordinary call asks connect for the sign-in once, a refresh twice", async () => {
  const world = standIn();
  await seenBy(world, "work");
  world.fake.lookups = 0;
  await seenBy(world, "work");
  assert.equal(world.fake.lookups, 1);
  await world.run(call(refreshAccounts, {}));
  assert.equal(world.fake.lookups, 3);
});

/** Until the earlier entry is marked as taken over, which only the worker's start does here. */
const takenOver = (world: World) =>
  Effect.yieldNow.pipe(
    Effect.repeat({
      until: () => (textAt(world, NAMED) ?? "").includes('"taken_over":true'),
    })
  );

test.each([
  ["connected", false],
  ["expired", true],
])(
  "starting takes over the choices of a sign-in nobody asks about: %s",
  async (_status, needsSignIn) => {
    const world = standIn({ needsSignIn }, { starts: true });
    put(world, NAMED, earlierEntry());
    await world.run(takenOver(world));
    assert.equal(world.sent.length, 0);
    rename(world, "work", "home");
    world.fake.needsSignIn = false;
    assert.deepEqual(await seenBy(world, "home"), CHOSEN);
  }
);

test("starting takes over every other sign-in's choices when one's cannot be read", async () => {
  const world = standIn({}, { starts: true });
  world.fake.signIns.unshift({ ...OTHER, name: "broken" });
  put(world, "choices/broken", "{not json");
  put(world, NAMED, earlierEntry());
  await world.run(takenOver(world));
  assert.deepEqual(entryAt(world, OWN).marks, { [SANDBOX]: true });
  assert.equal(textAt(world, "choices/broken"), "{not json");
});

test("starting tries again five seconds later when state did not answer", async () => {
  const world = standIn({ needsSignIn: true }, { starts: true });
  put(world, NAMED, earlierEntry());
  let refused = 0;
  let away = true;
  world.fake.stateFails = (_functionId, key) => {
    refused += away && key === OWN ? 1 : 0;
    return away && key === OWN;
  };
  const refusedOnce = Effect.yieldNow.pipe(
    Effect.repeat({ until: () => refused > 0 })
  );
  await world.run(
    Effect.gen(function* comesBack() {
      yield* refusedOnce;
      away = false;
      yield* TestClock.adjust("5 seconds");
      yield* takenOver(world);
    })
  );
  assert.deepEqual(entryAt(world, OWN).marks, { [SANDBOX]: true });
});

test("what an expired sign-in's call could not take over, the next check does", async () => {
  const world = standIn({ needsSignIn: true, stateFails: () => true });
  put(world, NAMED, earlierEntry());
  await world.run(call(listAccounts, {}));
  assert.equal(textAt(world, OWN), null);
  world.fake.stateFails = () => false;
  await world.run(call(checkAccounts, {}));
  assert.deepEqual(entryAt(world, OWN).marks, { [SANDBOX]: true });
});
