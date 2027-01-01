// What a move or a newly free place means for both follows and a chat's watch.
import { at } from "./raw.ts";
import type { Lesson } from "./shapes.ts";

interface Place {
  readonly ends: string;
  readonly facilities: readonly string[];
  readonly rooms: readonly string[];
  readonly starts: string;
}

export const placeOf = (lesson: Lesson): Place => ({
  ends: lesson.ends,
  facilities: lesson.facilities.map((facility) => facility.name),
  rooms: lesson.rooms,
  starts: lesson.starts,
});

export const moved = (before: Place, after: Place) =>
  before.starts !== after.starts ||
  before.ends !== after.ends ||
  JSON.stringify(before.facilities) !== JSON.stringify(after.facilities) ||
  JSON.stringify(before.rooms) !== JSON.stringify(after.rooms);

export const placeFreed = (before: number | null, free: number | null) =>
  before === 0 && (free ?? 0) > 0;

export const inWindow = (lesson: Lesson, now: number, leadMs = 0) =>
  now >= at(lesson.enrolment.opens) - leadMs &&
  !(at(lesson.enrolment.closes) <= now);
