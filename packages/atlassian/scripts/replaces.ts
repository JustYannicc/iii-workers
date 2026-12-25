// What Atlassian's documents say a write does to what is there and not in the call: that it is
// replaced, overwritten, cleared or set to null, or stays. A summary ("Update sprint") says nothing
// of it, and whoever calls has to know. Those sentences go into openapi/replaces.json, and from
// there into the description of the function (src/replaces.ts). Where Atlassian says it only of a
// field, or not at all, a sentence of ours stands in openapi/sources.json and is marked as ours.
import { Predicate } from "effect";
import type { Schema } from "effect";

/** Words about what a call leaves out or puts in something's place. */
const WORDS = [
  /\b(?:replac(?:e|es|ed|ing)|overwrit\w+|supersed\w+|full (?:replacement|update)|the whole list)\b/iu,
  /\boverrides? (?:all|any|the existing|what)\b|(?<!cannot )\b(?:be|is|are) overridden\b/iu,
  /\bto `?null\b|\bnull`?, the operation assigns\b|\b(?:clear(?:s|ed|ing)|resets|(?:be|is|are) reset|reset to|unset|lost|loses?)\b|^reset\b/iu,
  /\b(?:omit\w*|left out|discard\w*|drop(?:s|ped)|downgrad\w+|unmapped)\b/iu,
  /\b(?:not|aren't|isn't) (?:included|present|specified|provided|supplied|given|passed)\b(?! in the new)/iu,
  /\b(?:remov(?:e|es|ing) all|all\b[^.]{0,60}\bremoved|(?:deselects|removes)\b[^.]{0,80} from all|is removed|is restored|anymore|equivalent to remove)\b/iu,
  /\b(?:delete the existing|deletes it from|also be unassociated|not restore|does not modify the existing)\b/iu,
  // A call that changes what somebody else has not published yet, or a thing of the same id.
  /\b(?:considered as the latest|merged into the draft|is found it is updated)\b/iu,
];
/** What a call replaces stands at another operation, which whoever calls does not read. */
const ELSEWHERE = /\bSee `(?:DELETE|PATCH|POST|PUT) \//u;
/** Sentences with such a word that say nothing of what is there: read, one by one. */
const BESIDE = [
  // Confluence says it of another operation, below adding labels, which modifies none there are.
  /^This will delete the existing labels/u,
  /\bdeprecat/iu,
  /\breplacement API\b/u,
  /\bsunset\b/u,
  /\bsearch and replace\b/u,
  /^Consider using /u,
  /'Confluence Administrator'/u,
  /\banswers 400\b/u,
  /^`operation=/u,
  /^Permissions required:/u,
];

const LINK = /\[(?<label>[^\]]+)\]\([^)]*\)/gu;
/** A full stop ends a sentence, but not within a code's own quotes. */
const QUOTED = /`[^`]*`/gu;
const STOP = "\u0000";

/** The sentences of a description, without what formats them. */
const sentencesOf = (description: string) =>
  description
    .replaceAll(LINK, "$<label>")
    .replaceAll(/<[^>]+>|\*+(?=\S)|(?<=\S)\*+/gu, "")
    .replaceAll(QUOTED, (quoted) => quoted.replaceAll(". ", `.${STOP}`))
    .split(/(?<=[.!?])\s+|\n\s*\n|\n\s*[*-]\s+/u)
    .map((each) =>
      each
        .replaceAll(STOP, " ")
        .replaceAll(/\s+/gu, " ")
        .replace(/^\s*(?:[*-] |Note: )/u, "")
        .trim()
    )
    .filter((each) => each !== "");

/** What a run reads of an operation. */
interface Words {
  readonly description?: Schema.Json;
}

/** A sentence of ours on what a write replaces, where Atlassian says nothing of it. */
export interface Ours {
  readonly says: string;
  /** Sentences of the document it stands for, which mislead by themselves or are untrue here. */
  readonly insteadOf?: readonly string[];
}

/** Sentences of the document whose words of replacing are not about what is there. */
export interface Aside {
  readonly about: string;
  readonly sentences: readonly string[];
}

/** What openapi/sources.json says by hand of one write. */
export interface ByHand {
  readonly aside?: Aside | undefined;
  readonly ours?: Ours | undefined;
}

/** Before a sentence of ours, so that nobody takes it for Atlassian's. */
export const OURS = "In our words:";

/** A sentence that a list or a paragraph ends has no full stop of its own. */
const stopped = (sentence: string) => sentence.replace(/[^.!?:]$/u, "$&.");

/**
 * What the description of a write says of what it replaces: the sentences of the document, then
 * ours; empty when there are none. A document that has such a word only in sentences this leaves
 * out, or that sends to another operation for it, stops the run until a person says it, or names each
 * of those sentences with what it is about. So does what a person said of a sentence that the
 * document no longer has.
 */
export const replacesOf = (
  { description }: Words,
  address: string,
  { aside, ours }: ByHand = {}
): readonly string[] => {
  const sentences = sentencesOf(
    Predicate.isString(description) ? description : ""
  );
  const instead = ours?.insteadOf ?? [];
  const byHand = [...instead, ...(aside?.sentences ?? [])];
  const gone = byHand.find((each) => !sentences.includes(each));
  if (gone !== undefined) {
    throw new Error(
      `${address}: the document no longer says "${gone}"; read it again, and correct ${instead.includes(gone) ? "ours" : "aside"} in sources.json`
    );
  }
  const about = sentences.filter(
    (each) =>
      !byHand.includes(each) &&
      (ELSEWHERE.test(each) || WORDS.some((words) => words.test(each)))
  );
  const elsewhere = about.find((each) => ELSEWHERE.test(each));
  if (elsewhere !== undefined) {
    throw new Error(
      `${address}: "${elsewhere}" sends to another operation. Read that one, and say what it says under ours in sources.json, insteadOf this sentence`
    );
  }
  const said = about.filter(
    (each) => !BESIDE.some((beside) => beside.test(each))
  );
  if (aside !== undefined && said.length > 0) {
    throw new Error(
      `${address}: the document says what the call replaces now; take it out of aside in sources.json`
    );
  }
  if (about.length > 0 && said.length === 0) {
    throw new Error(
      `${address}: "${about[0] ?? ""}" is left out, and nothing else of the document says what the call replaces. Read it: carry it (scripts/replaces.ts), or name it in sources.json, under insteadOf of ours or under aside with what it is about`
    );
  }
  return [
    ...said.map(stopped),
    ...(ours === undefined ? [] : [`${OURS} ${ours.says}`]),
  ];
};

/** What was said by hand of an address that is no write of the document stops the run. */
export const heldByHand = (
  document: string,
  said: readonly string[],
  writes: ReadonlySet<string>
) => {
  const stranger = said.find((address) => !writes.has(address));
  if (stranger !== undefined) {
    throw new Error(
      `${document}: ${stranger} is no write of the document; correct it in sources.json`
    );
  }
};
