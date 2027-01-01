// The timetable, as anyone sees it: the search ASVZ's timetable page makes, and a lesson as its
// lesson page reads it. Both use the guest session.
import { Clock, Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import {
  getLesson,
  listFilters,
  nextLessons,
  NoSuchLesson,
  searchLessons,
} from "./contracts.ts";
import type { Hit, Lesson } from "./contracts.ts";
import { accepted, publicly } from "./http.ts";
import { hitOf, LessonAnswer, lessonOf, SearchAnswer, local } from "./raw.ts";

/** Today in ASVZ's time zone, YYYY-MM-DD. */
export const today = Clock.currentTimeMillis.pipe(
  Effect.map((now) => local(new Date(now).toISOString()).slice(0, 10))
);

/** A day `days` after `day`, both YYYY-MM-DD. */
export const addDays = (day: string, days: number) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000)
    .toISOString()
    .slice(0, 10);

export interface Search {
  readonly date: string;
  readonly time?: string | undefined;
  readonly facets?: Readonly<Record<string, string | undefined>>;
  readonly freeOnly?: boolean | undefined;
  readonly text?: string | undefined;
  readonly limit: number;
  readonly offset?: number | undefined;
}

/** One page of the timetable search, the way the timetable page asks for it. */
export const search = (wanted: Search) => {
  const query: Record<string, string> = {
    _format: "json",
    date: `${wanted.date} ${wanted.time ?? "00:00"}`,
    limit: String(wanted.limit),
  };
  if (wanted.offset !== undefined && wanted.offset > 0) {
    query.offset = String(wanted.offset);
  }
  let index = 0;
  for (const [facet, id] of Object.entries(wanted.facets ?? {})) {
    if (id !== undefined) {
      query[`f[${index}]`] = `${facet}:${id}`;
      index += 1;
    }
  }
  if (wanted.freeOnly === true) {
    query.availability = "1";
  }
  if (wanted.text !== undefined && wanted.text !== "") {
    query.keys = wanted.text;
  }
  return publicly({
    method: "GET",
    path: "/asvz_api/event_search",
    query,
    site: "www",
  }).pipe(Effect.flatMap(accepted(SearchAnswer)));
};

/** One lesson, as its page reads it. */
export const fetchLesson = Effect.fn("asvz.fetchLesson")(function* fetchLesson(
  lessonId: number
) {
  const answer = yield* publicly({
    method: "GET",
    path: `/Lessons/${lessonId}`,
    site: "schalter",
  });
  if (answer.status === 404) {
    return yield* new NoSuchLesson({ lesson_id: lessonId });
  }
  const { data } = yield* accepted(LessonAnswer)(answer);
  return lessonOf(data);
});

export const searchLessonsLive = implement(searchLessons, (input) =>
  Effect.gen(function* searching() {
    const log = yield* EvlogLogger;
    const limit = input.limit ?? 20;
    const offset = input.offset ?? 0;
    const answer = yield* search({
      date: input.date ?? (yield* today),
      facets: {
        facility: input.facility,
        instructor: input.instructor,
        label: input.label,
        niveau: input.level,
        sport: input.sport,
        type: input.kind,
        weekday: input.weekday,
      },
      freeOnly: input.free_only,
      limit,
      offset,
      text: input.text,
      time: input.time,
    });
    const lessons = answer.results.map(hitOf);
    const next = offset + lessons.length;
    log.set({
      search: { found: answer.count.total, returned: lessons.length },
    });
    return {
      lessons,
      next_offset:
        lessons.length > 0 && next < answer.count.total ? next : null,
      total: answer.count.total,
    };
  })
);

// The timetable's facets, under the names this worker gives them.
const FACETS = {
  facilities: "facility",
  instructors: "instructor",
  kinds: "type",
  labels: "label",
  levels: "niveau",
  sports: "sport",
  weekdays: "weekday",
} as const;

export const listFiltersLive = implement(listFilters, ({ date }) =>
  Effect.gen(function* filters() {
    const answer = yield* search({ date: date ?? (yield* today), limit: 1 });
    const termsOf = (facet: string) =>
      (answer.facets ?? [])
        .find((found) => found.id === facet)
        ?.terms.map((term) => ({
          count: term.count,
          id: term.tid,
          name: term.label,
        })) ?? [];
    return {
      facilities: termsOf(FACETS.facilities),
      instructors: termsOf(FACETS.instructors),
      kinds: termsOf(FACETS.kinds),
      labels: termsOf(FACETS.labels),
      levels: termsOf(FACETS.levels),
      sports: termsOf(FACETS.sports),
      weekdays: termsOf(FACETS.weekdays),
    };
  })
);

export const getLessonLive = implement(getLesson, ({ lesson_id }) =>
  Effect.gen(function* gettingLesson() {
    const log = yield* EvlogLogger;
    log.set({ lesson: { id: lesson_id } });
    return yield* fetchLesson(lesson_id);
  })
);

// Rows looked at per week by their title, should the class's sport have another name now: more would
// be a search, not a person's look. Rows of its own sport are few at one time.
const MOST_BY_TITLE = 3;

/**
 * How much a row looks like the class. The sport says most: a dozen lessons at one time can be
 * called just "Training". The hall says least, since a lesson can move.
 */
const likeness = (hit: Hit, seed: Lesson) =>
  (hit.sport === seed.sport.name ? 4 : 0) +
  (hit.title === seed.title ? 2 : 0) +
  (seed.facilities.some(({ name }) => hit.facilities.includes(name)) ? 1 : 0);

/**
 * The class's lesson `weeks` after `seed`: the timetable at the same local day and time that
 * week, the lessons starting then checked against the class, the likeliest first. Null when none
 * is that class.
 */
export const sameClassIn = (seed: Lesson, weeks: number) =>
  Effect.gen(function* lookingAhead() {
    const day = addDays(seed.starts.slice(0, 10), 7 * weeks);
    const time = seed.starts.slice(11, 16);
    const answer = yield* search({ date: day, limit: 60, time });
    const starting = answer.results
      .map(hitOf)
      .filter(
        (hit) =>
          hit.id !== null &&
          hit.id !== seed.id &&
          !hit.cancelled &&
          hit.starts.slice(0, 16) === `${day}T${time}`
      );
    const byTitle = new Set(
      starting
        .toSorted(
          (a, b) =>
            Number(b.title === seed.title) - Number(a.title === seed.title)
        )
        .slice(0, MOST_BY_TITLE)
    );
    const candidates = starting
      .filter((hit) => hit.sport === seed.sport.name || byTitle.has(hit))
      .toSorted((a, b) => likeness(b, seed) - likeness(a, seed));
    for (const candidate of candidates) {
      if (candidate.id === null) {
        continue;
      }
      const lesson = yield* fetchLesson(candidate.id).pipe(
        Effect.catchTag("NoSuchLesson", () => Effect.succeed(null))
      );
      if (lesson !== null && lesson.class_id === seed.class_id) {
        return { day, lesson };
      }
    }
    return { day, lesson: null };
  });

export const nextLessonsLive = implement(nextLessons, ({ count, lesson_id }) =>
  Effect.gen(function* next() {
    const log = yield* EvlogLogger;
    const seed = yield* fetchLesson(lesson_id);
    const lessons: Lesson[] = [];
    const missing: string[] = [];
    for (let week = 1; week <= (count ?? 4); week += 1) {
      const found = yield* sameClassIn(seed, week);
      if (found.lesson === null) {
        missing.push(found.day);
      } else {
        lessons.push(found.lesson);
      }
    }
    log.set({
      lesson: { class: seed.class_id, id: lesson_id },
      next: { found: lessons.length, missing: missing.length },
    });
    return { lessons, missing };
  })
);
