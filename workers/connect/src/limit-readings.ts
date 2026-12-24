// What an answer says is left of a service's limits: its rate-limit headers, and the figures a
// service's description points at in the body (api.limits). Only numbers and times are read, from
// answers a request got anyway. Nothing here asks a service for anything.
import { Schema, Struct } from "effect";

import type { LimitReading, Service } from "./contracts.ts";
import { at as valueAt, isNumber, isText } from "./json-pointer.ts";
import type { Json } from "./json-pointer.ts";

type Reading = typeof LimitReading.Type;
type MutableReading = { -readonly [K in keyof Reading]: Reading[K] };
type Unit = Reading["unit"];
type Declared = Exclude<NonNullable<Service["api"]["limits"]>, "none">;
type HeaderLimit = NonNullable<Declared["headers"]>[number];
type CountHeaders = Exclude<HeaderLimit, { readonly field: string }>;
type FieldHeaders = Extract<HeaderLimit, { readonly field: string }>;
type AnswerLimit = NonNullable<Declared["answers"]>[number];
type Headers = Readonly<Record<string, string>>;

/** The answer of one request, as it arrived. */
export interface Answered {
  readonly body: unknown;
  readonly headers: Headers;
  /** The path as the request named it. */
  readonly path: string;
  /** As connect judges it: a failure said in the body of a 200 is one. */
  readonly status: number;
}

const isJson = Schema.is(Schema.Json);

const SECOND = 1000;
const DAY = 86_400_000;
/** A reset further away than this is no reset anyone plans by. */
const FURTHEST = 400 * DAY;
/** The most readings one answer gives. */
const MOST = 8;
/** A limit that renews sooner is over before anyone reads of it: a burst of one second. */
const SHORTEST = 60;
/** The longest window a reading holds (contracts.ts): a longer one is no window. */
const LONGEST = 31_622_400;

const AMOUNT = /^\d{1,15}(?:\.\d{1,6})?$/u;

const amount = (raw: Json | undefined): number | undefined => {
  if (isNumber(raw)) {
    return raw >= 0 ? raw : undefined;
  }
  const text = isText(raw) ? raw.trim() : "";
  return AMOUNT.test(text) ? Number(text) : undefined;
};

/**
 * A moment, in Unix milliseconds. A number is told apart by its size: milliseconds, seconds since
 * 1970, or (in a header alone) seconds from now. Nothing a limit counts in lies between the three.
 */
const moment = (
  raw: Json | undefined,
  now: number,
  mayBeDelay: boolean
): number | undefined => {
  const number = amount(raw);
  let found: number;
  if (number === undefined) {
    // A date without its zone would be read in this machine's own.
    found =
      isText(raw) && /(?:Z|GMT|[+-]\d{2}:?\d{2})$/u.test(raw.trim())
        ? Date.parse(raw)
        : Number.NaN;
  } else if (number >= 1e11) {
    found = number;
  } else if (number >= 1e9) {
    found = number * SECOND;
  } else {
    found = mayBeDelay ? now + number * SECOND : Number.NaN;
  }
  return Number.isFinite(found) && found > now - DAY && found < now + FURTHEST
    ? Math.round(found)
    : undefined;
};

interface Figures {
  readonly counts?: Reading["counts"] | undefined;
  readonly every_seconds?: number | undefined;
  readonly included?: number | undefined;
  readonly limit?: number | undefined;
  readonly name: string;
  readonly period_end?: number | undefined;
  readonly remaining?: number | undefined;
  readonly resets_at?: number | undefined;
  readonly unit: Unit;
  readonly used?: number | undefined;
}

/** The whole and what is left of it, worked out from what the figures do name. */
const amounts = ({ limit: cap, remaining: left, used }: Figures) => {
  // What was used and what is left make the whole, where no limit is named.
  const whole =
    cap ?? (used === undefined || left === undefined ? undefined : used + left);
  // A limit of nothing is how several vendors say there is none.
  const limit = whole === undefined || whole <= 0 ? undefined : whole;
  const remaining =
    left ??
    (limit === undefined || used === undefined
      ? undefined
      : Math.max(0, limit - used));
  // Two figures that do not fit together are of two different limits: only what is left is kept.
  return {
    limit: limit !== undefined && (remaining ?? 0) <= limit ? limit : undefined,
    remaining,
    // Said only where nothing better is known.
    used: remaining === undefined ? used : undefined,
  };
};

const aboveZero = (value: number | undefined) =>
  value !== undefined && value > 0 ? value : undefined;

const windowOf = (seconds: number | undefined) =>
  seconds !== undefined &&
  Number.isInteger(seconds) &&
  seconds > 0 &&
  seconds <= LONGEST
    ? seconds
    : undefined;

/** The reading of some figures, or none when they name no amount. */
const readingOf = (figures: Figures, now: number): Reading | undefined => {
  const { limit, remaining, used } = amounts(figures);
  if (limit === undefined && remaining === undefined && used === undefined) {
    return undefined;
  }
  const reading: MutableReading = {
    name: figures.name,
    observed_at: now,
    unit: figures.unit,
  };
  if (figures.counts !== undefined) {
    reading.counts = figures.counts;
  }
  const known = {
    every_seconds: windowOf(figures.every_seconds),
    included: aboveZero(figures.included),
    limit,
    period_end: figures.period_end,
    remaining,
    resets_at: figures.resets_at,
    used,
  };
  for (const key of Struct.keys(known)) {
    const value = known[key];
    if (value !== undefined) {
      reading[key] = value;
    }
  }
  return reading;
};

/** A name out of a header is a key here and never shown: small words and digits only. */
const plainName = (raw: string | undefined): string | undefined => {
  const name = raw?.trim().toLowerCase();
  return name !== undefined && /^[a-z0-9_. -]{1,40}$/u.test(name)
    ? name
    : undefined;
};

/** `100`, or `100, 100;w=60`, whose window is the one of the limit in force. */
const limitAndWindow = (raw: string | undefined) => {
  const first = raw?.split(/[,;]/u)[0];
  const limit = amount(first);
  const window =
    limit === undefined
      ? undefined
      : new RegExp(`(?:^|,)\\s*${limit}\\s*;\\s*w=(\\d{1,9})`, "u").exec(
          raw ?? ""
        )?.[1];
  return { every_seconds: amount(window), limit };
};

const PREFIXES = ["x-ratelimit-", "ratelimit-", "x-rate-limit-"] as const;

/** The three spellings of one header per figure, as GitHub, GitLab and many others send them. */
const fromFamilies = (headers: Headers, now: number): readonly Figures[] => {
  for (const prefix of PREFIXES) {
    const { every_seconds, limit } = limitAndWindow(headers[`${prefix}limit`]);
    const remaining = amount(headers[`${prefix}remaining`]);
    if (limit !== undefined && remaining !== undefined) {
      return [
        {
          every_seconds,
          limit,
          name: plainName(headers[`${prefix}resource`]) ?? "requests",
          remaining,
          resets_at: moment(headers[`${prefix}reset`], now, true),
          unit: "requests",
        },
      ];
    }
  }
  return [];
};

const ITEM = /"(?<name>[^"]{1,64})"(?<params>(?:\s*;\s*[a-z]+=[^;,]{1,64})*)/gu;

/** The items of the IETF's RateLimit and RateLimit-Policy fields: `"day";r=50;t=30`. */
const items = (raw: string | undefined) =>
  new Map(
    [...(raw ?? "").matchAll(ITEM)].flatMap(({ groups }) => {
      const name = plainName(groups?.name);
      return name === undefined
        ? []
        : [
            [
              name,
              new Map(
                (groups?.params ?? "")
                  .split(";")
                  .map((part) => part.trim().split("="))
                  .map(([key = "", value = ""]) => [key, value] as const)
              ),
            ] as const,
          ];
    })
  );

const COMMON_FIELD = { field: "ratelimit", policy: "ratelimit-policy" };

/** One reading for each limit the field or its policy names. Some leave out a count not yet low. */
const fromField = (
  { counts: of, field, policy, unit }: FieldHeaders,
  headers: Headers,
  now: number
): readonly Figures[] => {
  const policies = items(headers[policy]);
  const counts = items(headers[field]);
  return [...new Set([...counts.keys(), ...policies.keys()])].flatMap(
    (name) => {
      const whole = policies.get(name);
      const count = counts.get(name);
      const every = amount(whole?.get("w"));
      if (every !== undefined && every < SHORTEST) {
        return [];
      }
      return {
        counts: of,
        every_seconds: every,
        limit: amount(whole?.get("q")),
        name,
        remaining: amount(count?.get("r")),
        resets_at: moment(count?.get("t"), now, true),
        // The field's own default. Its other units are bytes and connections at once.
        unit:
          unit ??
          (whole?.get("qu") === '"content-bytes"' ? "bytes" : "requests"),
      };
    }
  );
};

const fromCounts = (
  declared: CountHeaders,
  headers: Headers,
  now: number
): Figures => {
  const read = (name: string | undefined) =>
    name === undefined ? undefined : headers[name];
  const limit = limitAndWindow(read(declared.limit));
  return {
    counts: declared.counts,
    every_seconds: declared.every_seconds ?? limit.every_seconds,
    limit: limit.limit,
    name: plainName(read(declared.name_from)) ?? declared.name,
    remaining: amount(read(declared.remaining)),
    resets_at: moment(read(declared.resets), now, true),
    unit: declared.unit ?? "requests",
    used: amount(read(declared.used)),
  };
};

const fromAnswer = (
  declared: AnswerLimit,
  body: Json,
  now: number
): Figures => {
  const read = (pointer: string | undefined) =>
    pointer === undefined ? undefined : valueAt(body, pointer);
  return {
    counts: declared.counts,
    every_seconds: declared.every_seconds,
    included: amount(read(declared.included)),
    limit: amount(read(declared.limit)),
    name: declared.name,
    period_end: moment(read(declared.period_end), now, false),
    remaining: amount(read(declared.remaining)),
    resets_at: moment(read(declared.resets_at), now, false),
    unit: declared.unit,
    used: amount(read(declared.used)),
  };
};

/** What one place of an answer says: one figure of its body, or its headers together. */
export interface Said {
  /** The place, the same in every answer that has it. */
  readonly from: string;
  /** Nothing where a figure of the body is not there, or does not hold for this account. */
  readonly readings: readonly Reading[];
}

const HEADERS = "headers";

/**
 * The figures of a body: each says something at its own path, if only that it is not there now. The
 * body of a failure is not that answer, so it says nothing and takes nothing back.
 */
const saidInBody = (
  declared: readonly AnswerLimit[],
  { body, path, status }: Answered,
  now: number
): readonly Said[] => {
  const here = declared.filter((each) => each.path === path);
  return here.length === 0 || status < 200 || status > 299 || !isJson(body)
    ? []
    : here.map((each) => {
        const { name, only_if: only } = each;
        const holds = only === undefined || valueAt(body, only.at) === only.is;
        const reading = holds
          ? readingOf(fromAnswer(each, body, now), now)
          : undefined;
        return {
          from: `${path} ${name}`,
          readings: reading === undefined ? [] : [reading],
        };
      });
};

/**
 * What an answer says is left. A service that names its own headers is read by them alone, any
 * other by the headers most services share. One that publishes none is not read: a proxy in front of
 * it can send such headers of its own.
 */
export const readingsIn = (
  service: Pick<Service, "api">,
  answer: Answered,
  now: number
): readonly Said[] => {
  const { limits } = service.api;
  if (limits === "none") {
    return [];
  }
  const { headers } = answer;
  const figures =
    limits?.headers === undefined
      ? [
          ...fromField(COMMON_FIELD, headers, now),
          ...fromFamilies(headers, now),
        ]
      : limits.headers.flatMap((declared) =>
          "field" in declared
            ? fromField(declared, headers, now)
            : [fromCounts(declared, headers, now)]
        );
  const found = new Map<string, Reading>();
  for (const each of figures) {
    const reading = readingOf(each, now);
    if (reading !== undefined && !found.has(each.name)) {
      found.set(each.name, reading);
    }
  }
  const inBody = saidInBody(limits?.answers ?? [], answer, now);
  // Headers that say nothing this time take nothing back: many answers have none.
  return found.size === 0
    ? inBody
    : [
        ...inBody,
        { from: HEADERS, readings: [...found.values()].slice(0, MOST) },
      ];
};
