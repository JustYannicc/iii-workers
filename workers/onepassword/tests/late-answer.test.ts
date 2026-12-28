// An answer of 1Password that arrives long after it was asked for: what the worker says after it.
import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";

import { RateLimitExceededError } from "@1password/sdk";
import { Effect, Fiber, Layer } from "effect";
import { TestClock } from "effect/testing";
import { call, serve, testLayer, waitFor } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { onTestFinished, test, vi } from "vitest";

import manifest from "../package.json" with { type: "json" };
import {
  FRESH_AT_MOST_EVERY_MS,
  refusal,
  STATUS_CACHE_MS,
  STATUS_WAIT_MS,
  statusLive,
  VAULT_REMEMBERED_MS,
  VAULT_RENEWED_MS,
  vaultNamed,
} from "../src/backend.ts";
import { callersLayer } from "../src/callers.ts";
import { status } from "../src/contracts.ts";
import { settings } from "../src/settings.ts";
import { OnePassword, storeOver } from "../src/store.ts";
import type { ItemStore, Port, Vault } from "../src/store.ts";

const second = 1000;
const minute = 60 * second;
const secrets: readonly Vault[] = [{ id: "v1", title: "Secrets" }];
const unused = async () => await Promise.reject(new Error("never asked for"));

/** 1Password, whose every answer the test gives itself, and a clock that only it moves. */
const exercise = async (
  body: (
    asked: readonly PromiseWithResolvers<readonly Vault[]>[],
    pass: (ms: number) => void
  ) => Effect.Effect<void, unknown, IIIWorker | OnePassword>,
  reached: Pick<ItemStore, "through"> = {},
  signIn: Promise<unknown> = Promise.resolve()
) => {
  vi.useFakeTimers({ now: 0, toFake: ["Date"] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const asked: PromiseWithResolvers<readonly Vault[]>[] = [];
  const port: Port = {
    create: unused,
    items: unused,
    read: unused,
    remove: unused,
    vaults: async () => {
      const answer = Promise.withResolvers<readonly Vault[]>();
      asked.push(answer);
      return await answer.promise;
    },
  };
  const worker = serve(statusLive).pipe(
    Layer.provide(
      Layer.mergeAll(
        settings.of({
          copy_keys: false,
          logins_vault: "",
          offer_keys: false,
          vault: "Secrets",
        }),
        callersLayer
      )
    ),
    Layer.provideMerge(
      Layer.sync(OnePassword, () => ({
        ...storeOver(
          async () => {
            await signIn;
            return port;
          },
          undefined,
          undefined,
          undefined,
          () => Date.now()
        ),
        ...reached,
      }))
    ),
    Layer.provideMerge(testLayer({ name: manifest.name }))
  );
  await Effect.runPromise(
    body(asked, (ms) => {
      vi.setSystemTime(Date.now() + ms);
    }).pipe(Effect.provide(worker.pipe(Layer.provideMerge(TestClock.layer()))))
  );
};

type Asked = Parameters<Parameters<typeof exercise>[0]>[0];

/** Runs `work`, which has to reach 1Password. `says` is what it comes to once that answered. */
const reaches = <A, E, R>(asked: Asked, work: Effect.Effect<A, E, R>) =>
  Effect.gen(function* reachStore() {
    const before = asked.length;
    const saying = yield* Effect.forkChild(work, { startImmediately: true });
    yield* waitFor("a request", () => asked.length === before + 1);
    const request = asked[before];
    assert.ok(request);
    return {
      answered: () => saying.pollUnsafe() !== undefined,
      request,
      says: Fiber.join(saying),
    };
  });

interface How {
  readonly fresh?: boolean;
}
const reasonNow = (how: How) =>
  call(status, how).pipe(Effect.map(({ reason }) => reason));
const asks = (asked: Asked, how: How = {}) => reaches(asked, reasonNow(how));

/** What other calls do too: look the vault up, unless it is remembered. */
const heard = vaultNamed("Secrets").pipe(
  Effect.flip,
  Effect.map(({ problem }) => problem)
);

/** The status, answered without a request. */
const keeps = (asked: Asked, how: How = {}) =>
  Effect.gen(function* keepStatus() {
    const before = asked.length;
    const reason = yield* reasonNow(how);
    assert.equal(asked.length, before);
    return reason;
  });

/** Lets an answer that nobody waits for any more be taken in. */
const settled = Effect.promise(async () => {
  await setImmediate();
});

test("a store that is back is not called unreachable for a request that hung", async () => {
  await exercise((asked, pass) =>
    Effect.gen(function* comeBack() {
      const hung = yield* asks(asked);
      pass(5 * minute);
      hung.request.reject(new Error("fetch failed"));
      assert.equal(yield* hung.says, "unreachable");
      const next = yield* asks(asked);
      next.request.resolve(secrets);
      assert.equal(yield* next.says, "ok");
    })
  );
});

test("an answer is reused until fifteen seconds after its question", async () => {
  await exercise((asked, pass) =>
    Effect.gen(function* reuse() {
      const slow = yield* asks(asked);
      pass(10 * second);
      slow.request.reject(new Error("fetch failed"));
      assert.equal(yield* slow.says, "unreachable");
      pass(STATUS_CACHE_MS - 10 * second - 1);
      assert.equal(yield* keeps(asked), "unreachable");
      pass(1);
      const next = yield* asks(asked);
      next.request.resolve(secrets);
      assert.equal(yield* next.says, "ok");
    })
  );
});

test("a request that hung does not take back what a later one found", async () => {
  await exercise((asked, pass) =>
    Effect.gen(function* overtake() {
      const hung = yield* asks(asked);
      pass(5 * minute);
      const later = yield* asks(asked);
      later.request.resolve(secrets);
      assert.equal(yield* later.says, "ok");
      hung.request.reject(new Error("fetch failed"));
      assert.equal(yield* hung.says, "unreachable");
      assert.equal(yield* keeps(asked), "ok");
    })
  );
});

test("the vault is remembered for ten minutes from the question that found it", async () => {
  await exercise((asked, pass) =>
    Effect.gen(function* rememberVault() {
      const slow = yield* asks(asked);
      pass(5 * minute);
      slow.request.resolve(secrets);
      assert.equal(yield* slow.says, "ok");
      pass(5 * minute - 1);
      // Looked up again by now, which fails here and adds nothing.
      const renewing = yield* asks(asked);
      assert.equal(yield* renewing.says, "ok");
      renewing.request.reject(new Error("fetch failed"));
      yield* settled;
      pass(1);
      const next = yield* asks(asked);
      next.request.reject(new Error("fetch failed"));
      assert.equal(yield* next.says, "unreachable");
    })
  );
});

test.each([{}, { fresh: true }])(
  "a real answer replaces an unreachable that was asked for later (%j)",
  async (how) => {
    await exercise((asked) =>
      Effect.gen(function* giveWay() {
        const first = yield* asks(asked, how);
        const later = yield* asks(asked, how);
        later.request.reject(new Error("fetch failed"));
        assert.equal(yield* later.says, "unreachable");
        first.request.resolve(secrets);
        assert.equal(yield* first.says, "ok");
        assert.equal(yield* keeps(asked, how), "ok");
      })
    );
  }
);

test("a real answer through a Connect server replaces an unreachable too", async () => {
  await exercise(
    (asked) =>
      Effect.gen(function* giveWay() {
        const first = yield* asks(asked);
        const later = yield* asks(asked);
        later.request.reject(new Error("fetch failed"));
        assert.equal(yield* later.says, "connect_server_unreachable");
        first.request.resolve(secrets);
        assert.equal(yield* first.says, "ok");
        assert.equal(yield* keeps(asked), "ok");
      }),
    { through: "connect_server" }
  );
});

const refusals = [
  {
    refuse: (request: Asked[number]) => {
      request.reject(new Error("invalid service account token"));
    },
    word: "auth_failed",
  },
  {
    refuse: (request: Asked[number]) => {
      request.reject(new Error("you don't have the right permissions"));
    },
    word: "permission_denied",
  },
  {
    refuse: (request: Asked[number]) => {
      request.resolve([]);
    },
    word: "vault_not_found",
  },
  {
    refuse: (request: Asked[number]) => {
      request.resolve([...secrets, { id: "v2", title: "Secrets" }]);
    },
    word: "vault_ambiguous",
  },
];
const anyOrder = refusals.flatMap((refused) =>
  [{}, { fresh: true }].flatMap((first) =>
    [{}, { fresh: true }].map((after) => ({ ...refused, after, first }))
  )
);

test.each(anyOrder)(
  "after $word, an ok asked for before it opens nothing again ($first, then $after)",
  async ({ after, first, refuse, word }) => {
    await exercise((asked, pass) =>
      Effect.gen(function* withdraw() {
        const hung = yield* asks(asked, first);
        pass(second);
        const later = yield* asks(asked, after);
        refuse(later.request);
        assert.equal(yield* later.says, word);
        hung.request.resolve(secrets);
        assert.equal(yield* hung.says, "ok");
        assert.equal(yield* keeps(asked), word);
        pass(STATUS_CACHE_MS);
        const plain = yield* asks(asked);
        refuse(plain.request);
        assert.equal(yield* plain.says, word);
        pass(2 * STATUS_CACHE_MS);
        const again = yield* asks(asked, { fresh: true });
        refuse(again.request);
        assert.equal(yield* again.says, word);
      })
    );
  }
);

test.each(refusals)(
  "after another call heard $word, a late ok is not said",
  async ({ refuse, word }) => {
    await exercise((asked, pass) =>
      Effect.gen(function* hearElsewhere() {
        const known = yield* asks(asked, { fresh: true });
        known.request.resolve(secrets);
        assert.equal(yield* known.says, "ok");
        pass(10 * minute);
        const hung = yield* asks(asked);
        const other = yield* reaches(asked, heard);
        refuse(other.request);
        assert.equal(yield* other.says, word);
        hung.request.resolve(secrets);
        assert.equal(yield* hung.says, "ok");
        const next = yield* asks(asked);
        refuse(next.request);
        assert.equal(yield* next.says, word);
      })
    );
  }
);

test.each(refusals)(
  "a fresh $word forgets the vault that was found before",
  async ({ refuse, word }) => {
    await exercise((asked, pass) =>
      Effect.gen(function* loseVault() {
        const found = yield* asks(asked);
        found.request.resolve(secrets);
        assert.equal(yield* found.says, "ok");
        const look = yield* asks(asked, { fresh: true });
        refuse(look.request);
        assert.equal(yield* look.says, word);
        const other = yield* reaches(asked, heard);
        refuse(other.request);
        assert.equal(yield* other.says, word);
        pass(STATUS_CACHE_MS);
        const next = yield* asks(asked);
        refuse(next.request);
        assert.equal(yield* next.says, word);
      })
    );
  }
);

test("a refused token that is heard late takes back an ok that was asked for after it", async () => {
  await exercise((asked) =>
    Effect.gen(function* hearLate() {
      const refused = new Error("invalid service account token");
      const hung = yield* asks(asked, { fresh: true });
      const later = yield* asks(asked);
      later.request.resolve(secrets);
      assert.equal(yield* later.says, "ok");
      hung.request.reject(refused);
      assert.equal(yield* hung.says, "auth_failed");
      assert.equal(yield* keeps(asked), "auth_failed");
      const other = yield* reaches(asked, heard);
      other.request.reject(refused);
      assert.equal(yield* other.says, "auth_failed");
    })
  );
});

test("a token refused on a read takes back an ok that is still under way", async () => {
  await exercise((asked) =>
    Effect.gen(function* readRefused() {
      const under = yield* asks(asked, { fresh: true });
      yield* refusal("auth_failed");
      under.request.resolve(secrets);
      assert.equal(yield* under.says, "ok");
      for (const how of [{}, { fresh: true }]) {
        const next = yield* asks(asked, how);
        next.request.reject(new Error("fetch failed"));
        assert.equal(yield* next.says, "unreachable");
      }
    })
  );
});

test.each(refusals)(
  "a kept $word is still said when other calls hear it again",
  async ({ refuse, word }) => {
    await exercise((asked, pass) =>
      Effect.gen(function* hearAgain() {
        const look = yield* asks(asked, { fresh: true });
        refuse(look.request);
        assert.equal(yield* look.says, word);
        const other = yield* reaches(asked, heard);
        refuse(other.request);
        assert.equal(yield* other.says, word);
        assert.equal(yield* keeps(asked), word);
        pass(FRESH_AT_MOST_EVERY_MS - 1);
        assert.equal(yield* keeps(asked, { fresh: true }), word);
      })
    );
  }
);

test.each([
  { reached: {}, word: "unreachable" },
  {
    reached: { through: "connect_server" } as const,
    word: "connect_server_unreachable",
  },
])(
  "a status says $word itself when 1Password takes the request and never answers",
  async ({ reached, word }) => {
    await exercise(
      (asked) =>
        Effect.gen(function* neverAnswered() {
          const hung = yield* asks(asked);
          yield* TestClock.adjust(STATUS_WAIT_MS - 1);
          assert.equal(hung.answered(), false);
          yield* TestClock.adjust(1);
          assert.equal(yield* hung.says, word);
        }),
      reached
    );
  }
);

test("a vault that is found after the status stopped waiting is remembered", async () => {
  await exercise((asked, pass) =>
    Effect.gen(function* findLate() {
      const slow = yield* asks(asked);
      yield* TestClock.adjust(STATUS_WAIT_MS);
      assert.equal(yield* slow.says, "unreachable");
      pass(STATUS_CACHE_MS);
      slow.request.resolve(secrets);
      yield* settled;
      assert.equal(yield* keeps(asked), "ok");
    })
  );
});

test("a token refused after the status stopped waiting takes back every ok", async () => {
  await exercise((asked, pass) =>
    Effect.gen(function* refuseLate() {
      const slow = yield* asks(asked, { fresh: true });
      yield* TestClock.adjust(STATUS_WAIT_MS);
      assert.equal(yield* slow.says, "unreachable");
      pass(STATUS_CACHE_MS);
      const later = yield* asks(asked);
      later.request.resolve(secrets);
      assert.equal(yield* later.says, "ok");
      slow.request.reject(new Error("invalid service account token"));
      yield* settled;
      const next = yield* asks(asked);
      next.request.reject(new Error("invalid service account token"));
      assert.equal(yield* next.says, "auth_failed");
    })
  );
});

test.each(refusals)(
  "$word on another call takes back an ok that was kept meanwhile",
  async ({ refuse, word }) => {
    await exercise((asked) =>
      Effect.gen(function* takeBack() {
        const first = yield* asks(asked, { fresh: true });
        const other = yield* reaches(asked, heard);
        first.request.resolve(secrets);
        assert.equal(yield* first.says, "ok");
        refuse(other.request);
        assert.equal(yield* other.says, word);
        for (const how of [{}, { fresh: true }]) {
          const next = yield* asks(asked, how);
          refuse(next.request);
          assert.equal(yield* next.says, word);
        }
      })
    );
  }
);

test("a refused token is still said after a read heard of it as well", async () => {
  await exercise((asked) =>
    Effect.gen(function* readToo() {
      const look = yield* asks(asked, { fresh: true });
      look.request.reject(new Error("invalid service account token"));
      assert.equal(yield* look.says, "auth_failed");
      yield* refusal("auth_failed");
      assert.equal(yield* keeps(asked), "auth_failed");
      assert.equal(yield* keeps(asked, { fresh: true }), "auth_failed");
    })
  );
});

test("a refused token is said instead of a vault that was not found", async () => {
  await exercise((asked) =>
    Effect.gen(function* nameTheCause() {
      const plain = yield* asks(asked);
      const fresh = yield* asks(asked, { fresh: true });
      fresh.request.resolve([]);
      assert.equal(yield* fresh.says, "vault_not_found");
      plain.request.reject(new Error("invalid service account token"));
      assert.equal(yield* plain.says, "auth_failed");
      assert.equal(yield* keeps(asked), "auth_failed");
      const next = yield* asks(asked, { fresh: true });
      next.request.reject(new Error("invalid service account token"));
      assert.equal(yield* next.says, "auth_failed");
    })
  );
});

test("a kept unreachable is not asked for again when another call hears that the vault is gone", async () => {
  await exercise((asked) =>
    Effect.gen(function* stayQuiet() {
      const look = yield* asks(asked, { fresh: true });
      look.request.reject(new Error("fetch failed"));
      assert.equal(yield* look.says, "unreachable");
      const other = yield* reaches(asked, heard);
      other.request.resolve([]);
      assert.equal(yield* other.says, "vault_not_found");
      assert.equal(yield* keeps(asked, { fresh: true }), "unreachable");
    })
  );
});

test("a 1Password that is only slow is called unreachable once at most", async () => {
  await exercise((asked, pass) =>
    Effect.gen(function* pollSlowly() {
      const slowMs = 14 * second;
      const first = yield* asks(asked);
      yield* TestClock.adjust(STATUS_WAIT_MS);
      assert.equal(yield* first.says, "unreachable");
      pass(slowMs);
      first.request.resolve(secrets);
      yield* settled;
      const open: { readonly at: number; readonly nth: number }[] = [];
      // An hour, asked every fifteen seconds as by a pool of accounts.
      for (let look = 0; look < 240; look += 1) {
        pass(STATUS_CACHE_MS);
        const before = asked.length;
        assert.equal(yield* reasonNow({}), "ok", `look ${look}`);
        if (asked.length > before) {
          open.push({ at: Date.now(), nth: before });
        }
        const [oldest] = open;
        if (oldest !== undefined && Date.now() - oldest.at >= slowMs) {
          asked[oldest.nth]?.resolve(secrets);
          open.shift();
          yield* settled;
        }
      }
      assert.ok(asked.length <= 8, `${asked.length} lookups`);
    })
  );
});

test("a remembered vault is looked up again once, and ends in time when that hangs", async () => {
  await exercise((asked, pass) =>
    Effect.gen(function* hangOnRenewal() {
      const found = yield* asks(asked);
      found.request.resolve(secrets);
      assert.equal(yield* found.says, "ok");
      pass(VAULT_REMEMBERED_MS - VAULT_RENEWED_MS - 1);
      assert.equal(yield* keeps(asked), "ok");
      pass(1);
      for (const ms of [STATUS_CACHE_MS, STATUS_CACHE_MS, 0]) {
        assert.equal(yield* reasonNow({}), "ok");
        assert.equal(asked.length, 2);
        pass(ms);
      }
      pass(VAULT_RENEWED_MS - 2 * STATUS_CACHE_MS);
      const after = yield* asks(asked);
      yield* TestClock.adjust(STATUS_WAIT_MS);
      assert.equal(yield* after.says, "unreachable");
    })
  );
});

test.each(refusals)(
  "$word heard as the vault is looked up again ends it at once",
  async ({ refuse, word }) => {
    await exercise((asked, pass) =>
      Effect.gen(function* loseOnRenewal() {
        const found = yield* asks(asked);
        found.request.resolve(secrets);
        assert.equal(yield* found.says, "ok");
        pass(VAULT_REMEMBERED_MS - VAULT_RENEWED_MS);
        const renewing = yield* asks(asked);
        assert.equal(yield* renewing.says, "ok");
        refuse(renewing.request);
        yield* settled;
        const next = yield* asks(asked);
        refuse(next.request);
        assert.equal(yield* next.says, word);
      })
    );
  }
);

test("an ok that comes too late for a fresh status is said to the next one", async () => {
  await exercise((asked, pass) =>
    Effect.gen(function* hearLater() {
      const slow = yield* asks(asked, { fresh: true });
      yield* TestClock.adjust(STATUS_WAIT_MS);
      pass(STATUS_WAIT_MS);
      assert.equal(yield* slow.says, "unreachable");
      assert.equal(yield* keeps(asked, { fresh: true }), "unreachable");
      slow.request.resolve(secrets);
      yield* settled;
      assert.equal(yield* keeps(asked, { fresh: true }), "ok");
    })
  );
});

test("a status answers by itself while the sign-in to 1Password hangs", async () => {
  await exercise(
    () =>
      Effect.gen(function* signInHangs() {
        const saying = yield* Effect.forkChild(reasonNow({}), {
          startImmediately: true,
        });
        yield* TestClock.adjust(STATUS_WAIT_MS);
        assert.equal(yield* Fiber.join(saying), "unreachable");
      }),
    {},
    Promise.withResolvers().promise
  );
});

test("a status answers by itself while four requests hang", async () => {
  await exercise((asked, pass) =>
    Effect.gen(function* allTaken() {
      for (let place = 0; place < 4; place += 1) {
        const hung = yield* asks(asked);
        yield* TestClock.adjust(STATUS_WAIT_MS);
        assert.equal(yield* hung.says, "unreachable");
        pass(STATUS_CACHE_MS);
      }
      const fifth = yield* Effect.forkChild(reasonNow({}), {
        startImmediately: true,
      });
      yield* TestClock.adjust(STATUS_WAIT_MS);
      assert.equal(yield* Fiber.join(fifth), "unreachable");
      assert.equal(asked.length, 4);
    })
  );
});

test("many reads and writes at once have the vault looked up again once, and wait for nothing", async () => {
  await exercise((asked, pass) =>
    Effect.gen(function* readTogether() {
      const found = yield* asks(asked);
      found.request.resolve(secrets);
      assert.equal(yield* found.says, "ok");
      pass(VAULT_REMEMBERED_MS - VAULT_RENEWED_MS);
      const vaults = yield* Effect.all(
        Array.from({ length: 14 }, () => vaultNamed("Secrets")),
        { concurrency: "unbounded" }
      );
      assert.ok(vaults.every(({ id }) => id === "v1"));
      yield* waitFor("the lookup", () => asked.length === 2);
      asked[1]?.resolve(secrets);
      yield* settled;
      // Remembered from the second question on now.
      pass(VAULT_RENEWED_MS);
      assert.equal(yield* keeps(asked), "ok");
    })
  );
});

test("after a request limit the first request is the caller's, not a lookup beside", async () => {
  await exercise((asked, pass) =>
    Effect.gen(function* recoverAlone() {
      const found = yield* asks(asked);
      found.request.resolve(secrets);
      assert.equal(yield* found.says, "ok");
      pass(VAULT_REMEMBERED_MS - 3 * minute);
      const limited = yield* asks(asked, { fresh: true });
      limited.request.reject(new RateLimitExceededError("retry in 1 minute"));
      assert.equal(yield* limited.says, "rate_limited");
      pass(2 * minute);
      assert.equal((yield* vaultNamed("Secrets")).id, "v1");
      yield* settled;
      assert.equal(asked.length, 2);
      const { readLimit } = yield* OnePassword;
      assert.equal(readLimit()?.blocked, false);
    })
  );
});

test("an ok that comes too late for a status is said to the next one", async () => {
  await exercise((asked) =>
    Effect.gen(function* hearSoon() {
      const slow = yield* asks(asked);
      yield* TestClock.adjust(STATUS_WAIT_MS);
      assert.equal(yield* slow.says, "unreachable");
      assert.equal(yield* keeps(asked), "unreachable");
      slow.request.resolve(secrets);
      yield* settled;
      assert.equal(yield* keeps(asked), "ok");
    })
  );
});
