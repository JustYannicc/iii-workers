// What an update takes away without naming it: Google replaces a part of an item whole, and what
// the update leaves out of that part is gone.
import { Schema } from "effect";

import { masked, valueAt } from "./change.ts";
import type { Gone, GonePart } from "./contracts/gone.ts";
import { canGiveBack, namedIn, QUESTION, VIDEO } from "./contracts/requests.ts";
import type { Changing } from "./contracts/requests.ts";
import type { ItemNow } from "./google.ts";

type Json = typeof Schema.Json.Type;

const isList = Schema.is(Schema.Array(Schema.Json));
const isText = Schema.is(Schema.String);

const listAt = (from: Json, path: string) => {
  const list = valueAt(from, path);
  return isList(list) ? list : [];
};
const textAt = (from: Json, path: string) => {
  const words = valueAt(from, path);
  return isText(words) ? words : "";
};
/** Whether something is there: what is false or empty is as good as left out. */
const isThere = (from: Json, path: string) => {
  const value = valueAt(from, path);
  return value !== null && value !== false && value !== "";
};
const missingFrom = (some: readonly string[], all: readonly string[]) =>
  all.filter((each) => !some.includes(each));

/** The parts at these paths that are there now and that the update says nothing of. */
const leftOut = (
  now: Json,
  next: Json,
  parts: readonly (readonly [GonePart, string])[]
) =>
  parts.flatMap(([part, path]) =>
    isThere(now, path) && valueAt(next, path) === null ? [part] : []
  );

const optionsOf = (choice: Json) => {
  const options = listAt(choice, "options").map((option) => ({
    isLeading:
      isThere(option, "goToAction") || isThere(option, "goToSectionId"),
    isOther: isThere(option, "isOther"),
    value: textAt(option, "value"),
  }));
  return {
    named: options.filter(({ isOther }) => !isOther),
    other: options.find(({ isOther }) => isOther),
  };
};

const choicesGone = (now: Json, next: Json): Gone => {
  const had = optionsOf(now);
  const gets = optionsOf(next);
  const parts: readonly GonePart[] = [
    ...(had.other !== undefined && gets.other === undefined
      ? (["other_choice"] as const)
      : []),
    ...(had.other?.isLeading === true && gets.other?.isLeading === false
      ? (["other_choice_lead"] as const)
      : []),
    ...leftOut(now, next, [["shuffle", "shuffle"]]),
  ];
  return {
    choices: missingFrom(
      gets.named.map(({ value }) => value),
      had.named.map(({ value }) => value)
    ),
    leads: had.named
      .filter(
        (one) =>
          one.isLeading &&
          gets.named.some(
            ({ isLeading, value }) => value === one.value && !isLeading
          )
      )
      .map(({ value }) => value),
    parts,
  };
};

const FEEDBACK = [
  ["feedback", "generalFeedback"],
  ["feedback_when_right", "whenRight"],
  ["feedback_when_wrong", "whenWrong"],
] as const;

const linksIn = (grading: Json, feedback: string) =>
  listAt(grading, `${feedback}.material`).flatMap((material) => [
    {
      address: textAt(material, "link.uri"),
      isNamed: isThere(material, "link.displayText"),
    },
    {
      address: textAt(material, "video.youtubeUri"),
      isNamed: isThere(material, "video.displayText"),
    },
  ]);

const gradingGone = (now: Json, next: Json): Gone => {
  const links = FEEDBACK.flatMap(([, feedback]) => {
    const gets = linksIn(next, feedback);
    return linksIn(now, feedback).flatMap((link) =>
      link.address === ""
        ? []
        : [
            {
              ...link,
              stays: gets.filter(({ address }) => address === link.address),
            },
          ]
    );
  });
  const answersOf = (grading: Json) =>
    listAt(grading, "correctAnswers.answers").map((answer) =>
      textAt(answer, "value")
    );
  return {
    links: links.flatMap(({ address, stays }) =>
      stays.length === 0 ? [address] : []
    ),
    parts: [
      ...leftOut(now, next, FEEDBACK),
      ...(links.some(
        ({ isNamed, stays }) =>
          isNamed && stays.length > 0 && !stays.some((each) => each.isNamed)
      )
        ? (["link_name"] as const)
        : []),
    ],
    right_answers: missingFrom(answersOf(next), answersOf(now)),
  };
};

/** What Google replaces whole, and what of it an update can leave out. */
const WHOLE = [
  [`${QUESTION}choiceQuestion`, choicesGone],
  [
    `${QUESTION}dateQuestion`,
    (now, next) => ({
      parts: leftOut(now, next, [
        ["time", "includeTime"],
        ["year", "includeYear"],
      ]),
    }),
  ],
  [`${QUESTION}grading`, gradingGone],
  [
    `${QUESTION}scaleQuestion`,
    (now, next) => ({
      parts: leftOut(now, next, [
        ["low_label", "lowLabel"],
        ["high_label", "highLabel"],
      ]),
    }),
  ],
  [
    `${VIDEO}video`,
    (now, next) => ({
      parts: leftOut(now, next, [
        ["video_alignment", "properties.alignment"],
        ["video_width", "properties.width"],
      ]),
    }),
  ],
] as const satisfies readonly (readonly [
  string,
  (now: Json, next: Json) => Gone,
])[];

/** Exactly what goes from an item as it is now when an update takes its place. */
export const goneBy = (
  item: ItemNow,
  { item: changes, updateMask: mask }: Changing
): Gone => {
  const each = WHOLE.flatMap(([field, goes]): readonly Gone[] => {
    const now = valueAt(item, field);
    // A grading the mask names and the update does not give is taken off whole.
    if (now === null || !namedIn(mask).includes(field)) {
      return [];
    }
    const next = valueAt(changes, field);
    const { updateMask, values } = masked(item, [field]);
    return [
      goes(now, next),
      canGiveBack({ item: values, updateMask })
        ? {}
        : { parts: ["something_else"] },
    ];
  });
  return {
    choices: each.flatMap(({ choices = [] }) => choices),
    leads: each.flatMap(({ leads = [] }) => leads),
    links: each.flatMap(({ links = [] }) => links),
    parts: each.flatMap(({ parts = [] }) => parts),
    right_answers: each.flatMap(({ right_answers = [] }) => right_answers),
  };
};

const LISTS = ["choices", "leads", "links", "parts", "right_answers"] as const;

/** Whether two say that the same goes, in any order. */
export const isSameGone = (one: Gone, other: Gone) =>
  LISTS.every((list) => {
    const [some = [], all = []] = [one[list], other[list]];
    return (
      missingFrom(some, all).length === 0 && missingFrom(all, some).length === 0
    );
  });
