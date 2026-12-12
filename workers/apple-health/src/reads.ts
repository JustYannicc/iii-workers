// The reads of export.xml: each a collector over the export (collect.ts, scan.ts), its page and
// its window, and its answer in the contract's shape. Their wide events carry counts only.
import { Effect } from "effect";
import type { Types } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { kindOf, parseDate, SLEEP_TYPE } from "./apple.ts";
import { Collector, readMe } from "./collect.ts";
import type { CollectSpec, Collected } from "./collect.ts";
import {
  getCharacteristics,
  listAudiograms,
  listHrvBeats,
  listMetadata,
  listOtherRecords,
  listVisionPrescriptions,
  listWorkoutEvents,
} from "./contracts/reads.ts";
import type { Attributes } from "./document.ts";
import { ExportReads, scanExport } from "./scan.ts";

const HRV_TYPE = "HKQuantityTypeIdentifierHeartRateVariabilitySDNN";
const DEFAULT_LIMIT = 50;

interface PageInput {
  readonly bucket: string;
  readonly key: string;
  readonly limit?: number;
  readonly offset?: number;
  readonly from?: string;
  readonly to?: string;
}

/** Whether an element, by the start Apple wrote on it, falls in the window asked for. */
const inWindow = (input: PageInput) => {
  const from = input.from === undefined ? undefined : Date.parse(input.from);
  const to = input.to === undefined ? undefined : Date.parse(input.to);
  return (attrs: Attributes): boolean => {
    if (from === undefined && to === undefined) {
      return true;
    }
    const start = parseDate(attrs.startDate)?.ms;
    return (
      start !== undefined &&
      (from === undefined || start >= from) &&
      (to === undefined || start < to)
    );
  };
};

/** A page of collected elements, read one export at a time, with its count on the wide event. */
const page = (input: PageInput, spec: Omit<CollectSpec, "limit" | "offset">) =>
  Effect.gen(function* paging() {
    const offset = input.offset ?? 0;
    const collector = new Collector({
      ...spec,
      limit: input.limit ?? DEFAULT_LIMIT,
      offset,
    });
    const reads = yield* ExportReads;
    yield* reads.one(scanExport(input, collector));
    const log = yield* EvlogLogger;
    log.set({ read: { count: collector.items.length, more: collector.more } });
    const next = collector.more
      ? { next_offset: offset + collector.items.length }
      : {};
    return { items: collector.items, next };
  });

const element = (item: Collected) => ({
  attributes: item.attributes,
  children: item.children,
});

const named = (...names: string[]) => new Set(names);

/** The characteristics the answer names, by Apple's name after HKCharacteristicTypeIdentifier. */
const CHARACTERISTICS = [
  ["biological_sex", "BiologicalSex"],
  ["blood_type", "BloodType"],
  ["date_of_birth", "DateOfBirth"],
  ["skin_type", "FitzpatrickSkinType"],
] as const;

const characteristicsLive = implement(getCharacteristics, (input) =>
  Effect.gen(function* readingMe() {
    const me = readMe();
    const reads = yield* ExportReads;
    yield* reads.one(scanExport(input, me));
    const seen = me.attributes();
    const log = yield* EvlogLogger;
    log.set({ read: { found: seen !== undefined } });
    const attributes = seen ?? {};
    const answer: Types.Mutable<typeof getCharacteristics.output.Type> = {
      attributes,
      found: seen !== undefined,
    };
    for (const [field, name] of CHARACTERISTICS) {
      const value = attributes[`HKCharacteristicTypeIdentifier${name}`];
      if (value !== undefined) {
        answer[field] = value;
      }
    }
    return answer;
  })
);

const audiogramsLive = implement(listAudiograms, (input) =>
  Effect.map(
    page(input, {
      names: named("Audiogram"),
      needsInside: false,
      wanted: () => true,
    }),
    ({ items, next }) => ({ audiograms: items.map(element), ...next })
  )
);

const prescriptionsLive = implement(listVisionPrescriptions, (input) =>
  Effect.map(
    page(input, {
      names: named("VisionPrescription"),
      needsInside: false,
      wanted: () => true,
    }),
    ({ items, next }) => ({ prescriptions: items.map(element), ...next })
  )
);

const hrvLive = implement(listHrvBeats, (input) => {
  const window = inWindow(input);
  return Effect.map(
    page(input, {
      inside: (name) => name === "HeartRateVariabilityMetadataList",
      names: named("Record"),
      needsInside: true,
      wanted: (_name, attrs) => attrs.type === HRV_TYPE && window(attrs),
    }),
    ({ items, next }) => ({
      readings: items.map((item) => ({
        beats: item.children
          .filter((child) => child.path.includes("/"))
          .map((child) => child.attributes),
        record: item.attributes,
      })),
      ...next,
    })
  );
});

const workoutEventsLive = implement(listWorkoutEvents, (input) => {
  const window = inWindow(input);
  return Effect.map(
    page(input, {
      inside: (name) => name === "WorkoutEvent" || name === "WorkoutActivity",
      names: named("Workout"),
      needsInside: true,
      wanted: (_name, attrs) => window(attrs),
    }),
    ({ items, next }) => ({
      workouts: items.map((item) => ({
        events: item.children,
        workout: item.attributes,
      })),
      ...next,
    })
  );
});

const metadataLive = implement(listMetadata, (input) => {
  const window = inWindow(input);
  return Effect.map(
    page(input, {
      inside: (name) => name === "MetadataEntry",
      names: named("Record", "Workout", "Correlation"),
      needsInside: true,
      wanted: (_name, attrs) =>
        window(attrs) &&
        (input.type === undefined ||
          (attrs.type ?? attrs.workoutActivityType) === input.type),
    }),
    ({ items, next }) => ({
      elements: items.map((item) => ({
        attributes: item.attributes,
        element: item.name,
        metadata: item.children.map((child) => ({
          key: child.attributes.key ?? "",
          value: child.attributes.value ?? "",
        })),
      })),
      ...next,
    })
  );
});

/** A type the import does not map onto a kind of the layer. */
const unmapped = (type: string | undefined) =>
  type === undefined || (type !== SLEEP_TYPE && kindOf(type) === undefined);

const otherRecordsLive = implement(listOtherRecords, (input) => {
  const window = inWindow(input);
  return Effect.map(
    page(input, {
      names: named("Record"),
      needsInside: false,
      wanted: (_name, attrs) =>
        window(attrs) &&
        (input.type === undefined
          ? unmapped(attrs.type)
          : attrs.type === input.type),
    }),
    ({ items, next }) => ({ records: items.map(element), ...next })
  );
});

export const reads = [
  characteristicsLive,
  audiogramsLive,
  prescriptionsLive,
  hrvLive,
  workoutEventsLive,
  metadataLive,
  otherRecordsLive,
] as const;
