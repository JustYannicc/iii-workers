// How often a status asks 1Password, whoever asks it and however often.
import assert from "node:assert/strict";

import { Effect, Layer } from "effect";
import { call, serve, testLayer } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { onTestFinished, test, vi } from "vitest";

import manifest from "../package.json" with { type: "json" };
import {
  FRESH_AT_MOST_EVERY_MS,
  getLive,
  statusLive,
  VAULT_REMEMBERED_MS,
  VAULT_RENEWED_MS,
} from "../src/backend.ts";
import { Callers } from "../src/callers.ts";
import { get, status } from "../src/contracts.ts";
import { TAG } from "../src/item.ts";
import {
  LOOK_EVERY_MS,
  LOOKS_AT_ONCE,
  NEW_VAULTS,
  nextLookAt,
  takeLook,
} from "../src/looks.ts";
import { settings } from "../src/settings.ts";
import { OnePassword, storeOver } from "../src/store.ts";
import type { ItemStore, Port } from "../src/store.ts";

const hour = 60 * 60_000;
const unused = async () => await Promise.reject(new Error("never asked for"));

interface World {
  readonly listed: () => number;
  /** From now on 1Password answers with this failure, or well again. */
  readonly fails: (message?: string) => void;
  readonly pass: (ms: number) => void;
  readonly token: (tag: string) => void;
  readonly vault: (name: string) => void;
}

/** 1Password, which counts how often the vaults are listed, and a clock only the test moves. */
const exercise = async (
  body: (world: World) => Effect.Effect<void, unknown, IIIWorker | OnePassword>,
  reached: Pick<ItemStore, "through"> = {}
) => {
  vi.useFakeTimers({ now: 0, toFake: ["Date"] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  let listed = 0;
  let failure: string | undefined;
  let tag = "first";
  const wanted = {
    copy_keys: false,
    logins_vault: "",
    offer_keys: false,
    vault: "Secrets",
  };
  const answers = async <A>(value: A) =>
    await (failure === undefined
      ? Promise.resolve(value)
      : Promise.reject(new Error(failure)));
  const port: Port = {
    create: unused,
    items: unused,
    read: async () => await answers({ tags: [TAG], value: "made-up" }),
    remove: unused,
    vaults: async () => {
      listed += 1;
      return await answers([{ id: "v1", title: wanted.vault }]);
    },
  };
  const worker = serve(statusLive, getLive).pipe(
    Layer.provide(
      Layer.mergeAll(
        settings.of(wanted),
        Layer.succeed(Callers, { isWorker: () => Effect.succeed(true) })
      )
    ),
    Layer.provideMerge(
      Layer.sync(OnePassword, () => ({
        ...storeOver(
          async () => await Promise.resolve(port),
          undefined,
          undefined,
          undefined,
          () => Date.now()
        ),
        ...reached,
        tokenTag: () => tag,
      }))
    ),
    Layer.provideMerge(testLayer({ name: manifest.name }))
  );
  await Effect.runPromise(
    body({
      fails: (message) => {
        failure = message;
      },
      listed: () => listed,
      pass: (ms) => {
        vi.setSystemTime(Date.now() + ms);
      },
      token: (next) => {
        tag = next;
      },
      vault: (name) => {
        wanted.vault = name;
      },
    }).pipe(Effect.provide(worker))
  );
};

const at = (ms: number) => new Date(ms).toISOString();
const fresh = call(status, { fresh: true });
const plain = call(status, {});
const readSecret = call(get, { name: "A", reference: "v1/i1" });

/** Asks fresh, as often as that really asks, until every look at once is used. */
const useAll = ({ listed, pass }: World) =>
  Effect.gen(function* askOften() {
    const before = listed();
    for (let nth = 0; nth < LOOKS_AT_ONCE; nth += 1) {
      const { next_check_at } = yield* fresh;
      assert.equal(next_check_at, undefined);
      pass(FRESH_AT_MOST_EVERY_MS);
    }
    assert.equal(listed(), before + LOOKS_AT_ONCE);
  });

test("a status asks 1Password twenty times at once, then every five minutes, and says so", async () => {
  await exercise((world) =>
    Effect.gen(function* tooOften() {
      const { fails, listed, pass } = world;
      yield* useAll(world);
      const last = (LOOKS_AT_ONCE - 1) * FRESH_AT_MOST_EVERY_MS;
      fails("error sending request");
      // Looks came back meanwhile: one for every five minutes since the first.
      const spare = Math.floor(
        (LOOKS_AT_ONCE * FRESH_AT_MOST_EVERY_MS) / LOOK_EVERY_MS
      );
      assert.equal(spare, 2);
      const told = [];
      for (let nth = 0; nth < 4; nth += 1) {
        told.push(yield* fresh);
        pass(FRESH_AT_MOST_EVERY_MS);
      }
      const [first, second, third, fourth] = told;
      assert.equal(listed(), LOOKS_AT_ONCE + spare);
      assert.equal(first?.reason, "unreachable");
      assert.equal(second?.next_check_at, undefined);
      assert.deepEqual(third, {
        checked_at: at(last + 2 * FRESH_AT_MOST_EVERY_MS),
        next_check_at: at(3 * LOOK_EVERY_MS),
        reachable: false,
        reason: "unreachable",
        token: true,
        vault: true,
      });
      assert.equal(fourth?.checked_at, third.checked_at);
    })
  );
});

test("a day of asking costs no more than three hundred and eight looks", async () => {
  await exercise(({ fails, listed, pass }) =>
    Effect.gen(function* wholeDay() {
      fails("error sending request");
      for (let passed = 0; passed < 24 * hour; passed += 15_000) {
        yield* passed % 30_000 === 0 ? fresh : plain;
        pass(15_000);
      }
      assert.equal(listed(), LOOKS_AT_ONCE + 24 * 12 - 1);
    })
  );
});

test("while all is well, a status asked every fifteen seconds never runs out", async () => {
  await exercise(({ listed, pass }) =>
    Effect.gen(function* quiet() {
      for (let passed = 0; passed < 6 * hour; passed += 15_000) {
        const { next_check_at, reason } = yield* plain;
        assert.equal(reason, "ok");
        assert.equal(next_check_at, undefined);
        pass(15_000);
      }
      const every = VAULT_REMEMBERED_MS - VAULT_RENEWED_MS;
      assert.equal(listed(), (6 * hour) / every);
    })
  );
});

test("a remembered vault is not looked up again beside a status that has no look left", async () => {
  await exercise((world) =>
    Effect.gen(function* beside() {
      const { listed, pass } = world;
      yield* useAll(world);
      yield* fresh;
      pass(FRESH_AT_MOST_EVERY_MS);
      yield* fresh;
      // Used up, and every look that comes back goes to somebody asking fresh.
      const before = listed();
      pass(4 * 60_000);
      assert.equal((yield* plain).reason, "ok");
      assert.equal(listed(), before);
    })
  );
});

test("a secret that is read is no look, waits for none, and says that 1Password is back", async () => {
  await exercise((world) =>
    Effect.gen(function* back() {
      const { fails, listed, pass } = world;
      fails("error sending request");
      yield* useAll(world);
      yield* fresh;
      pass(FRESH_AT_MOST_EVERY_MS);
      yield* fresh;
      pass(FRESH_AT_MOST_EVERY_MS);
      assert.equal((yield* plain).reason, "unreachable");
      const before = listed();
      fails();
      pass(1000);
      const read = Date.now();
      assert.deepEqual(yield* readSecret, { value: "made-up" });
      assert.equal(listed(), before + 1);
      assert.equal((yield* plain).reason, "ok");
      const said = yield* fresh;
      assert.equal(said.reason, "ok");
      assert.equal(said.checked_at, at(read));
      assert.notEqual(said.next_check_at, undefined);
      assert.equal(listed(), before + 1);
    })
  );
});

test("a token refused on a read is said without a look", async () => {
  await exercise((world) =>
    Effect.gen(function* refused() {
      const { fails, listed, pass } = world;
      yield* useAll(world);
      yield* fresh;
      pass(FRESH_AT_MOST_EVERY_MS);
      yield* fresh;
      pass(FRESH_AT_MOST_EVERY_MS);
      fails("invalid service account token");
      yield* readSecret;
      const before = listed();
      for (const ask of [fresh, plain]) {
        const { next_check_at, reason } = yield* ask;
        assert.equal(reason, "auth_failed");
        assert.notEqual(next_check_at, undefined);
      }
      assert.equal(listed(), before);
    })
  );
});

test("a new token or another vault is asked about at once, and fills nothing up", async () => {
  await exercise((world) =>
    Effect.gen(function* changed() {
      const { fails, listed, token, vault } = world;
      fails("invalid service account token");
      yield* useAll(world);
      yield* fresh;
      world.pass(FRESH_AT_MOST_EVERY_MS);
      yield* fresh;
      fails();
      for (const change of [
        () => {
          token("second");
        },
        () => {
          vault("Others");
        },
      ]) {
        const before = listed();
        change();
        const said = yield* fresh;
        assert.equal(said.reason, "ok");
        assert.equal(said.next_check_at, undefined);
        world.pass(FRESH_AT_MOST_EVERY_MS);
        assert.notEqual((yield* fresh).next_check_at, undefined);
        assert.equal(listed(), before + 1);
      }
    })
  );
});

test("one vault setting after the other does not ask without end, nor repeats what was said of another", async () => {
  await exercise(({ listed, vault }) =>
    Effect.gen(function* manyNames() {
      const names = LOOKS_AT_ONCE + NEW_VAULTS + 5;
      const told = [];
      for (let nth = 0; nth < names; nth += 1) {
        vault(`Vault ${nth}`);
        told.push(yield* fresh);
      }
      assert.ok(listed() <= LOOKS_AT_ONCE + NEW_VAULTS);
      const last = told.at(-1);
      assert.equal(last?.reason, "unreachable");
      assert.equal(last.checked_at, undefined);
      assert.notEqual(last.next_check_at, undefined);
    })
  );
});

test("a clock that is set back does not keep the next look away", async () => {
  await exercise(({ pass }) =>
    Effect.gen(function* setBack() {
      const store = yield* OnePassword;
      pass(48 * hour);
      for (let nth = 0; nth < LOOKS_AT_ONCE; nth += 1) {
        assert.equal(takeLook(store, "Secrets"), true);
      }
      assert.equal(takeLook(store, "Secrets"), false);
      pass(-24 * hour);
      assert.equal(takeLook(store, "Secrets"), false);
      assert.equal(nextLookAt(store), Date.now() + LOOK_EVERY_MS);
      pass(LOOK_EVERY_MS);
      assert.equal(takeLook(store, "Secrets"), true);
      assert.equal(takeLook(store, "Secrets"), false);
    })
  );
});

test("through a Connect server every fresh status still asks", async () => {
  await exercise(
    ({ listed }) =>
      Effect.gen(function* free() {
        for (let nth = 0; nth < 3 * LOOKS_AT_ONCE; nth += 1) {
          assert.equal((yield* fresh).next_check_at, undefined);
        }
        assert.equal(listed(), 3 * LOOKS_AT_ONCE);
      }),
    { through: "connect_server" }
  );
});
