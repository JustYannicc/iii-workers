// What an import or a read takes in before it stops, so a hostile or broken file costs bounded
// time and memory. The XML read and the records are settings (`max_xml_mib`, `read_max_mib`,
// `max_records`): a real export's size depends on the person's history. The rest are constants no
// Apple export comes near.
import type { FailureCode } from "./contracts.ts";

/** One text node, comment, CDATA section or DOCTYPE, in characters. Apple writes only whitespace. */
export const MAX_TEXT = 1024 * 1024;
/**
 * One attribute value, tag name, attribute name or processing instruction's target, in
 * characters. Apple's longest, device descriptions, are a few hundred.
 */
export const MAX_ATTRIBUTE = 4096;
/** How deep elements nest. Apple's go four deep (HealthData, Workout, WorkoutActivity, WorkoutEvent). */
export const MAX_DEPTH = 16;
/** Attributes on one element. Apple's widest, a vision prescription's eye or an audiogram's point, has about twenty. */
export const MAX_ATTRIBUTES = 64;
/**
 * Sleep spans held until the end, in typed arrays (sleep.ts): 1 million measured 21 MiB held and
 * 24 MiB at the peak, sorted in place and leaving night by night (tests/memory.test.ts). A Watch
 * that records stages writes a few dozen spans a night, about 15,000 a year: a decade of two
 * sources that record stages is about 300,000, a third of this.
 */
export const MAX_SLEEP_SPANS = 1_000_000;
/** Spans in one night of one source; a night with more is skipped and counted. A real night has a few dozen. */
export const MAX_NIGHT_SPANS = 5000;
/** Sources of sleep, by app and device. A person has a handful: a Watch, a phone, a ring, an app or two. */
export const MAX_SLEEP_SOURCES = 1000;
/** WorkoutStatistics types kept for one workout; more are counted as left. Apple writes about a dozen. */
export const MAX_WORKOUT_STATISTICS = 256;
/** XML files in a zip that may be the export. Apple's zip has one, export.xml; its CDA is not one. */
export const MAX_XML_FILES = 16;
/**
 * Characters one page of a read answers with, counting each attribute's name and value and a
 * little for each element and attribute. A page that would pass it ends early, with next_offset;
 * one element that passes it alone fails. Apple's largest elements, an HRV reading with its beats
 * or a workout with its laps, are tens of thousands.
 */
export const MAX_PAGE_CHARACTERS = 4 * 1024 * 1024;
/**
 * Compressed bytes handed to the unzip at once. What one piece inflates to is queued as text until
 * it is parsed, and deflate inflates at most 1032 times, so 16 KiB in is at most about 16.5 MiB of
 * XML held at once.
 */
export const ZIP_PIECE = 16 * 1024;
/** Characters handed to the XML parser at once, so the buffers above are checked often. */
export const XML_PIECE = 64 * 1024;

/** A cap was hit: the import stops, with a code and a sentence. */
export class LimitExceededError extends Error {
  override readonly name = "LimitExceededError";
  readonly code: FailureCode;
  constructor(code: FailureCode, message: string) {
    super(message);
    this.code = code;
  }
}

/** What bounds the XML one pass reads: an import's `max_xml_mib`, or a read's `read_max_mib`. */
export interface XmlBudget {
  readonly bytes: number;
  readonly setting: "max_xml_mib" | "read_max_mib";
}

export const inflatedTooLarge = (budget: XmlBudget) =>
  new LimitExceededError(
    "inflated_too_large",
    `The export's XML is larger than ${Math.floor(budget.bytes / 1024 / 1024)} MiB, the ${budget.setting} setting. A zip that inflates far beyond any export is refused this way; if this is a real export, raise ${budget.setting} and try again.`
  );

export const textTooLarge = () =>
  new LimitExceededError(
    "text_too_large",
    `A text node, comment or DOCTYPE in the export is longer than ${MAX_TEXT} characters; Apple writes none. This is not an Apple Health export, or it is damaged.`
  );

export const attributeTooLarge = () =>
  new LimitExceededError(
    "attribute_too_large",
    `An attribute value, a name or a processing instruction's target in the export is longer than ${MAX_ATTRIBUTE} characters; Apple writes none. This is not an Apple Health export, or it is damaged.`
  );

export const entityDeclared = () =>
  new LimitExceededError(
    "entity_declared",
    "The export's DOCTYPE declares an entity (<!ENTITY); Apple's never does, and entities are never expanded. This is not an Apple Health export as the Health app writes it."
  );

export const tooDeep = () =>
  new LimitExceededError(
    "too_deep",
    `Elements in the export nest more than ${MAX_DEPTH} deep; Apple's nest four. This is not an Apple Health export, or it is damaged.`
  );

export const tooManyAttributes = () =>
  new LimitExceededError(
    "too_many_attributes",
    `An element in the export has more than ${MAX_ATTRIBUTES} attributes; Apple's widest has about twenty. This is not an Apple Health export, or it is damaged.`
  );

export const tooManyRecords = (max: number) =>
  new LimitExceededError(
    "too_many_records",
    `The export holds more than ${max} records, the max_records setting. If this is a real export, raise max_records and import it again.`
  );

export const tooManyXmlFiles = () =>
  new LimitExceededError(
    "too_many_xml_files",
    `The zip holds more than ${MAX_XML_FILES} XML files that may be the export; Apple's holds one, export.xml. This is not an Apple Health export as the Health app writes it.`
  );

export const tooManySleepSources = () =>
  new LimitExceededError(
    "sleep_too_large",
    `The export holds sleep from more than ${MAX_SLEEP_SOURCES} sources (an app on a device each); a person has a handful. Skip sleep with the skip_types setting (HKCategoryTypeIdentifierSleepAnalysis) to import the rest.`
  );

export const sleepTooLarge = () =>
  new LimitExceededError(
    "sleep_too_large",
    `The export holds more than ${MAX_SLEEP_SPANS} sleep spans, which are held to the last byte to be grouped into nights; years of nightly stages from two sources are a third of that. Skip them with the skip_types setting (HKCategoryTypeIdentifierSleepAnalysis) to import the rest.`
  );
