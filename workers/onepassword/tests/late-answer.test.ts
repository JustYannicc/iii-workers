// An answer of 1Password that arrives long after it was asked for: what the worker says after it.
import assert from "node:assert/strict";

import { Effect, Fiber, Layer } from "effect";
import { call, serve, testLayer, waitFor } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { onTestFinished, test, vi } from "vitest";

import manifest from "../package.json" with { type: "json" };
import { STATUS_CACHE_MS, statusLive, vaultNamed } from "../src/backend.ts";
import { callersLayer } from "../src/callers.ts";
import { status } from "../src/contracts.ts";
import { settings } from "../src/settings.ts";
import { layerOver } from "../src/store.ts";
import type { Port, Vault, OnePassword } from "../src/store.ts";

const second = 1000;
const minute = 60 * second;
const secrets: readonly Vault[] = [{ id: "v1", title: "Secrets" }];
const unused = async () => await Promise.reject(new Error("never asked for"));

/** 1Password, whose every answer the test gives itself, and a clock that only it moves. */
const exercise = async (
  body: (
    asked: readonly PromiseWithResolvers<readonly Vault[]>[],
    pass: (ms: number) => void
  ) => Effect.Effect<void, unknown, IIIWorker | OnePassword>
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
        settings.of({ logins_vault: "", offer_keys: false, vault: "Secrets" }),
        callersLayer
      )
    ),
    Layer.provideMerge(layerOver(async () => await Promise.resolve(port))),
    Layer.provideMerge(testLayer({ name: manifest.name }))
  );
  await Effect.runPromise(
    body(asked, (ms) => {
      vi.setSystemTime(Date.now() + ms);
    }).pipe(Effect.provide(worker))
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
    return { request, says: Fiber.join(saying) };
  });

interface How {
  readonly fresh?: boolean;
}
const reasonNow = (how: How) =>
  call(status, how).pipe(Effect.map(({ reason }) => reason));
const asks = (asked: Asked, how: How = {}) => reaches(asked, reasonNow(how));

/** The status, answered without a request. */
const keeps = (asked: Asked, how: How = {}) =>
  Effect.gen(function* keepStatus() {
    const before = asked.length;
    const reason = yield* reasonNow(how);
    assert.equal(asked.length, before);
    return reason;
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
      assert.equal(yield* keeps(asked), "ok");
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
];
const anyOrder = refusals.flatMap((refusal) =>
  [{}, { fresh: true }].flatMap((first) =>
    [{}, { fresh: true }].map((after) => ({ ...refusal, after, first }))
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
  "after another call heard $word, neither a late ok nor a kept one is said",
  async ({ refuse, word }) => {
    await exercise((asked, pass) =>
      Effect.gen(function* hearElsewhere() {
        const known = yield* asks(asked, { fresh: true });
        known.request.resolve(secrets);
        assert.equal(yield* known.says, "ok");
        pass(10 * minute);
        const hung = yield* asks(asked);
        const other = yield* reaches(
          asked,
          vaultNamed("Secrets").pipe(
            Effect.flip,
            Effect.map(({ problem }) => problem)
          )
        );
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
        pass(STATUS_CACHE_MS);
        const next = yield* asks(asked);
        refuse(next.request);
        assert.equal(yield* next.says, word);
      })
    );
  }
);
