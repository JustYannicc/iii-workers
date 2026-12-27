// The device seed of a machine that ran CloakBrowser before this worker: taken once, and never another
// one beside it.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { ConfigProvider, Effect, Exit, Option } from "effect";
import { call, memoryState } from "iii-effect";
import { onTestFinished, test } from "vitest";

import { launch, status } from "../src/contracts.ts";
import { machineSeed } from "../src/seed.ts";
import { publish, releases, run } from "./support.ts";

const VERSION = "159.0.8154.58.1";
const LINUX = { arch: "x86_64", headless: true, os: "linux" };

const published = () => {
  const r = releases();
  r.latest = VERSION;
  publish(r, VERSION, "1".repeat(64));
  return r;
};

test("the machine's seed is the one handed out, and stays when the machine names none any more", async () => {
  const state = memoryState();
  const first = await run(
    { machineSeed: "43210", releases: published(), state },
    call(launch, LINUX)
  );
  assert.ok("args" in first.result);
  assert.ok(first.result.args.add.includes("--fingerprint=43210"));
  const later = await run(
    { releases: published(), state },
    call(launch, LINUX)
  );
  assert.ok("args" in later.result);
  assert.ok(later.result.args.add.includes("--fingerprint=43210"));
});

test("with another seed kept than the machine's, no build is handed out, the status says so, and nothing says either seed", async () => {
  const state = memoryState();
  await run({ releases: published(), state }, call(launch, LINUX));
  const before = await run(
    { releases: published(), state },
    call(launch, LINUX)
  );
  const refused = await run(
    { machineSeed: "10000", releases: published(), state },
    call(launch, LINUX)
  );
  assert.ok("error" in refused.result);
  assert.equal(refused.result.error.code, "unavailable");
  const said = await run(
    { machineSeed: "10000", releases: published(), state },
    call(status, {})
  );
  assert.equal(said.result.reason, "seed_differs");
  assert.doesNotMatch(
    JSON.stringify([refused.result, refused.events, said.result, said.events]),
    /10000/u
  );
  const after = await run(
    { releases: published(), state },
    call(launch, LINUX)
  );
  assert.ok("args" in before.result && "args" in after.result);
  assert.deepEqual(after.result.args, before.result.args, "neither is changed");
});

/** What the worker reads at its start, with `named` as its seed file. */
const read = async (named: string) =>
  await Effect.runPromiseExit(
    machineSeed.pipe(
      Effect.provideService(
        ConfigProvider.ConfigProvider,
        ConfigProvider.fromEnv({ env: { CLOAKBROWSER_SEED_FILE: named } })
      )
    )
  );

test("the file is read at start: a seed with a line break is one, and a file without one stops the worker", async () => {
  const folder = mkdtempSync(path.join(tmpdir(), "cloakbrowser-seed-"));
  onTestFinished(() => {
    rmSync(folder, { recursive: true });
  });
  const file = path.join(folder, "seed");
  writeFileSync(file, "54321\n");
  assert.deepEqual(await read(file), Exit.succeed(Option.some("54321")));
  assert.deepEqual(await read(""), Exit.succeed(Option.none()));
  writeFileSync(file, "none");
  const [none, missing] = [await read(file), await read(`${file}-gone`)];
  assert.ok(Exit.isFailure(none) && Exit.isFailure(missing));
});
