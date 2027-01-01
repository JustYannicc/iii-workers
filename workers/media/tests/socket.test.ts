import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";

import { ConfigProvider, Effect, Layer, Schema } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";
import type { TestContext } from "vitest";

import { guardProxy } from "../container/guard/proxy.ts";
import {
  execArgv,
  forwardArgv,
  probeArgv,
  removeArgv,
  runArgv,
} from "../src/argv.ts";
import { MediaFailed, status, transcript } from "../src/contracts.ts";
import type { Executor } from "../src/execute.ts";
import { Host, hostLive } from "../src/host.ts";
import { settings } from "../src/settings.ts";
import { GUARD_GONE, Tools, toolsWith } from "../src/tools.ts";
import { makeWorld, ran, withCaptions } from "./harness.ts";

const folder = (t: TestContext) => {
  const dir = mkdtempSync(path.join(tmpdir(), "media-"));
  t.onTestFinished(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  return dir;
};

const listen = async (t: TestContext, directory: string, server: Server) => {
  server.listen(path.join(directory, "proxy.sock"));
  await once(server, "listening");
  const close = async () => {
    if (server.listening) {
      server.closeAllConnections();
      server.close();
      await once(server, "close");
    }
  };
  t.onTestFinished(close);
  return close;
};

const host = (env: Record<string, string>) =>
  hostLive.pipe(
    Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env })))
  );

const readHost = async (env: Record<string, string>) =>
  await Effect.runPromise(Host.pipe(Effect.provide(host(env))));

test("the host refuses conflicting or unmountable socket settings and ignores unused container arguments", async () => {
  const directory = { MEDIA_GUARD_SOCKET_DIR: "/run/media" };
  await assert.rejects(
    readHost({ ...directory, MEDIA_ALLOW_PRIVATE_ADDRESSES: "true" }),
    /MEDIA_GUARD_SOCKET_DIR cannot be used with MEDIA_ALLOW_PRIVATE_ADDRESSES=true/u
  );
  await assert.rejects(
    readHost({ MEDIA_GUARD_SOCKET_DIR: "relative" }),
    /absolute folder path/u
  );
  await assert.rejects(
    readHost({ MEDIA_GUARD_SOCKET_DIR: "/dir:other" }),
    /without a colon/u
  );
  const configured = await readHost({
    ...directory,
    MEDIA_CONTAINER_ARGS: "invalid",
  });
  assert.equal(configured.guardSocketDir, directory.MEDIA_GUARD_SOCKET_DIR);
  assert.deepEqual(configured.containerArgs, []);
});

const settingsDefaults = Schema.decodeUnknownSync(
  Schema.toCodecJson(settings.schema)
)({});

const recordedJob = async (
  t: TestContext,
  env: Record<string, string>,
  file = false
) => {
  const sent: string[][] = [];
  const run: Executor = (_command, args) =>
    Effect.sync(() => {
      sent.push([...args]);
      return ran("", !args.includes("timeout"), "failed");
    });
  const layer = toolsWith(run).pipe(
    Layer.provide(host({ ...env, MEDIA_DATA_DIR: folder(t) })),
    Layer.provide(
      settings.of({
        ...settingsDefaults,
        cpus: 2,
        memoryGb: 3,
        timeoutMinutes: 10,
      })
    )
  );
  const result = await Effect.runPromise(
    Effect.gen(function* job() {
      const tools = yield* Tools;
      const session = yield* tools.session(
        file ? "nothing" : { allowPrivate: false }
      );
      return yield* session.run("yt-dlp", ["--version"], { seconds: 5 });
    }).pipe(Effect.scoped, Effect.result, Effect.provide(layer))
  );
  const launch =
    sent.find((args) => args.includes("signalbox.media=job")) ?? [];
  const name = launch[launch.indexOf("--name") + 1] ?? "";
  return { result, sent, name };
};

test("empty and missing socket folders give the same complete command lists", async (t) => {
  const ordinary = await recordedJob(t, {});
  const empty = await recordedJob(t, { MEDIA_GUARD_SOCKET_DIR: "" });
  assert.ok(ordinary.name !== "" && empty.name !== "");
  assert.equal(ordinary.sent[0]?.includes("signalbox.media=guard"), true);
  assert.deepEqual(
    empty.sent.map((line) =>
      line.map((arg) => arg.replaceAll(empty.name, ordinary.name))
    ),
    ordinary.sent
  );
});

test("a host guard replaces only the guard volume and container, keeping the forwarder, wait and failed-tool probe", async (t) => {
  const directory = folder(t);
  const close = await listen(t, directory, guardProxy({ allowPrivate: false }));
  const env = { MEDIA_GUARD_SOCKET_DIR: directory };
  const { result, sent, name } = await recordedJob(t, env);
  assert.ok(result._tag === "Success");
  assert.equal(result.success.says, GUARD_GONE);
  const plan = {
    name,
    image: "localhost/media:1",
    cpus: 2,
    memoryGb: 3,
    seconds: 600,
    guardNetwork: [],
  };
  const launch = runArgv(plan);
  launch.splice(
    launch.indexOf("--volumes-from"),
    2,
    "--volume",
    `${directory}:/run/guard:ro`
  );
  const forward = forwardArgv(name);
  assert.deepEqual(sent, [
    launch,
    forward.copy,
    forward.start,
    forward.wait,
    execArgv(name, "yt-dlp", ["--version"], 5),
    probeArgv(name),
    removeArgv(name),
  ]);
  await close();
  const file = await recordedJob(t, env, true);
  assert.deepEqual(file.sent, [
    runArgv({ ...plan, name: file.name }, false),
    execArgv(file.name, "yt-dlp", ["--version"], 5),
    removeArgv(file.name),
  ]);
});

test("no socket or no answer starts no container", async (t) => {
  const directory = folder(t);
  const env = { MEDIA_GUARD_SOCKET_DIR: directory };
  const missing = await recordedJob(t, env);
  await listen(t, directory, createServer());
  const silent = await recordedJob(t, env);
  for (const { result, sent } of [missing, silent]) {
    assert.equal(sent.length, 0);
    assert.ok(result._tag === "Failure");
    assert.equal(result.failure.reason, "unavailable");
    assert.match(
      result.failure.message,
      /host's media guard is not answering/u
    );
  }
});

test("status and strict jobs ask the current socket for the guard's own refusal before starting", async (t) => {
  const directory = folder(t);
  const sent: string[][] = [];
  const executor: Executor = (_command, args) =>
    Effect.sync(() => {
      sent.push([...args]);
      const program = args.indexOf("--signal=KILL") + 2;
      return args.includes("timeout")
        ? withCaptions(args[program] ?? "", args.slice(program + 1))
        : ran();
    });
  const world = await makeWorld(t, {
    guard: { directory, dataDir: folder(t), executor },
    containerArgs: [],
    allowPrivateAddresses: false,
  });
  const strict = async () => {
    const answer = await world.ask(call(status, {}));
    assert.ok(answer._tag === "Success");
    return answer.success.abilities.find(
      (ability) => ability.ability === "strict"
    );
  };
  const missing = await strict();
  assert.equal(missing?.ready, false);
  const asked: string[] = [];
  const close = await listen(
    t,
    directory,
    createServer((req, res) => {
      asked.push(req.url ?? "");
      res.writeHead(403, "Forbidden");
      res.end();
    })
  );
  const wrong = await strict();
  assert.match(wrong?.note ?? "", /does not refuse private addresses/u);
  // check-public: allow-next-line documentation address standing for a public site
  const input = { link: "http://203.0.113.7/v", strict: true };
  const failed = await world.ask(
    call(transcript, { ...input, wait_seconds: 0 })
  );
  assert.ok(failed._tag === "Failure" && failed.failure instanceof MediaFailed);
  assert.equal(failed.failure.reason, "unavailable");
  assert.match(failed.failure.message, /does not refuse private addresses/u);
  assert.deepEqual(asked, ["http://127.0.0.1:9/", "http://127.0.0.1:9/"]);
  assert.deepEqual(world.calls.announced, []);
  assert.equal(sent.length, 0);
  await close();
  const falsePositive = await listen(
    t,
    directory,
    createServer((_req, res) => {
      res.writeHead(200, "Blocked Address");
      res.end();
    })
  );
  const unguarded = await recordedJob(t, { MEDIA_GUARD_SOCKET_DIR: directory });
  assert.ok(unguarded.result._tag === "Failure");
  assert.deepEqual(unguarded.sent, []);
  await falsePositive();
  await listen(t, directory, guardProxy({ allowPrivate: false }));
  const ready = await strict();
  assert.equal(ready?.ready, true);
  const done = await world.ask(call(transcript, input));
  assert.ok(done._tag === "Success" && done.success.status === "done");
  assert.equal(done.success.source, "captions");
  assert.equal(sent.filter(([verb]) => verb === "run").length, 1);
});
