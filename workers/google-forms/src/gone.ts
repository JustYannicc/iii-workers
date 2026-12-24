// What an update takes away without naming it: Google replaces a part of an item whole, and what
// the update leaves out of that part is gone.
import { Schema } from "effect";

import { asksOf } from "./api.ts";
import { masked, valueAt } from "./change.ts";
import type { Gone, GonePart, LongList } from "./contracts/gone.ts";
import {
  canGiveBack,
  leavesChoices,
  namedIn,
  QUESTION,
  VIDEO,
} from "./contracts/requests.ts";
import type {
  ChangedItem,
  Changing,
  NamedRequest,
} from "./contracts/requests.ts";
import type { ItemNow } from "./google.ts";

type Json = typeof Schema.Json.Type;
type Update = Extract<NamedRequest, { readonly updateItem: object }>;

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
/** Whether an update leaves something out: a text given empty is as good as that. */
const isLeftOut = (from: Json, path: string) =>
  valueAt(from, path) === null || valueAt(from, path) === "";
/** Those of `all` that `some` does not have, each counted as often as it is there. */
const without = (all: readonly string[], some: readonly string[]) => {
  const left = [...some];
  return all.filter((each) => {
    const at = left.indexOf(each);
    if (at !== -1) {
      left.splice(at, 1);
    }
    return at === -1;
  });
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
    isThere(now, path) && isLeftOut(next, path) ? [part] : []
  );

const optionsOf = (choice: Json) => {
  const options = listAt(choice, "options").map((option) => ({
    hasImage: isThere(option, "image"),
    isLeading:
      isThere(option, "goToAction") || isThere(option, "goToSectionId"),
    isOther: isThere(option, "isOther"),
    leadsTo: `${textAt(option, "goToAction")} ${textAt(option, "goToSectionId")}`,
    value: textAt(option, "value"),
  }));
  return {
    all: options,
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
    choices: without(
      had.named.map(({ value }) => value),
      gets.named.map(({ value }) => value)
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

const answersOf = (grading: Json) =>
  listAt(grading, "correctAnswers.answers").map((answer) =>
    textAt(answer, "value")
  );
const SCORING = ["automatic_scoring"] as const satisfies readonly GonePart[];

/**
 * The right answers nobody can give once the choices are others, where the grading is not given
 * again: Google does not say what becomes of them.
 */
const answersGone = (item: ItemNow, choice: Json): Gone => {
  const valuesOf = (from: Json) =>
    optionsOf(from).named.map(({ value }) => value);
  const had = valuesOf(valueAt(item, `${QUESTION}choiceQuestion`));
  const right = answersOf(valueAt(item, `${QUESTION}grading`)).filter(
    (answer) => had.includes(answer)
  );
  const right_answers = missingFrom(valuesOf(choice), right);
  return {
    parts:
      right.length > 0 && right_answers.length === right.length ? SCORING : [],
    right_answers,
  };
};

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

const hasFeedback = (grading: Json, feedback: string) =>
  isThere(grading, `${feedback}.text`) ||
  listAt(grading, `${feedback}.material`).length > 0;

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
  return {
    links: links.flatMap(({ address, stays }) =>
      stays.length === 0 ? [address] : []
    ),
    parts: [
      ...(answersOf(now).length > 0 && answersOf(next).length === 0
        ? SCORING
        : []),
      ...FEEDBACK.flatMap(([part, feedback]) =>
        hasFeedback(now, feedback) && !hasFeedback(next, feedback) ? [part] : []
      ),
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

/** What of a question's choices goes with it when it becomes one of another field. */
const leadsGone = (item: ItemNow, changes: ChangedItem): Gone => ({
  parts:
    leavesChoices(changes, asksOf(item)) &&
    optionsOf(valueAt(item, `${QUESTION}choiceQuestion`)).all.some(
      ({ isLeading }) => isLeading
    )
      ? ["choice_leads"]
      : [],
});

/** Exactly what goes from an item as it is now when an update takes its place. */
export const goneBy = (
  item: ItemNow,
  { item: changes, updateMask: mask }: Changing
): Gone => {
  const fields = namedIn(mask);
  const choice = valueAt(changes, `${QUESTION}choiceQuestion`);
  const replaced = WHOLE.flatMap(([field, goes]): readonly Gone[] => {
    const now = valueAt(item, field);
    // A grading the mask names and the update does not give is taken off whole.
    if (now === null || !fields.includes(field)) {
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
  const each = [
    ...replaced,
    leadsGone(item, changes),
    choice === null || fields.includes(`${QUESTION}grading`)
      ? {}
      : answersGone(item, choice),
  ];
  return {
    choices: each.flatMap(({ choices = [] }) => choices),
    leads: each.flatMap(({ leads = [] }) => leads),
    links: each.flatMap(({ links = [] }) => links),
    parts: each.flatMap(({ parts = [] }) => parts),
    right_answers: each.flatMap(({ right_answers = [] }) => right_answers),
  };
};

const LISTS = ["choices", "leads", "links", "parts", "right_answers"] as const;

/** The lists in which two do not say that the same goes, in any order. */
const otherLists = (one: Gone, other: Gone) =>
  LISTS.filter((list) => {
    const [some = [], all = []] = [one[list], other[list]];
    // A choice can be there twice; anything else is named once, however often it goes.
    return list === "choices"
      ? without(some, all).length > 0 || without(all, some).length > 0
      : missingFrom(some, all).length > 0 || missingFrom(all, some).length > 0;
  });

/** Which choices of an update are new or lead elsewhere, and whether the others change places. */
export const listedBy = (item: ItemNow, changes: ChangedItem): LongList => {
  const field = `${QUESTION}choiceQuestion`;
  const left = optionsOf(valueAt(item, field)).all.map((option, place) => ({
    ...option,
    place,
  }));
  const stays: number[] = [];
  const fresh = optionsOf(valueAt(changes, field)).all.flatMap(
    ({ hasImage, isLeading, isOther, leadsTo, value }, place) => {
      const at = left.findIndex(
        (one) => one.isOther === isOther && one.value === value
      );
      const [same] = at === -1 ? [] : left.splice(at, 1);
      // Where one that stays no longer leads anywhere is among what goes.
      if (
        same === undefined ||
        hasImage ||
        (isLeading && same.leadsTo !== leadsTo)
      ) {
        return [place];
      }
      stays.push(same.place);
      return [];
    }
  );
  return {
    new: fresh,
    reordered: stays.some((place, at) => place < (stays[at - 1] ?? 0)),
  };
};

const isSameList = (one: LongList, other: LongList) =>
  one.reordered === other.reordered &&
  one.new.length === other.new.length &&
  one.new.every((place) => other.new.includes(place));

/** What a call says otherwise than an update of the item would do, by the names it has there. */
export const saidOtherwise = (
  item: ItemNow,
  {
    gone = {},
    long_list,
    updateItem,
  }: Pick<Update, "gone" | "long_list" | "updateItem">
) => [
  ...otherLists(gone, goneBy(item, updateItem)),
  ...(long_list === undefined ||
  isSameList(long_list, listedBy(item, updateItem.item))
    ? []
    : (["long_list"] as const)),
];
