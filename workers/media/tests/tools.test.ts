// What the worker asks the container program, read from the real tools layer on a stand-in that
// records every command and fails the ones a test names: a job's two containers (the guard's with
// MEDIA_CONTAINER_ARGS' network, the tools' with none), the guard and the tools' forwarder up
// before any tool, every tool told to use it, both containers removed however the job ends, and
// arguments that no longer fit refused with a sentence.
import assert from "node:assert/strict";

import {
  Cause,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Layer,
  Option,
  Schema,
} from "effect";
import { call } from "iii-effect";
import { test } from "vitest";

import { PROXY_URL } from "../container/guard/proxy.ts";
import {
  execArgv,
  forwardArgv,
  guardArgv,
  guardRunArgv,
  runArgv,
  SHARED,
} from "../src/argv.ts";
import { details, MediaFailed, transcript } from "../src/contracts.ts";
import { Host, HOST_DEFAULTS } from "../src/host.ts";
import { settings } from "../src/settings.ts";
import { DECODE } from "../src/speech.ts";
import { Tools, toolsWith } from "../src/tools.ts";
import type { Executor, Ran } from "../src/tools.ts";
import { DETAILS, makeWorld, ran, WHISPER } from "./harness.ts";

const defaults = Schema.decodeUnknownSync(Schema.toCodecJson(settings.schema))(
  {}
);

const okRun: Ran = {
  code: 0,
  ms: 1,
  ok: true,
  says: "",
  stdout: "",
  timedOut: false,
};

// The server's own arguments, as its definition gives them.
const PASTA = [
  "--network=pasta:--ipv4-only,--map-guest-addr,none,--outbound-if4,eth0",
  "--no-hosts",
  "--dns=1.1.1.1",
];

const STEPS = [
  "guard-run",
  "guard-copy",
  "guard-start",
  "guard-wait",
  "tools-run",
  "tools-copy",
  "forward-start",
  "forward-wait",
] as const;
type Step = (typeof STEPS)[number];

/** Which step of starting a job a command is, by its shape: "rm", "tool", or one of STEPS. */
const stepOf = (args: readonly string[]): Step | "rm" | "tool" | null => {
  const [verb] = args;
  if (verb === "rm") {
    return "rm";
  }
  if (verb === "run") {
    return args.includes("signalbox.media=guard") ? "guard-run" : "tools-run";
  }
  if (verb === "cp") {
    return (args[2] ?? "").includes("-guard:") ? "guard-copy" : "tools-copy";
  }
  if (args.includes("--socket")) {
    return "guard-start";
  }
  if (args.includes("--forward")) {
    return "forward-start";
  }
  const last = args.at(-1) ?? "";
  if (last.includes("guard-ready")) {
    return "guard-wait";
  }
  if (last.includes("forward-ready")) {
    return "forward-wait";
  }
  return args.includes("timeout") ? "tool" : null;
};

const toolsOn = (executor: Executor, containerArgs: readonly string[]) =>
  toolsWith(executor).pipe(
    Layer.provide(settings.of(defaults)),
    Layer.provide(Layer.succeed(Host, { ...HOST_DEFAULTS, containerArgs }))
  );

/**
 * One job on the real tools layer: every command it sent, and how it ended. `fails` names the step
 * whose command fails; `containerArgs` is MEDIA_CONTAINER_ARGS.
 */
const session = async (
  allowPrivate: boolean,
  fails: Step | null = null,
  containerArgs: readonly string[] = PASTA
) => {
  const sent: string[][] = [];
  const executor: Executor = (_command, args) =>
    Effect.sync(() => {
      sent.push([...args]);
      return fails !== null && stepOf(args) === fails
        ? { ...okRun, code: 1, ok: false, says: "no" }
        : okRun;
    });
  const exit = await Effect.runPromiseExit(
    Effect.gen(function* oneJob() {
      const opened = yield* (yield* Tools).session(allowPrivate);
      yield* opened.run("yt-dlp", ["--version"], { seconds: 5 });
    }).pipe(Effect.scoped, Effect.provide(toolsOn(executor, containerArgs)))
  );
  return { exit, sent };
};

const steps = (sent: readonly string[][]) => sent.map((args) => stepOf(args));
const removed = (sent: readonly string[][]) =>
  sent.flatMap((args) => (args[0] === "rm" ? [args.at(-1) ?? ""] : []));
/** When a container ends by itself, from its run arguments. */
const ends = (args: readonly string[]) =>
  Number(args[args.indexOf("--timeout") + 1]);
/** A job's guard, and the volume its tools' container mounts. */
const pairOf = (sent: readonly string[][]) => {
  const guard = sent[0] ?? [];
  const tools = sent[4] ?? [];
  return {
    guard: guard[guard.indexOf("--name") + 1],
    mounts: tools[tools.indexOf("--volumes-from") + 1],
  };
};
const failureOf = (
  exit: Exit.Exit<
    unknown,
    { readonly reason: string; readonly message: string }
  >
) =>
  Exit.isFailure(exit)
    ? Option.getOrUndefined(Cause.findErrorOption(exit.cause))
    : undefined;

test("a job starts its guard, then the tools with no network and a way to that guard alone, then a tool", async () => {
  const { exit, sent } = await session(false);
  assert.ok(Exit.isSuccess(exit));
  assert.deepEqual(steps(sent), [...STEPS, "tool", "rm", "rm"]);
  const guard = sent[0] ?? [];
  const tools = sent[4] ?? [];
  const guardName = guard[guard.indexOf("--name") + 1] ?? "";
  const toolsName = tools[tools.indexOf("--name") + 1] ?? "";
  // The guard gets MEDIA_CONTAINER_ARGS and a volume for its socket; the tools get no network,
  // nothing of MEDIA_CONTAINER_ARGS, and that volume from their own guard.
  for (const arg of PASTA) {
    assert.ok(guard.includes(arg), arg);
    assert.equal(tools.includes(arg), false, arg);
  }
  assert.equal(guard[guard.indexOf("--volume") + 1], SHARED);
  assert.ok(tools.includes("--network=none"));
  assert.equal(tools[tools.indexOf("--volumes-from") + 1], guardName);
  for (const container of [guard, tools]) {
    assert.ok(container.includes("--http-proxy=false"));
    assert.ok(container.includes("--rm"));
  }
  // The tools' container ends by itself first, so the guard's volume is free when it goes.
  assert.ok(ends(tools) < ends(guard));
  // The tool's environment points at the forwarder and lets no address past it.
  const tool = sent[8] ?? [];
  for (const variable of [
    "http_proxy",
    "https_proxy",
    "HTTP_PROXY",
    "HTTPS_PROXY",
    "ALL_PROXY",
  ]) {
    assert.ok(tool.includes(`${variable}=${PROXY_URL}`), variable);
  }
  assert.ok(tool.includes("no_proxy=") && tool.includes("NO_PROXY="));
  // Both are removed, the tools' first, and the guard's with its volume.
  assert.deepEqual(removed(sent), [toolsName, guardName]);
  assert.ok((sent.at(-1) ?? []).includes("--volumes"));
  // A host that refuses private addresses starts the guard refusing them too.
  assert.equal(sent[2]?.includes("--allow-private"), false);
  const loose = await session(true);
  assert.equal(loose.sent[2]?.includes("--allow-private"), true);
});

test("a job whose start fails at any step is unavailable, runs no tool, and leaves neither container", async () => {
  for (const fails of STEPS) {
    // oxlint-disable-next-line no-await-in-loop -- one job after another, each its own world
    const { exit, sent } = await session(false, fails);
    const failure = failureOf(exit);
    assert.equal(failure?.reason, "unavailable", fails);
    assert.equal(steps(sent).includes("tool"), false, fails);
    const names = removed(sent);
    assert.equal(names.length, 2, fails);
    assert.ok(
      names[1]?.endsWith("-guard") === true &&
        names[0]?.endsWith("-guard") === false,
      fails
    );
  }
});

test("a job cut short while a tool runs still removes both containers", async () => {
  const sent: string[][] = [];
  const toolRunning = Deferred.makeUnsafe<undefined>();
  const executor: Executor = (_command, args) =>
    stepOf(args) === "tool"
      ? Deferred.succeed(toolRunning, undefined).pipe(
          Effect.andThen(Effect.never)
        )
      : Effect.sync(() => {
          sent.push([...args]);
          return okRun;
        });
  await Effect.runPromise(
    Effect.gen(function* cutShort() {
      const job = yield* Effect.gen(function* oneJob() {
        const opened = yield* (yield* Tools).session(false);
        yield* opened.run("yt-dlp", ["--version"], { seconds: 5 });
      }).pipe(Effect.scoped, Effect.forkChild);
      yield* Deferred.await(toolRunning);
      yield* Fiber.interrupt(job);
    }).pipe(Effect.provide(toolsOn(executor, PASTA)))
  );
  const names = removed(sent);
  assert.equal(names.length, 2);
  assert.equal(names[1]?.endsWith("-guard"), true);
});

test("arguments that would give the tools a network, or share the guard's, are refused with a sentence", async () => {
  const refused: [readonly string[], RegExp][] = [
    [["--network=host"], /share the network of this host/u],
    [["--network=container:other"], /another container or namespace/u],
    [["--network=ns:/proc/1/ns/net"], /another container or namespace/u],
    [["--net=host"], /share the network of this host/u],
    [["--pod=media"], /a pod shares one network/u],
    [["--pod-id-file=/run/pod.id", ...PASTA], /a pod shares one network/u],
    [
      ["--add-host=site:host-gateway", ...PASTA],
      /--add-host=site:host-gateway, which is not recognised/u,
    ],
    [["--network", "pasta"], /holds --network, which is not recognised/u],
  ];
  for (const [args, says] of refused) {
    // oxlint-disable-next-line no-await-in-loop -- one job after another, each its own world
    const { exit, sent } = await session(false, null, args);
    const failure = failureOf(exit);
    assert.equal(failure?.reason, "unavailable", args.join(" "));
    assert.match(failure?.message ?? "", says, args.join(" "));
    assert.deepEqual(sent, [], args.join(" "));
  }
  // What a definition carries today still starts: nothing, no network, or the server's pasta.
  for (const args of [
    [],
    ["--network=none"],
    PASTA,
    [...PASTA, "--dns=9.9.9.9", "--http-proxy=false"],
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- one job after another, each its own world
    const { exit } = await session(false, null, args);
    assert.ok(Exit.isSuccess(exit), args.join(" "));
  }
});

test("two jobs at once each reach their own guard only", async () => {
  const [one, two] = await Promise.all([session(false), session(false)]);
  const a = pairOf(one?.sent ?? []);
  const b = pairOf(two?.sent ?? []);
  assert.notEqual(a.guard, b.guard);
  assert.equal(a.mounts, a.guard);
  assert.equal(b.mounts, b.guard);
});

test("the argv the worker builds: the ready files are their own, and ffmpeg opens local files only", () => {
  // Each ready file is outside the folder copied in, so nothing that came with it says a program listens.
  for (const program of [guardArgv("job", false), forwardArgv("job")]) {
    const ready = program.start[program.start.indexOf("--ready") + 1] ?? "";
    const copiedTo = program.copy[2]?.split(":")[1] ?? "/";
    assert.equal(ready.startsWith(`${copiedTo}/`), false);
    assert.equal(program.wait.at(-1)?.includes(ready), true);
  }
  assert.deepEqual(execArgv("job", "ffmpeg", ["-i", "x"], 9).slice(-6), [
    "timeout",
    "--signal=KILL",
    "9",
    "ffmpeg",
    "-i",
    "x",
  ]);
  const plan = {
    cpus: 1,
    guardNetwork: [],
    image: "i",
    memoryGb: 1,
    name: "n",
    seconds: 1,
  };
  assert.ok(runArgv(plan).includes("--http-proxy=false"));
  assert.ok(guardRunArgv(plan).includes("--http-proxy=false"));
  assert.match(DECODE, /ffmpeg .*-protocol_whitelist file -i /u);
});

test("a job that puts audio into words decodes it with ffmpeg held to local files", async (t) => {
  const world = await makeWorld(t, {
    program: (program, args) => {
      if (program === "sh" && (args[1] ?? "").includes("--dump-json")) {
        return ran(JSON.stringify({ ...DETAILS, subtitles: {} }));
      }
      if (program === "ffprobe") {
        return ran("19.0\n");
      }
      return program === "cat" ? ran(WHISPER) : ran();
    },
  });
  await world.ask(
    // check-public: allow-next-line a documentation address (TEST-NET-3), standing for any public site
    call(transcript, { link: "http://203.0.113.7/v" })
  );
  assert.ok(
    world.calls.programs.some(
      (line) =>
        line.startsWith("sh -c ffmpeg") &&
        line.includes("-protocol_whitelist file -i")
    ),
    world.calls.programs.join("\n")
  );
});

test("a site the guard would not open is blocked_address, not a refusal by the site", async (t) => {
  for (const says of [
    "ERROR: [generic] Unable to download webpage: HTTP Error 403: Blocked Address",
    "ERROR: Unable to download webpage: Tunnel connection failed: 403 Blocked Address",
    // curl_cffi, which yt-dlp uses to impersonate a browser, drops the phrase.
    "ERROR: [generic] Unable to download webpage: Failed to perform, curl: (56) CONNECT tunnel failed, response 403",
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- one world after another
    const world = await makeWorld(t, { program: () => ran("", false, says) });
    // oxlint-disable-next-line no-await-in-loop -- one world after another
    const answer = await world.ask(
      // check-public: allow-next-line a documentation address (TEST-NET-3), standing for any public site
      call(details, { link: "http://203.0.113.7/v" })
    );
    assert.ok(answer._tag === "Failure", says);
    assert.ok(answer.failure instanceof MediaFailed, says);
    assert.equal(answer.failure.reason, "blocked_address", says);
  }
  // A site's own 403 is still a refusal.
  const site = await makeWorld(t, {
    program: () => ran("", false, "ERROR: HTTP Error 403: Forbidden"),
  });
  const refused = await site.ask(
    // check-public: allow-next-line a documentation address (TEST-NET-3), standing for any public site
    call(details, { link: "http://203.0.113.7/v" })
  );
  assert.ok(refused._tag === "Failure");
  assert.ok(refused.failure instanceof MediaFailed);
  assert.equal(refused.failure.reason, "refused");
});
