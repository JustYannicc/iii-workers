import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";

import { Effect, Schema } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";

import { modelsInstall, speak } from "../src/contracts.ts";
import type { CatalogEntry } from "../src/families.ts";
import { isInstalled } from "../src/store.ts";
import type { EngineCall, RouterSeen } from "./harness.ts";
import { KITTEN, modelFolder, run } from "./harness.ts";

const Address = Schema.Struct({ port: Schema.Int });
const Unpacked = Schema.Struct({ archive: Schema.String });
const Reconciled = Schema.Struct({ models: Schema.Array(Schema.Unknown) });
const Refused = Schema.Struct({ reason: Schema.String });

/** The release, standing in on loopback: serves `body`, honouring a Range request. */
const release = async (
  body: Buffer,
  onFinished: (cleanup: () => void) => void
) => {
  const ranges: (string | undefined)[] = [];
  const server = createServer((request, response) => {
    ranges.push(request.headers.range);
    const from = Number(
      /^bytes=(?<from>\d+)-$/u.exec(request.headers.range ?? "")?.groups
        ?.from ?? 0
    );
    response.writeHead(from > 0 ? 206 : 200, {
      "content-length": body.length - from,
    });
    response.end(body.subarray(from));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  onFinished(() => {
    server.close();
  });
  const { port } = Schema.decodeUnknownSync(Address)(server.address());
  return { ranges, url: `http://127.0.0.1:${port}/${KITTEN.id}.tar.bz2` };
};

const BODY = Buffer.alloc(200_000, 3);

const entryFor = (
  url: string,
  body: Buffer,
  sha256?: string
): CatalogEntry => ({
  ...KITTEN,
  bytes: body.length,
  sha256: sha256 ?? createHash("sha256").update(body).digest("hex"),
  url,
});

test("an install downloads, checks the SHA-256, unpacks, marks the model, tells the router, and it speaks", async ({
  onTestFinished,
}) => {
  const folder = modelFolder(onTestFinished);
  const { url } = await release(BODY, onTestFinished);
  const calls: EngineCall[] = [];
  const router: RouterSeen = { reconciled: [], registered: [] };
  const result = await run(
    Effect.gen(function* installThenSpeak() {
      const installed = yield* call(modelsInstall, {
        model: KITTEN.id,
        wait_seconds: 30,
      });
      const spoken = yield* call(speak, { text: "Hi." });
      return { installed, spoken };
    }),
    { calls, catalog: [entryFor(url, BODY)], folder, router }
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.installed, {
    model: KITTEN.id,
    received_bytes: BODY.length,
    stage: "installed",
    status: "done",
    total_bytes: BODY.length,
  });
  assert.equal(result.success.spoken.voice, "expr-voice-2-m");
  assert.equal(isInstalled(folder, KITTEN.id), true);
  const unpack = Schema.decodeUnknownSync(Unpacked)(
    calls.find((one) => one.op === "unpack")?.args
  );
  assert.equal(
    unpack.archive,
    path.join(folder, ".downloads", `${KITTEN.id}.tar.bz2`)
  );
  // The bundle and its staging folder are gone once it is in place.
  assert.equal(existsSync(unpack.archive), false);
  assert.equal(existsSync(path.join(folder, ".staging", KITTEN.id)), false);
  assert.equal(
    Schema.decodeUnknownSync(Reconciled)(router.reconciled.at(-1)).models
      .length,
    1
  );
});

test("a broken download resumes from what is on disk", async ({
  onTestFinished,
}) => {
  const folder = modelFolder(onTestFinished);
  const { ranges, url } = await release(BODY, onTestFinished);
  mkdirSync(path.join(folder, ".downloads"), { recursive: true });
  writeFileSync(
    path.join(folder, ".downloads", `${KITTEN.id}.tar.bz2.part`),
    BODY.subarray(0, 50_000)
  );
  const result = await run(
    call(modelsInstall, { model: KITTEN.id, wait_seconds: 30 }),
    {
      catalog: [entryFor(url, BODY)],
      folder,
    }
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success.stage, "installed");
  assert.deepEqual(ranges, ["bytes=50000-"]);
});

test("a download whose SHA-256 is not the release's is deleted and refused", async ({
  onTestFinished,
}) => {
  const folder = modelFolder(onTestFinished);
  const { url } = await release(BODY, onTestFinished);
  const result = await run(
    call(modelsInstall, { model: KITTEN.id, wait_seconds: 30 }),
    {
      catalog: [entryFor(url, BODY, "f".repeat(64))],
      folder,
    }
  );
  assert.ok(result._tag === "Failure");
  assert.equal(
    Schema.decodeUnknownSync(Refused)(result.failure).reason,
    "checksum_mismatch"
  );
  assert.equal(
    existsSync(path.join(folder, ".downloads", `${KITTEN.id}.tar.bz2`)),
    false
  );
  assert.equal(
    existsSync(path.join(folder, ".downloads", `${KITTEN.id}.tar.bz2.part`)),
    false
  );
  assert.equal(isInstalled(folder, KITTEN.id), false);
});

test("an install that takes longer than wait_seconds answers working, and a second call joins it", async ({
  onTestFinished,
}) => {
  const folder = modelFolder(onTestFinished);
  const { ranges, url } = await release(BODY, onTestFinished);
  const result = await run(
    Effect.gen(function* twoCalls() {
      const first = yield* call(modelsInstall, {
        model: KITTEN.id,
        wait_seconds: 0,
      });
      const second = yield* call(modelsInstall, {
        model: KITTEN.id,
        wait_seconds: 30,
      });
      return { first, second };
    }),
    { catalog: [entryFor(url, BODY)], folder }
  );
  assert.ok(result._tag === "Success");
  assert.equal(result.success.first.status, "working");
  assert.equal(result.success.second.status, "done");
  assert.equal(ranges.length, 1);
});
