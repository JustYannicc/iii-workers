// What connect's page is told of a copy of an account's own that connect can't write: that it is being
// checked while connect tries in the ordinary way, and that it isn't there yet once connect's own next
// try failed too. And what the question before a removal says of an account whose copy goes by a number.
import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";

import { Effect, Exit } from "effect";
import type { Layer } from "effect";
import { TestClock } from "effect/testing";
import { implement, serve, waitFor } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { onTestFinished, test } from "vitest";

import { workersList } from "../src/callees.ts";
import { retryMissedChecks } from "../src/check-recovery.ts";
import { checksFinished, isServiceAccount } from "../src/contracts.ts";
import type { Service } from "../src/contracts.ts";
import { syncDeclared, tryMissedAgain } from "../src/declared-copies.ts";
import { Declared } from "../src/declared-entries.ts";
import { InUse } from "../src/declared-use.ts";
import { registerDeclared } from "../src/declared.ts";
import {
  checkAccountLive,
  listAccountsLive,
  removeAccountLive,
} from "../src/functions.ts";
import { linkNewKeyLive } from "../src/keys.ts";
import { accountRemovalCostsLive } from "../src/removal-asked.ts";
import { listServicesLive } from "../src/services.ts";
import { readOf } from "./declared-review-world.ts";
import { makeWorld, open } from "./harness.ts";
import { startProvider } from "./provider.ts";
import { caller } from "./refusal-fixture.ts";

type Connect = Layer.Success<ReturnType<typeof makeWorld>["layer"]>;

const provider = await startProvider();
for (const name of ["ada", "bo", "cy"]) {
  const person = { email: `${name}@example.com`, id: `u-${name}` };
  provider.keys.set(`k-${name}`, person);
  provider.keys.set(`k2-${name}`, person);
}

const notes: Service = {
  api: { base_url: provider.service.api.base_url },
  auth: { in: "header", name: "x-api-key", type: "api_key" },
  connecting: { key_from: { url: "https://notes.example.com/keys" } },
  id: "notes",
  identity: { id: "id", name: "email", path: "/api/me" },
  name: "Notes",
};

const entryOf = (description: Service, secret: string) => ({
  description,
  owner: "notes-worker",
  store_as: { readers: ["notes-worker"], secret },
});
/** The same service as one of a suite, whose services one key is for. */
const inOffice = (service: Service): Service => ({
  ...service,
  suite: { id: "notes", name: "Notes" },
});
const files = inOffice({ ...notes, id: "files", name: "Files" });
const FILES = entryOf(files, "FILES_{ACCOUNT}_TOKEN");

const NAMED = "NOTES_{ACCOUNT}_TOKEN";
const NUMBERED = "NOTES_{PLACE}_TOKEN";

/** An entry of the file, as whoever runs the engine writes it. */
interface Entry {
  readonly deliver_on_allow?: {
    readonly reader: string;
    readonly secret: string;
  };
  readonly description: Service;
  readonly owner: string;
}

interface Hook {
  onCall: ((functionId: string) => void) | undefined;
}

/** Connect with a declared service whose copies have this name. */
const world = (
  secret: string,
  others: readonly unknown[] = [],
  first: Entry = entryOf(others.length === 0 ? notes : inOffice(notes), secret)
) => {
  const called: string[] = [];
  /** What a test does as connect calls the engine. */
  const hook: Hook = { onCall: undefined };
  const made = makeWorld({}, ({ functionId }, proceed) => {
    called.push(functionId);
    hook.onCall?.(functionId);
    return proceed;
  });
  const { close, run } = open(made);
  onTestFinished(close);
  const running = serve(
    implement(workersList, () =>
      Effect.succeed({
        workers: [{ name: "notes-worker", status: "connected" }],
      })
    )
  );
  const exercise = async (
    scenario: Effect.Effect<void, unknown, Connect | IIIWorker>
  ) => {
    const exit = await run(
      registerDeclared.pipe(
        Effect.andThen(scenario),
        Effect.provideService(Declared, readOf(first, ...others)),
        Effect.provide(running)
      )
    );
    assert.ok(Exit.isSuccess(exit), String(exit));
  };
  /** How often the open pages were told since the last time. */
  const told = () => {
    const times = called.filter((id) => id === checksFinished.id).length;
    called.length = 0;
    return times;
  };
  return { called, exercise, hook, made, told };
};

const at = (name: string) => ({
  account: `${name}-example-com`,
  service: "notes",
});
const pastes = (name: string) =>
  linkNewKeyLive.handler({ key: `k-${name}`, service: "notes" });

const saidOf = (input: { readonly delivery?: boolean } = {}) =>
  listAccountsLive.handler(input).pipe(
    Effect.map(({ accounts }) =>
      Object.fromEntries(
        accounts.filter(isServiceAccount).map((row) => {
          const isLate = row.delivery_pending === true ? "late" : "there";
          return [
            row.account.slice(0, row.account.indexOf("-")),
            row.use_checking === true ? "checking" : isLate,
          ];
        })
      )
    )
  );
const said = saidOf();

test.each([
  ["name", NAMED, "NOTES_ADA_EXAMPLE_COM_TOKEN"],
  ["number", NUMBERED, "NOTES_1_TOKEN"],
])(
  "an account whose own copy, by its %s, can't be written is Checking until connect's next try failed too, and then not there until it is",
  async (_by, secret, copy) => {
    const { exercise, made, told } = world(secret);
    made.refuseWrites.add(copy);
    await exercise(
      Effect.gen(function* refused() {
        yield* Effect.exit(pastes("ada"));
        yield* pastes("bo");
        assert.equal(made.secrets.has(copy), false);
        assert.deepEqual(yield* said, { ada: "checking", bo: "there" });
        told();
        yield* syncDeclared();
        assert.deepEqual(yield* said, { ada: "late", bo: "there" });
        // An open page hears of it, once: later tries say nothing new.
        assert.equal(told(), 1);
        yield* syncDeclared();
        assert.equal(told(), 0);
        // Nobody else is told, nor who asks for no word of copies.
        const others = said.pipe(caller("connect::accounts::list", "harness"));
        assert.deepEqual(yield* others, { ada: "there", bo: "there" });
        assert.deepEqual(yield* saidOf({ delivery: false }), {
          ada: "there",
          bo: "there",
        });
        made.refuseWrites.delete(copy);
        yield* syncDeclared();
        assert.equal(made.secrets.get(copy), "k-ada");
        assert.ok(told() > 0);
        assert.deepEqual(yield* said, { ada: "there", bo: "there" });
      })
    );
  }
);

test("a copy that couldn't be written is tried again within the minute, once, and then with each round of checks", async () => {
  const { exercise, made } = world(NAMED);
  const copy = "NOTES_ADA_EXAMPLE_COM_TOKEN";
  made.refuseWrites.add(copy);
  await exercise(
    Effect.gen(function* sooner() {
      yield* TestClock.setTime(Date.parse("2026-12-01T00:00:00.000Z"));
      yield* Effect.exit(pastes("ada"));
      assert.deepEqual(yield* said, { ada: "checking" });
      yield* Effect.forkChild(retryMissedChecks);
      yield* TestClock.adjust("1 minute");
      const { missed } = yield* InUse;
      yield* waitFor("the second try", () => [...missed.values()].includes(2));
      assert.deepEqual(yield* said, { ada: "late" });
      for (let minute = 0; minute < 5; minute += 1) {
        yield* TestClock.adjust("1 minute");
        yield* Effect.promise(async () => {
          await setImmediate();
        });
      }
      assert.deepEqual([...missed.values()], [2]);
      made.refuseWrites.delete(copy);
      yield* syncDeclared();
      assert.deepEqual(yield* said, { ada: "there" });
    }).pipe(Effect.provide(TestClock.layer()))
  );
});

test("a copy nobody can try again, since its account is gone, is let go of", async () => {
  const { exercise, made } = world(NAMED);
  made.refuseWrites.add("NOTES_ADA_EXAMPLE_COM_TOKEN");
  await exercise(
    Effect.gen(function* gone() {
      yield* Effect.exit(pastes("ada"));
      const { missed } = yield* InUse;
      assert.equal(missed.size, 1);
      made.changeAccount("notes", at("ada").account, (record) => ({
        ...record,
        status: "needs_sign_in" as const,
      }));
      yield* tryMissedAgain;
      assert.equal(missed.size, 0);
    })
  );
});

test("a check the person asks for tries again to write the copy, and nobody else's does", async () => {
  const { exercise, made } = world(NAMED);
  const copy = "NOTES_ADA_EXAMPLE_COM_TOKEN";
  made.refuseWrites.add(copy);
  await exercise(
    Effect.gen(function* checked() {
      yield* Effect.exit(pastes("ada"));
      made.refuseWrites.delete(copy);
      const check = checkAccountLive.handler(at("ada"));
      yield* check.pipe(caller("connect::accounts::check", "harness"));
      assert.equal(made.secrets.has(copy), false);
      yield* check;
      assert.equal(made.secrets.get(copy), "k-ada");
      assert.deepEqual(yield* said, { ada: "there" });
    })
  );
});

test("a new key whose copy can't be written is said the same way, though the copy of the one before is there", async () => {
  const { exercise, made } = world(NAMED);
  const copy = "NOTES_ADA_EXAMPLE_COM_TOKEN";
  await exercise(
    Effect.gen(function* replaced() {
      yield* pastes("ada");
      assert.deepEqual(yield* said, { ada: "there" });
      made.refuseWrites.add(copy);
      yield* linkNewKeyLive
        .handler({ ...at("ada"), key: "k2-ada" })
        .pipe(Effect.exit);
      assert.equal(made.secrets.get(copy), "k-ada");
      assert.deepEqual(yield* said, { ada: "checking" });
      yield* syncDeclared();
      assert.deepEqual(yield* said, { ada: "late" });
    })
  );
});

test("a sign-in that was only renewed is no reason to say anything, until connect couldn't write it twice", async () => {
  const { exercise, made } = world(NAMED);
  await exercise(
    Effect.gen(function* renewed() {
      yield* pastes("ada");
      made.changeAccount("notes", at("ada").account, (record) => ({
        ...record,
        renewed_at: "2026-12-01T00:00:00.000Z",
      }));
      assert.deepEqual(yield* said, { ada: "there" });
      made.refuseWrites.add("NOTES_ADA_EXAMPLE_COM_TOKEN");
      yield* syncDeclared();
      yield* syncDeclared();
      assert.deepEqual(yield* said, { ada: "late" });
    })
  );
});

test("an account that waits for a sign-in on the page is asked for that, and nothing else is said of its copy", async () => {
  const { exercise, made } = world(NAMED);
  await exercise(
    Effect.gen(function* elsewhere() {
      yield* pastes("ada");
      yield* pastes("bo");
      made.changeAccount(
        "notes",
        at("ada").account,
        ({ begun_on_page: _page, ...record }) => ({
          ...record,
          renewed_at: "2026-12-01T00:00:00.000Z",
        })
      );
      yield* syncDeclared();
      yield* syncDeclared();
      assert.deepEqual(yield* said, { ada: "there", bo: "there" });
    })
  );
});

const TAKES_ITS_PLACE = "The next Notes account you add can take its place.";
const asked = (name: string) =>
  accountRemovalCostsLive
    .handler(at(name))
    .pipe(Effect.map(({ says }) => says));

test("before an account with a number goes, the person is told that the next one can take its place, where that is so", async () => {
  const { exercise } = world(NUMBERED);
  await exercise(
    Effect.gen(function* numbered() {
      yield* pastes("ada");
      yield* pastes("bo");
      assert.deepEqual(yield* asked("ada"), [TAKES_ITS_PLACE]);
      assert.deepEqual(yield* asked("bo"), [TAKES_ITS_PLACE]);
      const off = yield* accountRemovalCostsLive.handler({
        ...at("ada"),
        turning_off: ["notes"],
      });
      assert.deepEqual(off.says, []);
      yield* removeAccountLive.handler(at("ada"));
      yield* syncDeclared();
      // The next one gets the number that went with Ada, not Bo's.
      assert.deepEqual(yield* asked("bo"), []);
      yield* pastes("cy");
      assert.deepEqual(yield* asked("bo"), [TAKES_ITS_PLACE]);
    })
  );
});

test.each([
  ["the accounts' names", NAMED],
  ["one name", "NOTES_TEAM_TOKEN"],
])(
  "nothing is said of a place where the copies go by %s",
  async (_by, secret) => {
    const { exercise } = world(secret);
    await exercise(
      Effect.gen(function* unnumbered() {
        yield* pastes("ada");
        assert.deepEqual(yield* asked("ada"), []);
      })
    );
  }
);

const COPY = "NOTES_ADA_EXAMPLE_COM_TOKEN";
const FILES_COPY = "FILES_ADA_EXAMPLE_COM_TOKEN";

test("a key given for a suite is handed on to each of its services at once", async () => {
  const { exercise, made } = world(NAMED, [FILES]);
  await exercise(
    Effect.gen(function* both() {
      yield* pastes("ada");
      assert.equal(made.secrets.get(COPY), "k-ada");
      assert.equal(made.secrets.get(FILES_COPY), "k-ada");
      assert.deepEqual(yield* said, { ada: "there" });
    })
  );
});

test("a service the account has off counts as no try in vain", async () => {
  const { exercise, made } = world(NAMED, [FILES]);
  await exercise(
    Effect.gen(function* off() {
      yield* pastes("ada");
      made.changeAccount("notes", at("ada").account, (record) => ({
        ...record,
        on: { notes: record.on?.notes ?? "" },
        renewed_at: "2026-12-01T00:00:00.000Z",
      }));
      made.refuseWrites.add(FILES_COPY);
      yield* syncDeclared();
      yield* syncDeclared();
      const { missed } = yield* InUse;
      assert.equal(missed.size, 0);
      assert.deepEqual(yield* said, { ada: "there" });
    })
  );
});

test("a key in the way that connect may not read is said, not that it keeps trying", async () => {
  const { exercise, made } = world(NAMED);
  made.secrets.set(COPY, "theirs");
  made.forbidden.add(COPY);
  await exercise(
    Effect.gen(function* inTheWay() {
      yield* Effect.exit(pastes("ada"));
      const { services } = yield* listServicesLive.handler({});
      const row = services.find(({ id }) => id === "notes");
      assert.deepEqual(row?.declared?.kept_unreadable_accounts, [
        at("ada").account,
      ]);
    })
  );
});

test("the page is told of a copy once it is recorded, so that what it reads then says so", async () => {
  const { exercise, hook, made } = world(NAMED);
  const recorded: boolean[] = [];
  hook.onCall = (id) => {
    if (id === checksFinished.id) {
      const kept = JSON.stringify(made.records("connect.declared-copies"));
      recorded.push(kept.includes(COPY) && !kept.includes('"writing"'));
    }
  };
  await exercise(
    Effect.gen(function* told() {
      yield* pastes("ada");
      assert.deepEqual(recorded, [true]);
      yield* syncDeclared();
      // Written again as it is: no news.
      assert.deepEqual(recorded, [true]);
    })
  );
});

test("the list asks no more for many accounts than for one", async () => {
  const { called, exercise, made } = world(NAMED);
  const asks = Effect.gen(function* asking() {
    called.length = 0;
    yield* said;
    return called.length;
  });
  await exercise(
    Effect.gen(function* many() {
      yield* pastes("ada");
      const one = yield* asks;
      yield* pastes("bo");
      yield* pastes("cy");
      assert.equal(made.secrets.size > 3, true);
      assert.equal(yield* asks, one);
    })
  );
});

test("a copy that failed for the first time while others were tried again keeps its next try", async () => {
  const { exercise, made } = world(NAMED);
  await exercise(
    Effect.gen(function* during() {
      yield* pastes("bo");
      made.refuseWrites.add(COPY);
      yield* Effect.exit(pastes("ada"));
      const { missed } = yield* InUse;
      assert.deepEqual([...missed.values()], [1]);
      made.changeAccount("notes", at("bo").account, (record) => ({
        ...record,
        renewed_at: "2026-12-01T00:00:00.000Z",
      }));
      made.refuseWrites.add("NOTES_BO_EXAMPLE_COM_TOKEN");
      yield* tryMissedAgain;
      assert.deepEqual(
        [...missed.values()].toSorted((a, b) => a - b),
        [1, 2]
      );
    })
  );
});

test("after connect starts anew a copy it never wrote is Checking, and the page is told once it is there", async () => {
  const { exercise, made, told } = world(NAMED);
  made.refuseWrites.add(COPY);
  await exercise(
    Effect.gen(function* anew() {
      yield* Effect.exit(pastes("ada"));
      const { missed } = yield* InUse;
      // What it held in memory alone is gone.
      missed.clear();
      assert.deepEqual(yield* said, { ada: "checking" });
      made.refuseWrites.delete(COPY);
      told();
      yield* syncDeclared();
      assert.ok(told() > 0);
      assert.deepEqual(yield* said, { ada: "there" });
    })
  );
});

test("nothing is kept of the tries for an account that is removed", async () => {
  const { exercise, made } = world(NAMED);
  made.refuseWrites.add(COPY);
  await exercise(
    Effect.gen(function* removed() {
      yield* Effect.exit(pastes("ada"));
      yield* syncDeclared();
      const { missed } = yield* InUse;
      assert.deepEqual([...missed.values()], [2]);
      yield* removeAccountLive.handler(at("ada"));
      yield* syncDeclared();
      assert.equal(missed.size, 0);
    })
  );
});

test.each(Array.from({ length: 24 }, (_none, index) => index + 1))(
  "a try a newer key overtook counts for nothing, where it comes at step %i",
  async (step) => {
    const { exercise, hook, made } = world(NAMED);
    await exercise(
      Effect.gen(function* overtaken() {
        yield* pastes("ada");
        made.secrets.set("ANOTHER_KEY", "k2-ada");
        let calls = 0;
        hook.onCall = () => {
          calls += 1;
          if (calls === step) {
            made.changeAccount("notes", at("ada").account, (record) => ({
              ...record,
              secret: "secret://ANOTHER_KEY",
            }));
          }
        };
        yield* syncDeclared();
        const { missed } = yield* InUse;
        assert.equal(missed.size, 0);
      })
    );
  }
);

test("while another account still gets a number, nothing is promised to the next one", async () => {
  const { exercise, made } = world(NUMBERED);
  await exercise(
    Effect.gen(function* unnumbered() {
      yield* pastes("ada");
      yield* pastes("bo");
      made.lose("connect.declared-places");
      assert.deepEqual(yield* asked("ada"), []);
    })
  );
});

test("a store that can't be read for some rounds says nothing against a copy that is there", async () => {
  const { exercise, made } = world(NAMED);
  await exercise(
    Effect.gen(function* outage() {
      yield* pastes("ada");
      yield* pastes("bo");
      made.readsDown = true;
      yield* syncDeclared();
      yield* syncDeclared();
      const { missed } = yield* InUse;
      assert.deepEqual([...missed.values()], [2, 2]);
      assert.deepEqual(yield* said, { ada: "there", bo: "there" });
      made.readsDown = false;
      yield* syncDeclared();
      assert.deepEqual(yield* said, { ada: "there", bo: "there" });
    })
  );
});

test("a key given for a suite goes to its other services too where its own copy can't be written", async () => {
  const { exercise, made } = world(NAMED, [FILES]);
  made.refuseWrites.add(COPY);
  await exercise(
    Effect.gen(function* others() {
      const paste = yield* Effect.exit(pastes("ada"));
      assert.ok(Exit.isFailure(paste));
      assert.equal(made.secrets.get(FILES_COPY), "k-ada");
    })
  );
});

test("and where its own copy waits for the person's Allow", async () => {
  const { exercise, made } = world(NAMED, [FILES], {
    deliver_on_allow: { reader: "notes-worker", secret: NAMED },
    description: inOffice(notes),
    owner: "notes-worker",
  });
  await exercise(
    Effect.gen(function* allowed() {
      yield* pastes("ada");
      assert.equal(made.secrets.has(COPY), false);
      assert.equal(made.secrets.get(FILES_COPY), "k-ada");
    })
  );
});

test.each([
  ["first", COPY, FILES_COPY],
  ["last", FILES_COPY, COPY],
])(
  "of two copies the one connect tried twice counts, where it comes %s",
  async (_where, late, waits) => {
    const { exercise, made } = world(NAMED, [FILES]);
    made.refuseWrites.add(late);
    made.refuseWrites.add(waits);
    await exercise(
      Effect.gen(function* two() {
        yield* Effect.exit(pastes("ada"));
        const { missed } = yield* InUse;
        for (const key of missed.keys()) {
          missed.set(
            key,
            key.startsWith(late === COPY ? "notes " : "files ") ? 2 : 1
          );
        }
        assert.deepEqual(
          [...missed.values()].toSorted((a, b) => a - b),
          [1, 2]
        );
        assert.deepEqual(yield* said, { ada: "late" });
      })
    );
  }
);
