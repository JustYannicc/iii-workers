// The newest build CloakHQ offers, and since when this worker knows of each version. The browser takes
// a new build only as it starts, so one that stays open goes on with an old one: the account's row on
// Connections then says that a newer one is out (`connect/browser-program`). An hourly look, or a
// rarer one where `check_every_minutes` says so, keeps this in the worker's `state` scope, so neither
// a restart nor a further release begins the count again.
import { Clock, Effect, Option, Schema } from "effect";
import { KeyValueStore } from "effect/persistence";
import { EvlogLogger, implement } from "iii-effect";
import { schedule } from "iii-effect-adapters/schedule";

import { compareVersions, currentBuild, partsOf, readKept } from "./builds.ts";
import { CloakHQ } from "./cloakhq.ts";
import { buildVersion } from "./contracts.ts";
import { TAGS, isVersion } from "./manifest.ts";
import { settings } from "./settings.ts";
import { renewFor } from "./starts.ts";

/** How many versions are remembered: the oldest go first. */
const REMEMBERED = 30;
/** The job comes a moment early or late: a look that near to its time is due. */
const NEARLY_MS = 60_000;

// Read back from state, which other workers can write: held to the shapes a look makes.
const Version = Schema.String.check(Schema.makeFilter(isVersion));
const Time = Schema.String.check(
  Schema.isPattern(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u)
);
const OfferedRecord = Schema.fromJsonString(
  Schema.Struct({
    /** When CloakHQ was last asked by a look. */
    looked_at: Time,
    /** The version it offered at the last look that got an answer. */
    offered: Schema.optionalKey(Version),
    /** The version the worker stayed on then; empty while it followed the latest. */
    pinned: Schema.String,
    /** Each version, with when it was first seen. */
    seen: Schema.Array(Schema.Struct({ since: Time, version: Version })),
  })
);
type Offered = typeof OfferedRecord.Type;
const decode = Schema.decodeUnknownOption(OfferedRecord);
const encode = Schema.encodeSync(OfferedRecord);

const keyOf = (tag: string) => `offered/${tag}`;

const readOffered = (tag: string) =>
  Effect.gen(function* read() {
    const kv = yield* KeyValueStore.KeyValueStore;
    return Option.flatMap(
      Option.fromUndefinedOr(yield* kv.get(keyOf(tag))),
      decode
    );
  });

/** What was seen so far, with `version` as of now unless it was seen before. */
const withSeen = (
  seen: Offered["seen"],
  version: string,
  now: string
): Offered["seen"] => {
  // A time ahead of now was noted while the clock was wrong.
  const known = seen.map((each) =>
    each.since > now ? { ...each, since: now } : each
  );
  return known.some((each) => each.version === version)
    ? known
    : [...known, { since: now, version }].slice(-REMEMBERED);
};

/** Asks CloakHQ when a look is due, and notes what it offers. */
const lookFor = Effect.fnUntraced(function* lookFor(tag: string) {
  const { check_every_minutes } = yield* settings.get;
  const { pinned } = yield* CloakHQ;
  const noted = Option.getOrUndefined(yield* readOffered(tag));
  const nowMs = yield* Clock.currentTimeMillis;
  const age = nowMs - Date.parse(noted?.looked_at ?? "");
  // One in the future counts as due, and so does one made for another pin.
  if (
    noted?.pinned === pinned &&
    age >= 0 &&
    age < check_every_minutes * 60_000 - NEARLY_MS
  ) {
    return "not_due";
  }
  // The look goes by its own time: a launch may have asked since, and got no answer.
  const { checked_at, found, kept, problem } = yield* currentBuild(tag, {
    check_every_minutes,
    fresh: true,
    persist: false,
  });
  if (checked_at === undefined || checked_at === kept.checked_at) {
    // A launch asked less than a minute ago: the next look asks.
    return "launch_asked";
  }
  const now = new Date(nowMs).toISOString();
  const seen = noted?.seen ?? [];
  // What was on offer for another pin says nothing of this one.
  const before = noted?.pinned === pinned ? noted : {};
  const next: Offered =
    found === undefined
      ? { ...before, looked_at: now, pinned, seen }
      : {
          looked_at: now,
          offered: found.version,
          pinned,
          seen: withSeen(seen, found.version, now),
        };
  const kv = yield* KeyValueStore.KeyValueStore;
  yield* kv.set(keyOf(tag), encode(next));
  return problem ?? found?.version ?? "none";
});

export const look = schedule(
  {
    cron: "41 * * * *",
    description:
      "Looks which build CloakHQ offers for the platforms the browser has started on, at most once per check_every_minutes, and notes when a new version came out.",
    id: "cloakbrowser::look",
  },
  () =>
    Effect.gen(function* looking() {
      const log = yield* EvlogLogger;
      for (const tag of TAGS) {
        // Nothing was ever handed for it: no browser of that platform runs here.
        const kept = yield* readKept(tag);
        if (kept.current !== undefined) {
          log.set({ look: { [tag]: yield* lookFor(tag) } });
          const { pinned } = yield* CloakHQ;
          const noted = Option.getOrUndefined(yield* readOffered(tag));
          if (noted?.offered !== undefined && noted.pinned === pinned) {
            const went = yield* renewFor(tag, noted.offered, pinned);
            log.set({ renew: { [tag]: went } });
          }
        }
      }
    }).pipe(Effect.orDie)
);

/** The version on offer when it is newer than the build's, and since when any newer one was seen. */
const newerThan = (
  started: string,
  { offered, pinned, seen }: Offered,
  pinnedNow: string
) => {
  // With another pin, or none, since the last look, the browser gets another version than was on offer.
  if (
    offered === undefined ||
    pinned !== pinnedNow ||
    compareVersions(offered, started) <= 0
  ) {
    return;
  }
  const [since] = seen
    .filter(
      (each) =>
        compareVersions(each.version, started) > 0 &&
        compareVersions(each.version, offered) <= 0
    )
    .map((each) => each.since)
    .toSorted();
  return since === undefined ? undefined : { since, version: offered };
};

export const versionLive = implement(buildVersion, ({ build }) =>
  Effect.gen(function* versionOf() {
    const parts = partsOf(build);
    if (parts === undefined) {
      return {};
    }
    const { pinned } = yield* CloakHQ;
    const noted = yield* readOffered(parts.tag).pipe(
      // Swallowed on purpose: which version it is stands in the id, and the row does without the rest.
      Effect.orElseSucceed(() => Option.none<Offered>())
    );
    const newer = Option.isSome(noted)
      ? newerThan(parts.version, noted.value, pinned)
      : undefined;
    return newer === undefined
      ? { version: parts.version }
      : { newer, version: parts.version };
  })
);
