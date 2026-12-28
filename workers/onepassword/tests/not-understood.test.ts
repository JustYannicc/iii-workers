// A refusal in words this worker does not know is said as that, and an outage as an outage. The
// texts are those 1Password's own client (0.5.0) gave for made-up answers at its sign-in.
import assert from "node:assert/strict";

import { Effect, Layer } from "effect";
import type { WideEvent } from "evlog";
import { call, serve, testLayer } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { onTestFinished, test, vi } from "vitest";

import manifest from "../package.json" with { type: "json" };
import {
  getLive,
  STATUS_CACHE_MS,
  statusLive,
  VAULT_REMEMBERED_MS,
} from "../src/backend.ts";
import { Callers } from "../src/callers.ts";
import { get, status } from "../src/contracts.ts";
import { LOOKS_AT_ONCE } from "../src/looks.ts";
import { settings } from "../src/settings.ts";
import { classify, OnePassword, storeOver } from "../src/store.ts";
import type { Port } from "../src/store.ts";

/** An error of a class with that name. */
const named = (name: string, message: string) => {
  const error = new Error(message);
  Object.defineProperty(error, "constructor", { value: { name } });
  return error;
};
const signingIn = (text: string) => `authentication error: ${text}`;
const statusCode = (code: string) =>
  signingIn(`unexpected status code in response: ${code}`);

test.each([
  signingIn("bad request"),
  statusCode("302 Found"),
  statusCode("410 Gone"),
  statusCode("422 Unprocessable Entity"),
  statusCode("423 Locked"),
  statusCode("451 Unavailable For Legal Reasons"),
  signingIn(
    'when deserializing HTTP responses into the corresponding types in unauthenticated request: Error("expected value", line: 1, column: 1)'
  ),
  "this made-up account is suspended",
  "made-up refusal 503 of the made-up portal",
])("an answer the worker does not know is not understood (%s)", (text) => {
  assert.equal(classify(new Error(text)).kind, "not_understood");
});

test("so is an error class of 1Password's client that the worker does not know", () => {
  const error = named("AccountSuspendedError", "made up");
  assert.equal(classify(error).kind, "not_understood");
});

test.each([
  signingIn(
    "request library compatibility issue, check that the your environment uses compatible versions: reqwest library: error sending request"
  ),
  signingIn("request timeout"),
  signingIn("internal server error"),
  signingIn("Unexpected error when retrieving response contents"),
  statusCode("500 Internal Server Error"),
  statusCode("502 Bad Gateway"),
  statusCode("503 Service Unavailable"),
  statusCode("520 <unknown status code>"),
  "request timed out",
  "TypeError: fetch failed",
  "RuntimeError: unreachable",
  signingIn("an internal error occurred"),
  signingIn(
    "a conflict occurred on the server. this usually happens due to a race condition in requests"
  ),
  "reqwest library: error decoding response body",
  "message size exceeds the limit of 50 bytes",
  "the encountered problem is specific to your current device: made up",
  "invalid client id",
  "",
])("an outage stays one (%s)", (text) => {
  assert.equal(classify(new Error(text)).kind, "other");
});

test("an error of this program itself is no answer of 1Password", () => {
  for (const error of [
    new TypeError("fetch failed"),
    new RangeError("made up"),
    // What a crash inside the client's WebAssembly is called.
    named("RuntimeError", "unreachable"),
  ]) {
    assert.equal(classify(error).kind, "other");
  }
});

test.each([
  ["you are not authenticated", "auth"],
  [
    "bad service account token, please rotate it: invalid user auth parameters within token",
    "auth",
  ],
  [
    "you don't have the right permissions to access this resource",
    "permission",
  ],
  ["resource not found", "not_found"],
  ["rate limit exceeded", "rate_limited"],
  ["item couldn't be found", "not_found"],
  ["data conflict occurred on the server", "conflict"],
])("what was understood before still is (%s)", (text, kind) => {
  assert.equal(classify(new Error(signingIn(text))).kind, kind);
});

const ODD = "this made-up account is suspended, ask made-up-person";

const unused = async () => await Promise.reject(new Error("never asked for"));

interface World {
  /** From now on 1Password fails with this, or is well again. */
  readonly fails: (error?: Error) => void;
  readonly pass: (ms: number) => void;
  readonly asked: () => number;
  readonly events: readonly WideEvent[];
}

/** The real worker over a made-up 1Password, and a clock only the test moves. */
const exercise = async (
  body: (world: World) => Effect.Effect<void, unknown, IIIWorker>
) => {
  vi.useFakeTimers({ now: 0, toFake: ["Date"] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  let failure: Error | undefined;
  let asked = 0;
  const events: WideEvent[] = [];
  const answers = async <A>(value: A) => {
    asked += 1;
    return await (failure === undefined
      ? Promise.resolve(value)
      : Promise.reject(failure));
  };
  const port: Port = {
    create: unused,
    items: unused,
    read: async () => await answers({ tags: [], value: undefined }),
    remove: unused,
    vaults: async () => await answers([{ id: "v1", title: "Secrets" }]),
  };
  const store = storeOver(
    async () => await Promise.resolve(port),
    undefined,
    undefined,
    undefined,
    () => Date.now()
  );
  const worker = serve(getLive, statusLive).pipe(
    Layer.provide(
      Layer.mergeAll(
        settings.of({
          copy_keys: false,
          logins_vault: "",
          offer_keys: false,
          vault: "Secrets",
        }),
        Layer.succeed(OnePassword, store),
        Layer.succeed(Callers, { isWorker: () => Effect.succeed(true) })
      )
    ),
    Layer.provideMerge(
      testLayer({
        name: manifest.name,
        onEvent: (event) => {
          events.push(event);
        },
      })
    )
  );
  await Effect.runPromise(
    body({
      asked: () => asked,
      events,
      fails: (error) => {
        failure = error;
      },
      pass: (ms) => {
        vi.setSystemTime(Date.now() + ms);
      },
    }).pipe(Effect.provide(worker))
  );
};

test("a status names it, a call says it, and neither quotes 1Password", async () => {
  await exercise((world) =>
    Effect.gen(function* odd() {
      world.fails(new Error(ODD));
      const said = yield* call(status, {});
      assert.equal(said.reason, "not_understood");
      assert.equal(said.reachable, false);
      const reply = yield* call(get, { name: "A", reference: "v1/i1" });
      assert.ok("error" in reply);
      assert.equal(reply.error.code, "ONEPASSWORD_UNAVAILABLE");
      assert.match(reply.error.message, /does not know/u);
      const recorded = JSON.stringify([said, reply, world.events]);
      assert.match(recorded, /not_understood/u);
      for (const word of ["suspended", "made-up-person"]) {
        assert.ok(!recorded.includes(word), recorded);
      }
      world.fails();
      world.pass(STATUS_CACHE_MS);
      assert.equal((yield* call(status, {})).reason, "ok");
    })
  );
});

test("after a request limit it neither ends the limit's caution nor is asked for on every call", async () => {
  await exercise((world) =>
    Effect.gen(function* afterLimit() {
      world.fails(new Error("rate limit exceeded"));
      assert.equal((yield* call(status, {})).reason, "rate_limited");
      world.pass(60_000);
      world.fails(new Error(ODD));
      assert.equal((yield* call(status, {})).reason, "not_understood");
      const before = world.asked();
      assert.equal((yield* call(status, {})).reason, "not_understood");
      assert.equal(world.asked(), before);
      // The limit's next pause is the longer one, as after no answer at all.
      world.pass(STATUS_CACHE_MS);
      world.fails(new Error("rate limit exceeded"));
      assert.equal((yield* call(status, {})).reason, "rate_limited");
      world.pass(60_000);
      assert.equal((yield* call(status, {})).reason, "rate_limited");
      assert.equal(world.asked(), before + 1);
    })
  );
});

test("once no look is left after a limit, the newer answer is repeated and not the limit", async () => {
  await exercise((world) =>
    Effect.gen(function* noLookLeft() {
      world.fails(new Error("rate limit exceeded"));
      assert.equal((yield* call(status, {})).reason, "rate_limited");
      world.pass(60_000);
      world.fails(new Error(ODD));
      for (let look = 0; look <= LOOKS_AT_ONCE; look += 1) {
        assert.equal((yield* call(status, {})).reason, "not_understood");
        world.pass(STATUS_CACHE_MS);
      }
      const repeated = yield* call(status, {});
      assert.ok(repeated.next_check_at !== undefined);
      assert.equal(repeated.reason, "not_understood");
    })
  );
});

test("a fresh look hears it at once, a plain one once the remembered vault is too old", async () => {
  await exercise((world) =>
    Effect.gen(function* remembered() {
      assert.equal((yield* call(status, {})).reason, "ok");
      world.pass(60_000);
      world.fails(new Error(ODD));
      const fresh = yield* call(status, { fresh: true });
      assert.equal(fresh.reason, "not_understood");
      world.pass(STATUS_CACHE_MS);
      assert.equal((yield* call(status, {})).reason, "ok");
      world.pass(VAULT_REMEMBERED_MS);
      assert.equal((yield* call(status, {})).reason, "not_understood");
    })
  );
});

test("the worker signs in again after it, and not after an outage", async () => {
  let signIns = 0;
  let failure: Error | undefined;
  const store = storeOver(async () => {
    signIns += 1;
    return await Promise.resolve({
      create: unused,
      items: unused,
      read: unused,
      remove: unused,
      vaults: async () =>
        await (failure === undefined
          ? Promise.resolve([])
          : Promise.reject(failure)),
    });
  });
  const ask = async (error?: Error) => {
    failure = error;
    await Effect.runPromise(Effect.exit(store.vaults));
    return signIns;
  };
  assert.equal(await ask(), 1);
  assert.equal(await ask(new Error("error sending request")), 1);
  assert.equal(await ask(), 1);
  assert.equal(await ask(new Error("made-up session is over")), 1);
  assert.equal(await ask(), 2);
});
