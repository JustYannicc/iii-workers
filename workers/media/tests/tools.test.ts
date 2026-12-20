// What the worker asks the container program, read from the real tools layer on a stand-in that
// records every command and fails the ones a test names: a job's two containers (the guard's with
// MEDIA_CONTAINER_ARGS' network, the tools' with none), the guard and the tools' forwarder up
// before any tool, every tool told to use it, both containers removed however the job ends, and
// arguments that no longer fit refused with a sentence.
import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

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
  GUARD_OUTLIVES,
  guardArgv,
  guardRunArgv,
  probeArgv,
  removeArgv,
  runArgv,
  SHARED,
  START_SECONDS,
} from "../src/argv.ts";
import { details, MediaFailed, transcript } from "../src/contracts.ts";
import type { Executor, Ran } from "../src/execute.ts";
import { Host, HOST_DEFAULTS } from "../src/host.ts";
import { settings } from "../src/settings.ts";
import { DECODE } from "../src/speech.ts";
import { GUARD_GONE, Tools, toolsWith } from "../src/tools.ts";
import type { Reach } from "../src/tools.ts";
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

/** Which step of starting a job a command is, by its shape: "rm", "tool", "probe", or one of STEPS. */
const stepOf = (
  args: readonly string[]
): Step | "rm" | "tool" | "probe" | null => {
  const [verb] = args;
  if (verb === "rm") {
    return "rm";
  }
  if (args.some((arg) => arg.endsWith("/probe.ts"))) {
    return "probe";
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

const OPEN: Reach = { allowPrivate: true };
const CLOSED: Reach = { allowPrivate: false };

/** A data folder of the test's own, gone after it. */
const dataFolder = () => mkdtempSync(path.join(tmpdir(), "media-data-"));

const toolsOn = (
  executor: Executor,
  containerArgs: readonly string[],
  dataDir: string
) =>
  toolsWith(executor).pipe(
    Layer.provide(settings.of(defaults)),
    Layer.provide(
      Layer.succeed(Host, { ...HOST_DEFAULTS, containerArgs, dataDir })
    )
  );

/** A failed answer of the container program. */
const no = (says = "no"): Ran => ({ ...okRun, code: 1, ok: false, says });

/**
 * One job on the real tools layer: every command it sent, what its tool said, how it ended, and
 * the job notes left in its data folder. `fails` names the steps whose commands fail;
 * `containerArgs` is MEDIA_CONTAINER_ARGS.
 */
const session = async (
  reach: Reach,
  fails: readonly (Step | "rm" | "tool" | "probe" | "tool-timeout")[] = [],
  containerArgs: readonly string[] = PASTA
) => {
  const dataDir = dataFolder();
  const sent: string[][] = [];
  const executor: Executor = (_command, args) =>
    Effect.sync(() => {
      sent.push([...args]);
      const step = stepOf(args);
      // `timeout --signal=KILL` ending the tool: what the worker reads as running out of time.
      if (step === "tool" && fails.includes("tool-timeout")) {
        return { ...no(), code: 137 };
      }
      return step !== null && fails.includes(step) ? no() : okRun;
    });
  let said = "";
  const exit = await Effect.runPromiseExit(
    Effect.gen(function* oneJob() {
      const opened = yield* (yield* Tools).session(reach);
      said = (yield* opened.run("yt-dlp", ["--version"], { seconds: 5 })).says;
    }).pipe(
      Effect.scoped,
      Effect.provide(toolsOn(executor, containerArgs, dataDir))
    )
  );
  const notes = existsSync(path.join(dataDir, "containers"))
    ? readdirSync(path.join(dataDir, "containers"))
    : [];
  rmSync(dataDir, { force: true, recursive: true });
  return { exit, notes, said, sent };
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
  const { exit, sent } = await session(CLOSED);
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
  const loose = await session(OPEN);
  assert.equal(loose.sent[2]?.includes("--allow-private"), true);
});

test("a job whose start fails at any step is unavailable, runs no tool, and leaves neither container", async () => {
  for (const fails of STEPS) {
    // oxlint-disable-next-line no-await-in-loop -- one job after another, each its own world
    const { exit, sent } = await session(CLOSED, [fails]);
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

test("a job cut short while a tool runs still removes both containers", async (t) => {
  const folder = dataFolder();
  t.onTestFinished(() => {
    rmSync(folder, { force: true, recursive: true });
  });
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
        const opened = yield* (yield* Tools).session(CLOSED);
        yield* opened.run("yt-dlp", ["--version"], { seconds: 5 });
      }).pipe(Effect.scoped, Effect.forkChild);
      yield* Deferred.await(toolRunning);
      yield* Fiber.interrupt(job);
    }).pipe(Effect.provide(toolsOn(executor, PASTA, folder)))
  );
  const names = removed(sent);
  assert.equal(names.length, 2);
  assert.equal(names[1]?.endsWith("-guard"), true);
  // Both went, so the job's note went with them.
  assert.deepEqual(readdirSync(path.join(folder, "containers")), []);
});

test("arguments that would give the tools a network, or share the guard's, are refused with a sentence", async () => {
  const refused: [readonly string[], RegExp][] = [
    [["--network=host"], /share the network of this host/u],
    [["--network=container:other"], /another container or namespace/u],
    [["--network=ns:/proc/1/ns/net"], /another container or namespace/u],
    [["--net=host"], /share the network of this host/u],
    [["--network=host:x"], /share the network of this host/u],
    [["--network=host,podman"], /share the network of this host/u],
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
    const { exit, sent } = await session(CLOSED, [], args);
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
    const { exit } = await session(CLOSED, [], args);
    assert.ok(Exit.isSuccess(exit), args.join(" "));
  }
});

test("two jobs at once each reach their own guard only", async () => {
  const [one, two] = await Promise.all([session(CLOSED), session(CLOSED)]);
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

// One plan, the argument lists the worker builds for it, every argument in its place: anything
// added to or dropped from a container's start fails here.
/** The wait the worker runs for a ready file. */
const waitScript = (ready: string) =>
  `i=0; until [ -e ${ready} ]; do i=$((i+1)); [ "$i" -gt 100 ] && exit 1; sleep 0.1; done`;

const PLAN = {
  cpus: 2,
  guardNetwork: PASTA,
  image: "localhost/media:1",
  memoryGb: 3,
  name: "media-0123456789ab",
  seconds: 600,
};
const SAFE = [
  "--cap-drop",
  "all",
  "--security-opt",
  "no-new-privileges",
  "--http-proxy=false",
];

test("each container's start is exactly what it should be, and nothing more", () => {
  assert.deepEqual(guardRunArgv(PLAN), [
    "run",
    "--detach",
    "--pull=never",
    "--rm",
    "--init",
    "--name",
    "media-0123456789ab-guard",
    "--label",
    "signalbox.media=guard",
    ...SAFE,
    "--timeout",
    "960",
    "--memory",
    "256m",
    "--pids-limit",
    "64",
    "--volume",
    "/run/guard",
    ...PASTA,
    "localhost/media:1",
    "sleep",
    "infinity",
  ]);
  assert.deepEqual(runArgv(PLAN), [
    "run",
    "--detach",
    "--pull=never",
    "--rm",
    "--init",
    "--name",
    "media-0123456789ab",
    "--label",
    "signalbox.media=job",
    ...SAFE,
    "--timeout",
    "660",
    "--network=none",
    "--volumes-from",
    "media-0123456789ab-guard",
    "--memory",
    "3g",
    "--cpus",
    "2",
    "--pids-limit",
    "512",
    "localhost/media:1",
    "sleep",
    "infinity",
  ]);
  // A job with nothing to reach has no guard to mount.
  assert.deepEqual(
    runArgv(PLAN, false),
    runArgv(PLAN).filter(
      (arg) => arg !== "--volumes-from" && arg !== "media-0123456789ab-guard"
    )
  );
  assert.deepEqual(removeArgv("x"), [
    "rm",
    "--force",
    "--ignore",
    "--volumes",
    "--time",
    "0",
    "x",
  ]);
  // Each wait gives up, failing, after a hundred looks a tenth of a second apart.
  assert.deepEqual(guardArgv("job", false).wait, [
    "exec",
    "job-guard",
    "sh",
    "-c",
    waitScript("/tmp/guard-ready"),
  ]);
  assert.deepEqual(forwardArgv("job").wait, [
    "exec",
    "job",
    "sh",
    "-c",
    waitScript("/tmp/forward-ready"),
  ]);
  assert.deepEqual(probeArgv("job"), [
    "exec",
    "job",
    "timeout",
    "--signal=KILL",
    "10",
    "node",
    "/tmp/guard/probe.ts",
  ]);
});

test("the guard's container outlives the tools' by a minute and a half however slowly the job starts", () => {
  const latestToolsStart = START_SECONDS.run + 3 * START_SECONDS.step;
  const tools = ends(runArgv(PLAN));
  const guard = ends(guardRunArgv(PLAN));
  assert.equal(guard - (tools + latestToolsStart), GUARD_OUTLIVES);
  assert.ok(GUARD_OUTLIVES >= 90);
});

test("a job with a stored file starts one container with no network, and no guard", async () => {
  const { exit, notes, sent } = await session("nothing");
  assert.ok(Exit.isSuccess(exit));
  assert.deepEqual(steps(sent), ["tools-run", "tool", "rm", "rm"]);
  const [tools] = sent;
  assert.equal(tools?.includes("--network=none"), true);
  assert.equal(tools?.includes("--volumes-from"), false);
  assert.deepEqual(notes, []);
});

test("a job's note stays while what it started is not removed, and goes with it", async () => {
  const done = await session(CLOSED);
  assert.deepEqual(done.notes, []);
  const stuck = await session(CLOSED, ["rm"]);
  assert.equal(stuck.notes.length, 1);
  assert.match(stuck.notes[0] ?? "", /^media-[0-9a-f-]{12}$/u);
});

test("at start, what a worker that died left is removed, and its note with it", async (t) => {
  const folder = dataFolder();
  t.onTestFinished(() => {
    rmSync(folder, { force: true, recursive: true });
  });
  mkdirSync(path.join(folder, "containers"));
  for (const name of [
    "a-not-a-job",
    "media-aaaaaaaaaaaa",
    "media-bbbbbbbbbbbb",
    "media-x",
  ]) {
    writeFileSync(path.join(folder, "containers", name), "");
  }
  const sent: string[][] = [];
  // The second job's removal fails: its note stays for the next start.
  const executor: Executor = (_command, args) =>
    Effect.sync(() => {
      sent.push([...args]);
      return args.at(-1) === "media-bbbbbbbbbbbb-guard" ? no() : okRun;
    });
  await Effect.runPromise(
    Effect.gen(function* start() {
      yield* (yield* Tools).swept;
    }).pipe(Effect.scoped, Effect.provide(toolsOn(executor, PASTA, folder)))
  );
  // Only the worker's own job names are touched, each job's tools' container before its guard's.
  assert.deepEqual(removed(sent).toSorted(), [
    "media-aaaaaaaaaaaa",
    "media-aaaaaaaaaaaa-guard",
    "media-bbbbbbbbbbbb",
    "media-bbbbbbbbbbbb-guard",
  ]);
  for (const job of ["media-aaaaaaaaaaaa", "media-bbbbbbbbbbbb"]) {
    const order = removed(sent);
    assert.ok(order.indexOf(job) < order.indexOf(`${job}-guard`), job);
  }
  assert.deepEqual(readdirSync(path.join(folder, "containers")).toSorted(), [
    "a-not-a-job",
    "media-bbbbbbbbbbbb",
    "media-x",
  ]);
});

test("the sweep takes no live job for a dead one's, however late it runs", async (t) => {
  const folder = dataFolder();
  t.onTestFinished(() => {
    rmSync(folder, { force: true, recursive: true });
  });
  const sent: string[][] = [];
  const sweep = { done: Effect.void };
  // The job's first container waits until the sweep is over: a sweep that read the notes only
  // now would find this job's note and remove its containers before any tool ran.
  const executor: Executor = (_command, args) =>
    Effect.gen(function* answer() {
      if (args[0] === "run") {
        yield* sweep.done;
      }
      sent.push([...args]);
      return okRun;
    });
  await Effect.runPromise(
    Effect.gen(function* oneJob() {
      const tools = yield* Tools;
      sweep.done = tools.swept;
      const opened = yield* tools.session(CLOSED);
      yield* opened.run("yt-dlp", ["--version"], { seconds: 5 });
    }).pipe(Effect.scoped, Effect.provide(toolsOn(executor, PASTA, folder)))
  );
  const tool = steps(sent).indexOf("tool");
  assert.ok(tool !== -1);
  assert.equal(steps(sent).slice(0, tool).includes("rm"), false);
});

test("a job is noted before its first container, and a job that cannot be noted starts nothing", async (t) => {
  const folder = dataFolder();
  t.onTestFinished(() => {
    rmSync(folder, { force: true, recursive: true });
  });
  const notedAtFirstRun: boolean[] = [];
  const executor: Executor = (_command, args) =>
    Effect.sync(() => {
      if (args[0] === "run" && notedAtFirstRun.length === 0) {
        const notes = path.join(folder, "containers");
        notedAtFirstRun.push(
          existsSync(notes) && readdirSync(notes).length === 1
        );
      }
      return okRun;
    });
  await Effect.runPromise(
    Effect.gen(function* oneJob() {
      yield* (yield* Tools).session(CLOSED);
    }).pipe(Effect.scoped, Effect.provide(toolsOn(executor, PASTA, folder)))
  );
  assert.deepEqual(notedAtFirstRun, [true]);
  // A data folder that is a file: no note, no container.
  const file = path.join(folder, "a-file");
  writeFileSync(file, "");
  const sent: string[][] = [];
  const exit = await Effect.runPromiseExit(
    Effect.gen(function* oneJob() {
      yield* (yield* Tools).session(CLOSED);
    }).pipe(
      Effect.scoped,
      Effect.provide(
        toolsOn(
          (_command, args) =>
            Effect.sync(() => {
              sent.push([...args]);
              return okRun;
            }),
          PASTA,
          file
        )
      )
    )
  );
  assert.equal(failureOf(exit)?.reason, "unavailable");
  assert.match(
    failureOf(exit)?.message ?? "",
    /cannot note its job's containers/u
  );
  assert.equal(
    sent.some((args) => args[0] === "run"),
    false
  );
});

test("a stored file's job that cannot start says why without naming the guard's network", async () => {
  const { exit } = await session("nothing", ["tools-run"], ["--network=host"]);
  assert.equal(failureOf(exit)?.reason, "unavailable");
  assert.match(
    failureOf(exit)?.message ?? "",
    /media tools' container did not start: no/u
  );
});

test("a tool that fails because the guard stopped answering says so, and is unavailable", async (t) => {
  const gone = await session(CLOSED, ["tool", "probe"]);
  assert.equal(gone.said, GUARD_GONE);
  const alive = await session(CLOSED, ["tool"]);
  assert.equal(alive.said, "no");
  assert.equal(steps(alive.sent).includes("probe"), true);
  // A job with no guard asks nothing of one, and neither does a tool that ran out of time.
  const alone = await session("nothing", ["tool"]);
  assert.equal(steps(alone.sent).includes("probe"), false);
  const slow = await session(CLOSED, ["tool-timeout"]);
  assert.equal(steps(slow.sent).includes("probe"), false);
  const world = await makeWorld(t, {
    program: () => ran("", false, GUARD_GONE),
  });
  const answer = await world.ask(
    // check-public: allow-next-line a documentation address (TEST-NET-3), standing for any public site
    call(details, { link: "http://203.0.113.7/v" })
  );
  assert.ok(answer._tag === "Failure");
  assert.ok(answer.failure instanceof MediaFailed);
  assert.equal(answer.failure.reason, "unavailable");
});
