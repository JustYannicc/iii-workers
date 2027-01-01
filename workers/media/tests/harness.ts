// The media functions with stand-ins for everything outside them: the container, iii's storage
// worker and the disk. No engine, no network, no container.
import { symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { Effect, Exit, Layer, Schema, Scope } from "effect";
import type { WideEvent } from "evlog";
import { call, implement, serve, testLayer } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import type { TestContext } from "vitest";

import type { JobEvent } from "../src/contracts.ts";
import type { Executor, Ran } from "../src/execute.ts";
import {
  captionsLive,
  detailsLive,
  downloadLive,
  transcriptLive,
} from "../src/handlers.ts";
import { Host, HOST_DEFAULTS } from "../src/host.ts";
import { Announce, jobsLive } from "../src/jobs.ts";
import { storeInMemory } from "../src/kept.ts";
import { Redirects, webHead } from "../src/redirects.ts";
import { settings } from "../src/settings.ts";
import type { MediaSettings } from "../src/settings.ts";
import { statusLive } from "../src/status.ts";
import { Storage } from "../src/storage.ts";
import { Tools, toolsWith } from "../src/tools.ts";
import type { Reach, Session } from "../src/tools.ts";
import { Trouble } from "../src/trouble.ts";

export const ran = (stdout = "", ok = true, says = ""): Ran => ({
  code: ok ? 0 : 1,
  ms: 1,
  ok,
  says,
  stdout,
  timedOut: false,
});

/** True for the run that asks yt-dlp what a link is. */
export const asksDetails = (program: string, args: readonly string[]) =>
  program === "sh" && (args[1] ?? "").includes("--dump-json");

export const DETAILS = {
  channel: "jawed",
  duration: 19,
  language: "en",
  subtitles: { en: [{}] },
  title: "Me at the zoo",
  upload_date: "20050424",
  webpage_url: "https://www.youtube.com/watch?v=jNQXAC9IVRw",
};

export const JSON3 = JSON.stringify({
  events: [
    { dDurationMs: 4000, segs: [{ utf8: "here we are" }], tStartMs: 1000 },
  ],
});

export const WHISPER = JSON.stringify({
  result: { language: "en" },
  transcription: [{ offsets: { from: 500, to: 4500 }, text: " here we are" }],
});

/** The container, as far as one video with English captions goes. */
export const withCaptions = (program: string, args: readonly string[]) => {
  if (asksDetails(program, args)) {
    return ran(JSON.stringify(DETAILS));
  }
  if (program === "sh") {
    return ran("/work/track.en.json3\n");
  }
  return program === "cat" ? ran(JSON3) : ran();
};

/** The storage worker is not on the engine. */
const away = () =>
  new Trouble({
    message: "iii's storage worker is not on this engine",
    reason: "unavailable",
  });

export interface World {
  /** What a program in the container prints, by program and arguments; it may take its time. */
  readonly program?: (
    program: string,
    args: readonly string[]
  ) => Ran | Effect.Effect<Ran>;
  readonly settings?: Partial<MediaSettings>;
  /** What the stand-in for the container program says when asked whether it is there. */
  readonly tools?: { readonly ready: boolean; readonly note: string };
  /** What comes out of the container: a file (by default), or a link to one of the host's. */
  readonly copiedOut?: "file" | "link";
  /** Names are not looked up unless a test says so. */
  readonly allowPrivateAddresses?: boolean;
  /** MEDIA_CONTAINER_ARGS; the network recognised as held to the internet unless a test says. */
  readonly containerArgs?: readonly string[];
  /** Exercise the real tools layer and host guard, standing in only for Podman. */
  readonly guard?: {
    readonly directory: string;
    readonly dataDir: string;
    readonly executor: Executor;
  };
  /** What iii's web worker does with this host's own addresses; it refuses them unless said. */
  readonly web?: "refuses" | "fetches" | "absent";
  /** Where a request for an address is redirected; none is, unless listed here. */
  readonly redirects?: Readonly<Record<string, string>>;
  /** Objects in the stand-in storage worker, by bucket/key; null: the storage worker is away. */
  readonly stored?: Map<string, Buffer> | null;
}

/** A container network held to the internet, as the README gives it. */
export const HELD = [
  "--network=pasta:--ipv4-only,--map-guest-addr,none,--outbound-if4,eth0",
];

/** A world to work in. `calls` records what reached each stand-in. */
export const makeWorld = async (test: TestContext, world: World = {}) => {
  /** What each session may reach: through a guard allowing private addresses or not, or nothing (null). */
  const guards: (boolean | null)[] = [];
  const calls = {
    announced: [] as JobEvent[],
    copies: [] as string[],
    events: [] as WideEvent[],
    guards,
    programs: [] as string[],
    sessions: 0,
  };
  const stored =
    world.stored === undefined ? new Map<string, Buffer>() : world.stored;
  const defaults = Schema.decodeUnknownSync(
    Schema.toCodecJson(settings.schema)
  )({});
  const storage = Layer.succeed(Storage, {
    check: (bucket) =>
      Effect.succeed(
        stored === null
          ? { note: "the storage worker is away", ready: false }
          : { note: `bucket ${bucket}`, ready: true }
      ),
    download: ({ bucket, key, path: to }) =>
      Effect.gen(function* fetchStored() {
        const body = stored?.get(`${bucket}/${key}`);
        if (stored === null) {
          return yield* away();
        }
        if (body === undefined) {
          return yield* new Trouble({
            message: `There is no file ${key} in the bucket ${bucket}.`,
            reason: "not_found",
          });
        }
        yield* Effect.promise(async () => {
          await writeFile(to, body);
        });
        return { contentType: "audio/mp4", size: body.length };
      }),
    exists: (bucket, key) =>
      Effect.succeed(stored?.has(`${bucket}/${key}`) ?? false),
    upload: ({ bucket, key, path: from }) =>
      stored === null
        ? Effect.fail(away())
        : Effect.promise(async () => {
            const { readFile } = await import("node:fs/promises");
            stored.set(`${bucket}/${key}`, await readFile(from));
          }),
  });
  const tools = Layer.succeed(Tools, {
    check: Effect.succeed(world.tools ?? { note: "stand-in", ready: true }),
    swept: Effect.void,
    session: (reach: Reach) =>
      Effect.sync(() => {
        calls.sessions += 1;
        calls.guards.push(reach === "nothing" ? null : reach.allowPrivate);
        const run = (program: string, args: readonly string[]) =>
          Effect.suspend(() => {
            calls.programs.push(`${program} ${args.join(" ")}`);
            const answer =
              world.program?.(program, args) ??
              ran("", false, "no such program in this test");
            return Effect.isEffect(answer) ? answer : Effect.succeed(answer);
          });
        const session: Session = {
          // A copy out leaves a small file where it was asked to.
          copy: (direction, hostPath, inside) =>
            Effect.promise(async () => {
              calls.copies.push(`${direction} ${inside}`);
              if (direction === "out" && world.copiedOut === "link") {
                await symlink("/etc/hosts", hostPath);
              } else if (direction === "out") {
                await writeFile(hostPath, `the file at ${inside}`);
              }
              return ran();
            }),
          run,
        };
        return session;
      }),
  });
  const announce = Layer.succeed(Announce, {
    send: (event) =>
      Effect.sync(() => {
        calls.announced.push(event);
      }),
  });
  const host = Layer.succeed(Host, {
    ...HOST_DEFAULTS,
    // Names are not looked up in tests.
    allowPrivateAddresses: world.allowPrivateAddresses ?? true,
    containerArgs: world.containerArgs ?? HELD,
    guardSocketDir: world.guard?.directory ?? "",
    route: Effect.succeed({ known: true, name: "eth0" }),
    dataDir:
      world.guard?.dataDir ?? path.join(tmpdir(), `media-test-${process.pid}`),
  });
  // iii's web worker, as status asks it about this host's own addresses.
  const web = implement(webHead, () =>
    world.web === "absent"
      ? Effect.die("no web worker in this test")
      : Effect.succeed(
          world.web === "fetches"
            ? { error: "transport_error", ok: false }
            : { error: "blocked_host", ok: false }
        )
  );
  const functions = serve(
    detailsLive,
    captionsLive,
    transcriptLive,
    downloadLive,
    statusLive,
    web
  ).pipe(
    Layer.provide(
      Layer.mergeAll(
        jobsLive,
        storeInMemory(),
        storage,
        world.guard === undefined ? tools : toolsWith(world.guard.executor),
        Layer.succeed(Redirects, {
          next: (url) => Effect.succeed(world.redirects?.[url.href] ?? null),
        })
      ).pipe(Layer.provideMerge(announce))
    ),
    Layer.provideMerge(
      settings.of({
        ...defaults,
        // A call waits for its job far longer than any job against stand-ins takes. Tests
        // about waiting say their own.
        waitSeconds: 300,
        ...world.settings,
      })
    ),
    Layer.provideMerge(host),
    Layer.provideMerge(
      testLayer({
        onEvent: (event) => {
          calls.events.push(event);
        },
      })
    )
  );
  // One scope for the whole test, as the worker has one for its whole life.
  const scope = Scope.makeUnsafe();
  const context = await Effect.runPromise(
    Layer.buildWithScope(functions, scope)
  );
  const stop = async () => {
    await Effect.runPromise(Scope.close(scope, Exit.void));
  };
  test.onTestFinished(stop);
  /** Call a function as another worker would. */
  const ask = async <A, E>(effect: Effect.Effect<A, E, IIIWorker>) =>
    await Effect.runPromise(
      Effect.result(effect).pipe(Effect.provide(context))
    );
  return { ask, call, calls, stop, stored };
};
