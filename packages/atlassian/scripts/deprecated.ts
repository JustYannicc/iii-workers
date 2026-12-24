// What Atlassian's documents say of the operations it takes away: until when each works and what to
// use instead, read from the flag and the words of the operation. It goes into
// openapi/deprecated.json, which every description is made with (src/deprecated.ts). It is read from
// the document as Atlassian has it now, also when the tables stay with the pinned one: an end that
// comes nearer is news a caller needs at once.
import { Predicate } from "effect";
import type { Schema } from "effect";

import type { Operation, OperationTable } from "../src/api.ts";
import type { Deprecation } from "../src/deprecated.ts";

/** What a source says by hand, where Atlassian's document names no replacement and its notice does. */
export interface Instead {
  /** The addresses to use instead, as `GET /rest/api/3/search/jql`. */
  readonly use: readonly string[];
  /** Where Atlassian says so. */
  readonly from: string;
}

/** An operation of a table, by what its address and its area are called. */
interface Known {
  readonly address: string;
  readonly anchor: string;
  readonly area: string;
  readonly document: string;
  readonly id: string;
  readonly method: string;
  readonly path: string;
  readonly title: string;
}

const dashed = (words: string) =>
  words
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/gu, "-")
    .replaceAll(/^-|-$/gu, "");

/** Every operation of `tables`, each found by its address, the anchor of its page, or its area. */
export const knownIn = (
  tables: readonly (Pick<OperationTable, "document" | "segment" | "worker"> & {
    readonly base: string;
    readonly operations: readonly (Pick<Operation, "name" | "path" | "tag"> & {
      readonly method: string;
    })[];
  })[]
): Known[] =>
  tables.flatMap(({ base, document, operations, segment, worker }) =>
    operations.map(({ method, name, path, tag }) => ({
      address: `${method} ${path}`,
      anchor: dashed(`api ${path.slice(base.length)} ${method}`),
      area: dashed(tag),
      document,
      id: `${worker}::${segment}::${name}`,
      method,
      path,
      title: `${segment} ${tag}`,
    }))
  );

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];
const MONTH = `(?<month>${MONTHS.join("|")})`;
/** `30 January 2027`, `18th of September 2024`, `June 1, 2026`, `October 2026`. */
const DATES = [
  new RegExp(
    `(?<day>\\d{1,2})(?:st|nd|rd|th)?(?: of)? ${MONTH},? (?<year>20\\d\\d)`,
    "u"
  ),
  new RegExp(`${MONTH} (?<day>\\d{1,2}),? (?<year>20\\d\\d)`, "u"),
  new RegExp(`${MONTH} (?<year>20\\d\\d)`, "u"),
];
/** The first date in `words`, as `2027-01-30`, or `2026-10` where only the month is given. */
const dateIn = (words: string) =>
  DATES.flatMap((form) => {
    const { day, month, year } = form.exec(words)?.groups ?? {};
    if (month === undefined || year === undefined) {
      return [];
    }
    const at = String(MONTHS.indexOf(month) + 1).padStart(2, "0");
    const rest = day === undefined ? [] : [day.padStart(2, "0")];
    return [[year, at, ...rest].join("-")];
  })[0];

/** Words that say the operation itself goes, where a document forgot the flag. */
const ITSELF =
  /\bthis (?:api|endpoint|method|operation|resource) (?:is|was|has been) (?:currently |now )?(?:being removed|deprecated|removed)\b/iu;
const ABOUT = /deprecated|being removed|will be removed/iu;
const ENDS =
  /(?:removed (?:in|on)|stops working (?:from|on)) (?<when>[\w ,]{6,30})/iu;
const SINCE = /deprecated (?:from|since) (?<when>[\w ,]{6,30})/iu;
const YEAR = /\b20\d\d\b/u;
const LINK = /\[(?<label>[^\]]+)\]\((?<target>[^)]*)\)/gu;
const PATH =
  /(?:\b(?<method>GET|POST|PUT|PATCH|DELETE) )?`?(?:(?<inner>GET|POST|PUT|PATCH|DELETE) )?(?<path>\/[\w{}/-]*\w\}?)/gu;

/** What the words after "use" name: one or more functions, an area of them, or something else. */
const insteadIn = (
  words: string,
  own: Pick<Known, "document" | "method">,
  known: readonly Known[]
): Pick<Deprecation, "area" | "instead" | "other"> => {
  const links = [...words.matchAll(LINK)].map(({ groups }) => ({
    label: groups?.label?.trim() ?? "",
    target: groups?.target ?? "",
  }));
  const here = known.toSorted(
    (one, other) =>
      Number(other.document === own.document) -
      Number(one.document === own.document)
  );
  const byAnchor = links.flatMap(({ target }) => {
    const anchor = dashed(target.split("#")[1] ?? "");
    return here.find((each) => each.anchor === anchor)?.id ?? [];
  });
  if (byAnchor.length > 0) {
    return { instead: byAnchor };
  }
  for (const { target } of links) {
    const { area, version } =
      /(?:\/rest\/(?<version>v\d)\/)?api-group-(?<area>[\w-]+)/u.exec(target)
        ?.groups ?? {};
    const there = here.filter((each) => each.area === area);
    // Two documents can have an area of one name; the link says which version it means.
    const found =
      there.find((each) => each.path.includes(`/${version}/`)) ?? there[0];
    if (found !== undefined) {
      return { area: found.title };
    }
  }
  const paths = [...words.replaceAll(LINK, "").matchAll(PATH)];
  const byPath = paths.flatMap(({ groups }) => {
    const there = here.filter(
      (each) =>
        each.document === own.document && each.path.endsWith(groups?.path ?? "")
    );
    const method = groups?.method ?? groups?.inner ?? own.method;
    return (there.find((each) => each.method === method) ?? there[0])?.id ?? [];
  });
  if (byPath.length > 0) {
    return { instead: byPath };
  }
  const [first] = links;
  return first === undefined ? {} : { other: first.label };
};

/** What of an operation says that it goes. */
interface Words {
  readonly deprecated?: Schema.Json;
  readonly description?: Schema.Json;
  readonly summary?: Schema.Json;
}
const asText = (value: Schema.Json | undefined) =>
  Predicate.isString(value) ? value : "";

/** The paragraphs of an operation that say it goes; undefined when it stays. */
const goingWords = ({ deprecated, description, summary }: Words) => {
  const paragraphs = [
    asText(summary),
    ...asText(description)
      .replaceAll(/<\/?\w+>|\*\*/gu, "")
      .split(/\n\s*\n/u),
  ];
  return deprecated === true || paragraphs.some((each) => ITSELF.test(each))
    ? paragraphs.filter((each) => ABOUT.test(each)).join(" ")
    : undefined;
};

/**
 * What the document says of one operation; undefined when it stays. Words with a year this cannot
 * read stop the run, so that no end goes unsaid.
 */
export const deprecationOf = (
  op: Words,
  own: Pick<Known, "address" | "document" | "method">,
  known: readonly Known[],
  today: string,
  byHand?: Instead
): Deprecation | undefined => {
  const about = goingWords(op);
  if (about === undefined) {
    return undefined;
  }
  const words = about.replaceAll(LINK, "$<label>");
  const until = dateIn(ENDS.exec(words)?.groups?.when ?? "");
  const rest = words.replace(ENDS, "").replace(SINCE, "");
  if (YEAR.test(rest)) {
    throw new Error(
      `${own.address}: a date in "${rest.slice(0, 200)}" is not read; teach scripts/deprecated.ts its words`
    );
  }
  const used = /\buse\b(?<rest>.*)$/isu.exec(about)?.groups?.rest ?? "";
  const found = insteadIn(used, own, known);
  const ids = (byHand?.use ?? []).map((address) => {
    const there = known.find((each) => each.address === address);
    if (there === undefined) {
      throw new Error(`${own.address}: ${address} is in no table`);
    }
    return there.id;
  });
  if (byHand !== undefined && Object.keys(found).length > 0) {
    throw new Error(
      `${own.address}: Atlassian's document names what to use instead now; take it out of sources.json`
    );
  }
  return {
    ...found,
    ...(ids.length > 0 && { instead: ids }),
    ...(until !== undefined && { until }),
    ...(until !== undefined &&
      until < today.slice(0, until.length) && { over: true }),
    ...(until === undefined &&
      /being removed/iu.test(words) && { going: true }),
  };
};

/** Every deprecation, by document and by address. */
export type Said = Record<string, Record<string, Deprecation>>;

/** Atlassian can name one that goes too; then what that one names is what to use. */
export const toTheEnd = (said: Said, known: readonly Known[]): Said => {
  const next = (id: string): readonly string[] => {
    const at = known.find((each) => each.id === id);
    return said[at?.document ?? ""]?.[at?.address ?? ""]?.instead ?? [id];
  };
  return Object.fromEntries(
    Object.entries(said).map(([document, operations]) => [
      document,
      Object.fromEntries(
        Object.entries(operations).map(([address, each]) => [
          address,
          each.instead === undefined
            ? each
            : { ...each, instead: each.instead.flatMap(next) },
        ])
      ),
    ])
  );
};
