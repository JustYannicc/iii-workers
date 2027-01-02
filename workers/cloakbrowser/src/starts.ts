// The way back from a build that does not start. The browser takes a new build by itself, and when
// that one does not start it launches its own Chromium. So this worker asks the browser how the build
// it handed last fared: one that started is the one to go back to, and one that did not is not handed
// again for a day, or until CloakHQ offers another.
import { Clock, Effect, Option, Schema } from "effect";
import { KeyValueStore } from "effect/persistence";
import { EvlogLogger, call, saidOnce } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { schedule } from "iii-effect-adapters/schedule";
import { defineFunction } from "iii-effect/contract";

import {
  VerifiedRecord,
  buildIdOf,
  compareVersions,
  partsOf,
} from "./builds.ts";
import type { Kept, Verified } from "./builds.ts";
import { TAGS } from "./manifest.ts";

/** A build that did not start is tried again after this: a full disk or memory passes. */
const HELD_BACK_MS = 24 * 3_600_000;
/** After this nobody waits for a start any more: the browser was stopped, or the build never came. */
const GIVE_UP_MS = 3_600_000;
/**
 * CloakBrowser's own exits that say nothing of the build: all sessions of the plan in use, a refused
 * key, CloakHQ out of reach, a licence route or folder that cannot be used.
 */
const NOT_THE_BUILD = new Set([76, 77, 78, 79]);

const Starts = Schema.fromJsonString(
  Schema.Struct({
    /** Handed, and not yet known to have started. */
    handed: Schema.optionalKey(
      Schema.Struct({ at: Schema.Finite, build: VerifiedRecord })
    ),
    /** The last one that started. */
    good: Schema.optionalKey(VerifiedRecord),
    /** The one that did not. */
    bad: Schema.optionalKey(
      Schema.Struct({ at: Schema.Finite, build: VerifiedRecord })
    ),
  })
);
const decode = Schema.decodeUnknownOption(Starts);
const encode = Schema.encodeSync(Starts);
const keyOf = (tag: string) => `starts/${tag}`;

const read = (tag: string) =>
  Effect.gen(function* readStarts() {
    const kv = yield* KeyValueStore.KeyValueStore;
    const raw = yield* kv.get(keyOf(tag));
    return raw === undefined
      ? {}
      : Option.getOrElse(decode(raw), (): typeof Starts.Type => ({}));
  });
const write = (tag: string, starts: typeof Starts.Type) =>
  Effect.gen(function* writeStarts() {
    const kv = yield* KeyValueStore.KeyValueStore;
    yield* kv.set(keyOf(tag), encode(starts));
  });

const same = (a: Verified, b: Verified) => a.sha256 === b.sha256;

/** The build to hand in place of `wanted`, where that one did not start lately and an earlier one did. */
export const inPlaceOf = (
  tag: string,
  wanted: Verified,
  kept: Kept,
  pinned: string
) =>
  Effect.gen(function* choose() {
    const { bad, good } = yield* read(tag);
    const age = (yield* Clock.currentTimeMillis) - (bad?.at ?? 0);
    const before = good ?? kept.previous;
    // A version somebody pinned is not swapped for another.
    return pinned === "" &&
      bad !== undefined &&
      same(bad.build, wanted) &&
      age >= 0 &&
      age < HELD_BACK_MS &&
      before !== undefined &&
      !same(before, wanted)
      ? before
      : undefined;
  });

/** Notes what the browser was just handed, so that `started` asks how it went. */
export const noteHanded = (tag: string, build: Verified) =>
  Effect.gen(function* note() {
    const at = yield* Clock.currentTimeMillis;
    yield* write(tag, { ...(yield* read(tag)), handed: { at, build } });
  });

const browserStatus = defineFunction({
  description: "Says which Chromium the browser launches, and how it went.",
  id: "browser::chromium::status",
  input: Schema.Struct({}),
  output: Schema.Struct({
    provider: Schema.optionalKey(
      Schema.NullOr(
        Schema.Struct({
          build: Schema.optionalKey(Schema.NullOr(Schema.String)),
          code: Schema.optionalKey(Schema.NullOr(Schema.String)),
          exit_code: Schema.optionalKey(Schema.NullOr(Schema.Int)),
          state: Schema.String,
          timestamp: Schema.Finite,
        })
      )
    ),
  }),
});

/** What the browser says of its latest launch; nothing when it does not answer. */
const latestLaunch: Effect.Effect<
  typeof browserStatus.output.Type.provider,
  never,
  IIIWorker
> = call(browserStatus, {}, { timeout: 5000 }).pipe(
  Effect.map(({ provider }) => provider),
  saidOnce("how the browser started"),
  Effect.map(Option.getOrUndefined)
);

const renew = defineFunction({
  description:
    "Starts Chromium anew while nobody uses it, so that it takes the provider's newest build.",
  id: "browser::chromium::renew",
  input: Schema.Struct({}),
  output: Schema.Struct({
    reason: Schema.optionalKey(Schema.NullOr(Schema.String)),
    renewed: Schema.Boolean,
  }),
});

/** What the browser of one platform runs, as far as anybody can say. */
export const runningOn = (tag: string, offered: string, pinned: string) =>
  Effect.gen(function* asking() {
    const { bad } = yield* read(tag);
    const provider = yield* latestLaunch;
    const launched =
      provider?.state === "launched"
        ? partsOf(provider.build ?? "")
        : undefined;
    // A pinned one is handed all the same.
    const notStarted = pinned === "" ? bad?.build.version : undefined;
    return {
      /** The build on offer, where it is the one that did not start. */
      heldBack: notStarted === offered ? notStarted : undefined,
      heldUntil: (bad?.at ?? 0) + HELD_BACK_MS,
      /** It runs on another platform by now: nothing of it is about this one. */
      isElsewhere: launched !== undefined && launched.tag !== tag,
      /** The last build that did not start, on offer or not. */
      notStarted,
      running: launched?.tag === tag ? launched.version : undefined,
    };
  });

/**
 * Asks a browser that runs on with an older build than `offered` to start anew. It does so only
 * while nobody uses it, so this is asked again at the next look. One without that function goes on
 * until its last tab sleeps.
 */
export const renewFor = (
  offered: string,
  { heldBack, heldUntil, running }: Effect.Success<ReturnType<typeof runningOn>>
) =>
  Effect.gen(function* renewing() {
    if (
      heldBack !== undefined &&
      (yield* Clock.currentTimeMillis) < heldUntil
    ) {
      return "held_back" as const;
    }
    if (running === undefined || compareVersions(offered, running) <= 0) {
      return "not_needed" as const;
    }
    // Whatever the browser can't do now it is asked again in an hour.
    const went = yield* call(renew, {}, { timeout: 60_000 }).pipe(
      saidOnce("asking the browser to start anew")
    );
    if (Option.isNone(went)) {
      return "no_answer" as const;
    }
    // It says no only while it is open and in use: its reason is for a person to read.
    return went.value.renewed ? ("renewed" as const) : ("in_use" as const);
  });

/** How the build handed last fared: nothing while it is not decided. */
const settle = (tag: string) =>
  Effect.gen(function* settled() {
    const starts = yield* read(tag);
    const { handed, ...rest } = starts;
    if (handed === undefined) {
      return;
    }
    const now = yield* Clock.currentTimeMillis;
    // A browser that does not answer now is asked again, until nobody waits for it any more.
    const provider = yield* latestLaunch;
    // What the browser says of an earlier launch decides nothing about this one.
    const ours =
      provider?.build === buildIdOf(handed.build, tag) &&
      provider.timestamp >= handed.at;
    if (ours && provider.state === "launched") {
      const { bad, ...others } = rest;
      const good = { ...others, good: handed.build };
      // It started: whatever was held against this build is over.
      yield* write(
        tag,
        bad === undefined || same(bad.build, handed.build)
          ? good
          : { ...good, bad }
      );
      return "started" as const;
    }
    if (
      ours &&
      provider.code === "launch_failed" &&
      !NOT_THE_BUILD.has(provider.exit_code ?? 0)
    ) {
      yield* write(tag, { ...rest, bad: { at: now, build: handed.build } });
      return "did_not_start" as const;
    }
    if (now - handed.at > GIVE_UP_MS || now < handed.at) {
      yield* write(tag, rest);
      return "unknown" as const;
    }
    return "undecided" as const;
  });

export const started = schedule(
  {
    cron: "*/2 * * * *",
    description:
      "Asks the browser how the build handed last fared, while that is not known: one that did not start is not handed again for a day, and the one before it is.",
    id: "cloakbrowser::started",
  },
  () =>
    Effect.gen(function* asking() {
      const log = yield* EvlogLogger;
      for (const tag of TAGS) {
        const went = yield* settle(tag);
        if (went !== undefined) {
          log.set({ started: { [tag]: went } });
        }
      }
    }).pipe(Effect.orDie)
);
