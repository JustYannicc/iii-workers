import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { chmodSync, existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { ServerResponse } from "node:http";
import path from "node:path";

import { Effect, Schema } from "effect";
import { CallFailed, call, waitFor } from "iii-effect";
import { test } from "vitest";

import {
  modelProgress,
  modelsInstall,
  modelsRemove,
  onRouterReady,
} from "../src/contracts.ts";
import { engineLive } from "../src/engine.ts";
import type { CatalogEntry } from "../src/families.ts";
import { machineOf } from "../src/machine.ts";
import type { EngineCall, RouterSeen } from "./harness.ts";
import { installKitten, KITTEN, modelFolder, run } from "./harness.ts";

const Address = Schema.Struct({ port: Schema.Int });
const Failed = Schema.Struct({ reason: Schema.String });
const Declared = Schema.Struct({ token: Schema.optionalKey(Schema.String) });
const Reconciled = Schema.Struct({ models: Schema.Array(Schema.Unknown) });
const Raised = Schema.Struct({ stage: Schema.String });
const Saved = Schema.Struct({ value: Schema.String });

/** A release on loopback: `body` whole, or, with `hold`, its first bytes and then nothing. */
const release = async (
  body: Buffer,
  onFinished: (cleanup: () => void) => void,
  hold = false
) => {
  const held: ServerResponse[] = [];
  const server = createServer((_request, response) => {
    response.writeHead(200, { "content-length": body.length });
    if (hold) {
      response.write(body.subarray(0, 10));
      held.push(response);
      return;
    }
    response.end(body);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  onFinished(() => {
    for (const response of held) {
      response.destroy();
    }
    server.close();
  });
  const { port } = Schema.decodeUnknownSync(Address)(server.address());
  return `http://127.0.0.1:${port}/bundle.tar.bz2`;
};

const entryFor = (url: string, body: Buffer): CatalogEntry => ({
  ...KITTEN,
  bytes: body.length,
  sha256: createHash("sha256").update(body).digest("hex"),
  url,
});

test("a model being installed is not removed", async ({ onTestFinished }) => {
  const folder = modelFolder(onTestFinished);
  const body = Buffer.alloc(100_000, 1);
  const url = await release(body, onTestFinished, true);
  const result = await run(
    Effect.gen(function* removeWhileInstalling() {
      const started = yield* call(modelsInstall, {
        model: KITTEN.id,
        wait_seconds: 0,
      });
      assert.equal(started.status, "working");
      return yield* call(modelsRemove, { model: KITTEN.id });
    }),
    { catalog: [entryFor(url, body)], folder }
  );
  assert.ok(result._tag === "Failure");
  assert.equal(
    Schema.decodeUnknownSync(Failed)(result.failure).reason,
    "installing"
  );
});

test("a declaration with no models still empties the router's slice", async ({
  onTestFinished,
}) => {
  const folder = modelFolder(onTestFinished);
  const router: RouterSeen = { reconciled: [], registered: [] };
  const result = await run(
    Effect.gen(function* routerStarts() {
      const answer = yield* call(onRouterReady, {});
      yield* waitFor(
        "the router's slice set",
        () => router.reconciled.length > 0
      );
      return answer;
    }),
    { folder, router }
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, { ok: true });
  assert.deepEqual(
    Schema.decodeUnknownSync(Reconciled)(router.reconciled[0]).models,
    []
  );
});

test("a token the state worker would not keep is never presented; once kept, it is the one declared", async ({
  onTestFinished,
}) => {
  const folder = modelFolder(onTestFinished);
  const router: RouterSeen = { reconciled: [], registered: [] };
  const saved: string[] = [];
  let refusals = 0;
  const result = await run(
    Effect.gen(function* stateComesBack() {
      yield* call(onRouterReady, {});
      yield* waitFor("the declaration", () => router.reconciled.length > 0);
    }),
    {
      folder,
      intercept: (sent, proceed) => {
        if (sent.functionId !== "state::set") {
          return proceed;
        }
        // The state worker is away for the first try.
        if (refusals === 0) {
          refusals += 1;
          return Effect.fail(
            new CallFailed({
              code: "TIMEOUT",
              functionId: sent.functionId,
              message: "state is away",
            })
          );
        }
        saved.push(Schema.decodeUnknownSync(Saved)(sent.payload).value);
        return proceed;
      },
      router,
    }
  );
  assert.ok(result._tag === "Success");
  assert.equal(refusals, 1);
  assert.equal(saved.length, 1);
  // Nothing went to the router while the token was not kept, and then the kept one did.
  assert.equal(router.registered.length, 1);
  assert.equal(
    Schema.decodeUnknownSync(Declared)(router.registered[0]).token,
    saved[0]
  );
});

test("an observed install raises each stage it reaches", async ({
  onTestFinished,
}) => {
  const folder = modelFolder(onTestFinished);
  const body = Buffer.alloc(50_000, 2);
  const url = await release(body, onTestFinished);
  const stages: string[] = [];
  const result = await run(
    call(modelsInstall, { model: KITTEN.id, wait_seconds: 30 }),
    {
      catalog: [entryFor(url, body)],
      folder,
      intercept: (sent, proceed) => {
        if (sent.functionId === modelProgress.id) {
          stages.push(Schema.decodeUnknownSync(Raised)(sent.payload).stage);
        }
        return proceed;
      },
      observed: (id) => id === modelProgress.id,
    }
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(
    [...new Set(stages)],
    ["downloading", "verifying", "unpacking", "installed"]
  );
});

test("a removal whose files cannot be deleted fails as remove_failed, and the model is forgotten", async ({
  onTestFinished,
}) => {
  const folder = modelFolder(onTestFinished);
  installKitten(folder);
  // The model's own folder stays, unwritable: its files cannot go.
  const dir = path.join(folder, KITTEN.id);
  chmodSync(dir, 0o500);
  onTestFinished(() => {
    chmodSync(dir, 0o700);
  });
  const calls: EngineCall[] = [];
  const result = await run(call(modelsRemove, { model: KITTEN.id }), {
    calls,
    folder,
  });
  assert.ok(result._tag === "Failure");
  assert.equal(
    Schema.decodeUnknownSync(Failed)(result.failure).reason,
    "remove_failed"
  );
  assert.deepEqual(calls.at(-1), {
    args: { prefix: `${KITTEN.id}|` },
    op: "forget",
  });
});

// The real python/run.py, which needs only the Python of python/requirements.txt.
const machine = machineOf({ SHERPA_PYTHON: process.env.SHERPA_PYTHON ?? "" });
const python = machine.python[0] ?? "";
// In CI the Python is made for this test (scripts/affected.ts gives the shard uv): missing, it fails.
const noPython =
  process.env.CI === undefined &&
  (!path.isAbsolute(python) || !existsSync(python));

test.skipIf(noPython)(
  "a bundle with a member that would land outside its folder is refused, and nothing lands",
  async ({ onTestFinished }) => {
    const folder = modelFolder(onTestFinished);
    const body = readFileSync(
      new URL("fixtures/escaping.tar.bz2", import.meta.url)
    );
    const url = await release(body, onTestFinished);
    const result = await run(
      call(modelsInstall, { model: KITTEN.id, wait_seconds: 30 }),
      {
        catalog: [entryFor(url, body)],
        engine: engineLive({ ...machine, models: folder }),
        folder,
      }
    );
    assert.ok(result._tag === "Failure");
    assert.equal(
      Schema.decodeUnknownSync(Failed)(result.failure).reason,
      "unpack_failed"
    );
    assert.equal(
      existsSync(path.join(folder, ".staging", "escape.txt")),
      false
    );
    assert.equal(existsSync(path.join(folder, "escape.txt")), false);
    assert.equal(existsSync(path.join(folder, ".staging", KITTEN.id)), false);
  }
);
