// Quieting alarms: a silence keeps alarms from everybody who would hear them, whatever rule they are
// of, so making one and ending one ask the person, and say in one line which alarms.
import { Id } from "connect/service";
import { Schema } from "effect";

import { AskFailure, asking, closed } from "./asking.ts";
import { patternOf } from "./patterns.ts";
import { HOLDS_MARK, holdsMark, leftOut, MARK } from "./secret-names.ts";
import { grafana } from "./service.ts";
import { between } from "./settings.ts";
import { blanked, Matcher } from "./shapes.ts";
import { fitted, isShown, quoted, SHOWN, whole } from "./words.ts";

const { account } = grafana;
const Said = Schema.NonEmptyString;

/** A silence longer than the worker's longestSilenceHours setting allows. Nothing was sent. */
export class SilenceTooLong extends Schema.TaggedError<SilenceTooLong>()(
  "SilenceTooLong",
  { hours: Schema.Int, minutes: Schema.Int }
) {
  override get message() {
    return `A silence may last at most ${this.hours} hours here (the longestSilenceHours setting); ${this.minutes} minutes were asked.`;
  }
}

type Match = typeof Matcher.Type;
const OneMatcher = closed(Matcher);

/**
 * Values no label has, of the kinds labels have: words, an address, a number, one with every letter.
 * A pattern that takes one of them asks for no particular value.
 */
const UNLIKELY = [
  "",
  "~zq:9 \u03A9",
  "qzxv",
  "Kwolp Nurt",
  "JEXON_VUT",
  "ZorbVexNurting",
  "jexon-1",
  "203.0.113.7:9",
  "7",
  "Qwxv jkpz-bdfg.hmtl aceinorsuy_7",
] as const;

/**
 * Whether a matcher leaves only some alerts: it asks for a value. One that asks for any value, for
 * none, or only for another than one, leaves nearly all of them.
 */
const narrows = ({ equal = true, regex = false, value }: Match) => {
  if (!equal) {
    return false;
  }
  if (!regex) {
    return value !== "";
  }
  const matches = patternOf(value);
  return !UNLIKELY.some((unlikely) => matches?.(unlikely) === true);
};

const SIGNS = {
  "false false": "is not",
  "false true": "does not match",
  "true false": "is",
  "true true": "matches",
} as const;

/** A pattern a read left a part out of: whether it asks for a value nobody can tell from here. */
const isHidden = ({ regex = false, value }: Match) => regex && holdsMark(value);
const isOf = (matchers: readonly Match[]) => {
  if (matchers.some((one) => !isHidden(one) && narrows(one))) {
    return "every alert";
  }
  return matchers.some(isHidden)
    ? "what may be ALL ALERTS, those"
    : "ALL ALERTS";
};

/** The alerts a silence covers, every condition whole. */
export const covers = (matchers: readonly Match[]) => {
  // Each is a character at least: with more of them no line fits.
  const conditions = matchers
    .slice(0, SHOWN)
    .map(
      ({ equal = true, name, regex = false, value }) =>
        `${whole(name)} ${SIGNS[`${equal} ${regex}` as const]} ${value === MARK ? "a value left out here" : `${whole(value)}${leftOut(value)}`}`
    )
    .join(" and ");
  // Nor is it asked what one that does not fit covers.
  return `${isShown(conditions) ? isOf(matchers) : "every alert"} whose ${conditions}`;
};

const unreadable = (matchers: readonly Match[]) =>
  isShown(covers(matchers)) &&
  matchers.some(
    ({ regex, value }) => regex === true && patternOf(value) === undefined
  )
    ? "a matcher's value is no regular expression that can be read here, so what it silences cannot be said. In a class, write \\] and \\["
    : undefined;

export const { contract: createSilence, describe: describeCreateSilence } =
  asking({
    title: "Silence alerts",
    description:
      "Silences alerts: those whose labels match every matcher send no notifications, to anybody, until the silence ends. Starts now.",
    error: Schema.Union([AskFailure, SilenceTooLong]),
    id: "grafana::silences::create",
    input: Schema.Struct({
      account,
      comment: Said.annotate({ description: "Why." }),
      createdBy: Schema.optionalKey(
        Said.annotate({
          description:
            "Who it says made it. The worker's silenceAuthor setting unless given.",
        })
      ),
      matchers: Schema.Array(OneMatcher).check(Schema.isMinLength(1)).annotate({
        description:
          "Labels an alert must have, such as alertname. An alert from grafana::alerts::list carries its labels.",
      }),
      minutes: between(1, 60 * 24 * 90).annotate({
        description:
          "How long it lasts. At most the worker's longestSilenceHours setting.",
      }),
    }),
    line: (input) => {
      const covered = covers(input.matchers);
      return fitted(
        (most) =>
          `Silence ${covered} in Grafana for ${input.minutes} minutes: NOBODY is told of them. Comment ${quoted(input.comment, most)}, signed ${input.createdBy === undefined ? "as set in iii" : whole(input.createdBy)}`,
        input.account
      );
    },
    output: Schema.Struct({
      endsAt: Schema.String,
      id: Schema.String.annotate({
        description: "The silence's id, for grafana::silences::expire.",
      }),
    }),
    wrong: ({ comment, createdBy, matchers }) =>
      holdsMark(JSON.stringify([comment, createdBy, matchers]))
        ? HOLDS_MARK
        : unreadable(matchers),
  });

const NOW =
  "as Grafana has it now (grafana::api::get, /api/alertmanager/grafana/api/v2/silence/<id>). Give [blank] where that says it: the silence is then held to its id and to all that is not left out. The person reads it when approving, and nothing changes when it is otherwise.";

export const { contract: expireSilence, describe: describeExpireSilence } =
  asking({
    title: "End a silence",
    description:
      "Ends a silence now, so the alerts it covered notify again. What it was comes back in before, to make it again, unless a value of it is left out there.",
    error: AskFailure,
    id: "grafana::silences::expire",
    input: Schema.Struct({
      account,
      comment_now: Schema.String.annotate({
        description: `The silence's comment, ${NOW}`,
      }),
      id: Id.annotate({
        description:
          "The silence's id, from grafana::silences::create or an alert's silencedBy.",
      }),
      matchers_now: Schema.Array(OneMatcher)
        .check(Schema.isMinLength(1))
        .annotate({ description: `What it silences, ${NOW}` }),
    }),
    line: (input) => {
      const covered = covers(input.matchers_now);
      return fitted(
        (most) =>
          `End the Grafana silence ${quoted(input.comment_now, most)} (${input.id})${leftOut(input.comment_now)} now: people are told again of ${covered}`,
        input.account
      );
    },
    output: Schema.Struct({
      blanked,
      before: Schema.Struct({
        comment: Schema.String,
        endsAt: Schema.String,
        matchers: Schema.Array(Matcher),
      }),
      id: Schema.String,
    }),
  });
