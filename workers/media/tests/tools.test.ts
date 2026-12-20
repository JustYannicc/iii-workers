// What the worker asks the container program, read from the real tools layer on a stand-in that
// records every command and fails the ones a test names: the guard starts before any tool, every
// tool gets the guard in its environment, and a guard that does not start leaves the job
// unavailable with no tool run.
import assert from "node:assert/strict";

import { Cause, Effect, Exit, Layer, Option, Schema } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";

import { PROXY_URL } from "../container/guard/proxy.ts";
import { details, MediaFailed, transcript } from "../src/contracts.ts";
import { Host, HOST_DEFAULTS } from "../src/host.ts";
import { settings } from "../src/settings.ts";
import { DECODE } from "../src/speech.ts";
import {
  execArgv,
  guardArgv,
  runArgv,
  Tools,
  toolsWith,
} from "../src/tools.ts";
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

/** Which of the guard's three steps a command is, by its shape; null for any other. */
const stepOf = (args: readonly string[]): "copy" | "start" | "wait" | null => {
  if (args[0] === "cp" && (args[1] ?? "").endsWith("/guard")) {
    return "copy";
  }
  if (args.some((arg) => arg.endsWith("/serve.ts"))) {
    return "start";
  }
  return args.includes("-c") && (args.at(-1) ?? "").includes("guard-ready")
    ? "wait"
    : null;
};

/**
 * One job's session on the real tools layer: every command it sent, and how it ended. `fails`
 * names the step whose command fails: "copy", "start" or "wait".
 */
const session = async (
  allowPrivate: boolean,
  fails: "copy" | "start" | "wait" | null = null
) => {
  const sent: string[][] = [];
  const executor: Executor = (_command, args) =>
    Effect.sync(() => {
      sent.push([...args]);
      const failing = fails !== null && stepOf(args) === fails;
      return failing ? { ...okRun, code: 1, ok: false, says: "no" } : okRun;
    });
  const tools = toolsWith(executor).pipe(
    Layer.provide(settings.of(defaults)),
    Layer.provide(
      Layer.succeed(Host, {
        ...HOST_DEFAULTS,
        containerArgs: ["--network=none"],
      })
    )
  );
  const exit = await Effect.runPromiseExit(
    Effect.gen(function* oneJob() {
      const opened = yield* (yield* Tools).session(allowPrivate);
      yield* opened.run("yt-dlp", ["--version"], { seconds: 5 });
    }).pipe(Effect.scoped, Effect.provide(tools))
  );
  return { exit, sent };
};

test("the guard starts before any tool, and every tool gets it with no way around it", async () => {
  const { exit, sent } = await session(false);
  assert.ok(Exit.isSuccess(exit));
  const verbs = sent.map((args) => args.slice(0, 2).join(" "));
  const started = verbs.indexOf("exec --detach");
  const tool = sent.findIndex((args) => args.includes("yt-dlp"));
  assert.ok(verbs.indexOf("run --detach") < started);
  assert.ok(started !== -1 && started < tool, verbs.join(" | "));
  // The container leaves the worker's proxy settings behind.
  assert.equal(
    sent[verbs.indexOf("run --detach")]?.includes("--http-proxy=false"),
    true
  );
  // The tool's environment points at the guard and lets no address past it.
  const env = sent[tool] ?? [];
  for (const variable of [
    "http_proxy",
    "https_proxy",
    "HTTP_PROXY",
    "HTTPS_PROXY",
    "ALL_PROXY",
  ]) {
    assert.ok(env.includes(`${variable}=${PROXY_URL}`), variable);
  }
  assert.ok(env.includes("no_proxy="));
  assert.ok(env.includes("NO_PROXY="));
  // A host that refuses private addresses starts the guard refusing them too.
  assert.equal(sent[started]?.includes("--allow-private"), false);
  const loose = await session(true);
  assert.equal(
    loose.sent.some((args) => args.includes("--allow-private")),
    true
  );
});

test("a guard that does not start leaves the job unavailable, with no tool run", async () => {
  for (const fails of ["copy", "start", "wait"] as const) {
    // oxlint-disable-next-line no-await-in-loop -- one job after another, each its own world
    const { exit, sent } = await session(false, fails);
    assert.ok(Exit.isFailure(exit), fails);
    const failure = Option.getOrUndefined(Cause.findErrorOption(exit.cause));
    assert.equal(failure?.reason, "unavailable", fails);
    assert.match(failure?.message ?? "", /link guard did not start/u, fails);
    assert.equal(
      sent.some((args) => args.includes("yt-dlp")),
      false,
      fails
    );
  }
});

test("the argv the worker builds: the guard's ready file is its own, and ffmpeg opens local files only", () => {
  const steps = guardArgv("job", false);
  // The ready file is outside the folder copied in, so nothing that came with it says the guard listens.
  assert.equal(steps.start.includes("--ready"), true);
  const ready = steps.start[steps.start.indexOf("--ready") + 1] ?? "";
  const copiedTo = steps.copy[2]?.split(":")[1] ?? "/";
  assert.equal(ready.startsWith(`${copiedTo}/`), false);
  assert.equal(steps.wait.at(-1)?.includes(ready), true);
  assert.deepEqual(execArgv("job", "ffmpeg", ["-i", "x"], 9).slice(-6), [
    "timeout",
    "--signal=KILL",
    "9",
    "ffmpeg",
    "-i",
    "x",
  ]);
  assert.ok(
    runArgv({
      containerArgs: [],
      cpus: 1,
      image: "i",
      memoryGb: 1,
      name: "n",
      seconds: 1,
    }).includes("--http-proxy=false")
  );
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
