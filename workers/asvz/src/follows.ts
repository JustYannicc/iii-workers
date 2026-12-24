/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Following lessons and classes: what is followed, and what the job in watch.ts last saw of each
// lesson, kept in iii's state so a restart raises nothing twice.
import { Clock, Effect, Option, Schema } from "effect";
import { KeyValueStore } from "effect/persistence";
import { EvlogLogger, implement } from "iii-effect";
import { layer as keyValueStore } from "iii-effect-adapters/key-value-store";

import { follow, Follow, Lesson, listFollows, unfollow } from "./contracts.ts";
import { fetchLesson } from "./timetable.ts";

/** The state scope this worker keeps follows and what it last saw in. */
export const SCOPE = "asvz";
export const store = keyValueStore({ scope: SCOPE });

/** What the job last saw of one lesson. */
const Seen = Schema.Struct({
  // When it was last looked at, or last tried: a lesson that cannot be read waits its turn too.
  checked_at: Schema.Int,
  lesson: Lesson,
  opening_raised: Schema.Boolean,
  // The lesson as last told, while a change since then could not be raised.
  untold: Schema.optionalKey(Lesson),
});
export type Seen = typeof Seen.Type;

/** A followed class's coming lessons, found again every checkEveryMinutes. */
const ClassLessons = Schema.Struct({
  checked_at: Schema.Int,
  // The latest lesson of the class seen, ended or not: where the next lookup starts.
  last_id: Schema.Int,
  lessons: Schema.Array(Schema.Struct({ ends: Schema.String, id: Schema.Int })),
});
export type ClassLessons = typeof ClassLessons.Type;

export const stores = KeyValueStore.KeyValueStore.pipe(
  Effect.map((kv) => ({
    classes: KeyValueStore.toSchemaStore(
      KeyValueStore.prefix(kv, "class/"),
      ClassLessons
    ),
    follows: KeyValueStore.toSchemaStore(
      KeyValueStore.prefix(kv, "follow/"),
      Follow
    ),
    seen: KeyValueStore.toSchemaStore(KeyValueStore.prefix(kv, "seen/"), Seen),
  }))
);

export const allFollows = Effect.gen(function* listing() {
  const { follows } = yield* stores;
  const keys = yield* follows.keys;
  const found: Follow[] = [];
  for (const key of keys) {
    const kept = yield* follows.get(key);
    if (Option.isSome(kept)) {
      found.push(kept.value);
    }
  }
  return found;
});

export const followLive = implement(follow, ({ lesson_id, whole_class }) =>
  Effect.gen(function* following() {
    const log = yield* EvlogLogger;
    const lesson = yield* fetchLesson(lesson_id);
    const kept: Follow = {
      class_id: lesson.class_id,
      lesson_id,
      title: lesson.title,
      whole_class: whole_class ?? false,
    };
    const { classes, follows, seen } = yield* stores;
    const now = yield* Clock.currentTimeMillis;
    yield* Effect.orDie(follows.set(String(lesson_id), kept));
    // What the job already saw of the lesson stays, so following it again raises nothing twice
    // and misses no change since.
    if (!(yield* Effect.orDie(seen.has(String(lesson_id))))) {
      yield* Effect.orDie(
        seen.set(String(lesson_id), {
          checked_at: now,
          lesson,
          opening_raised: false,
        })
      );
    }
    // Followed again as one lesson: the class it was followed as is no longer looked for.
    if (!kept.whole_class) {
      yield* Effect.orDie(classes.remove(String(lesson_id)));
    }
    log.set({
      follow: { class: lesson.class_id, whole_class: kept.whole_class },
    });
    return kept;
  }).pipe(Effect.provide(store))
);

export const listFollowsLive = implement(listFollows, () =>
  Effect.orDie(allFollows).pipe(
    Effect.map((follows) => ({ follows })),
    Effect.provide(store)
  )
);

export const unfollowLive = implement(unfollow, ({ lesson_id }) =>
  Effect.gen(function* unfollowing() {
    const { classes, follows, seen } = yield* stores;
    const kept = yield* Effect.orDie(follows.get(String(lesson_id)));
    if (Option.isNone(kept)) {
      return { follow: null, removed: false };
    }
    yield* Effect.orDie(follows.remove(String(lesson_id)));
    yield* Effect.orDie(seen.remove(String(lesson_id)));
    if (kept.value.whole_class) {
      yield* Effect.orDie(classes.remove(String(lesson_id)));
    }
    return { follow: kept.value, removed: true };
  }).pipe(Effect.provide(store))
);
