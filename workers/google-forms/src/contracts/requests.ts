/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Google's own requests to change a form, as far as this worker sends them: every field is known
// here, so each can be told to the person where they are asked, and one that is not here is refused
// by its name. https://developers.google.com/workspace/forms/api/reference/rest/v1/forms/batchUpdate
// https://developers.google.com/workspace/forms/api/reference/rest/v1/forms#Item
import { Schema } from "effect";

import { itemTitle } from "../asks.ts";

const optional = Schema.optionalKey;
const Words = Schema.String;
const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const Address = Schema.String.check(Schema.isPattern(/^https?:\/\/\S+$/u));
// Only YouTube's own addresses: Google looks the video up there, and nobody else is told.
const YouTube = Schema.String.check(
  Schema.isPattern(
    /^https:\/\/(?:(?:www|m)\.)?(?:youtube\.com|youtu\.be)\/[\w\-./?=&%]+$/u
  )
).annotate({ description: "The video's address at YouTube." });

const Media = Schema.Struct({
  alignment: optional(Schema.Literals(["LEFT", "RIGHT", "CENTER"])),
  width: optional(Count),
});
const Image = Schema.Struct({
  altText: optional(Words),
  properties: optional(Media),
  sourceUri: Address.annotate({
    description: "Google fetches the image from here.",
  }),
});
export type Image = typeof Image.Type;

const ChoiceOption = Schema.Struct({
  goToAction: optional(
    Schema.Literals(["NEXT_SECTION", "RESTART_FORM", "SUBMIT_FORM"])
  ),
  goToSectionId: optional(Words),
  image: optional(Image),
  isOther: optional(Schema.Boolean),
  value: optional(Words),
});
export type ChoiceOption = typeof ChoiceOption.Type;

const Choice = Schema.Struct({
  options: Schema.Array(ChoiceOption),
  shuffle: optional(Schema.Boolean),
  type: Schema.Literals(["RADIO", "CHECKBOX", "DROP_DOWN"]),
});
export type Choice = typeof Choice.Type;

const Material = Schema.Struct({
  link: optional(Schema.Struct({ displayText: optional(Words), uri: Address })),
  video: optional(
    Schema.Struct({ displayText: optional(Words), youtubeUri: YouTube })
  ),
});
const Feedback = Schema.Struct({
  material: optional(Schema.Array(Material)),
  text: Words,
});
export type Feedback = typeof Feedback.Type;
const Grading = Schema.Struct({
  correctAnswers: optional(
    Schema.Struct({ answers: Schema.Array(Schema.Struct({ value: Words })) })
  ),
  generalFeedback: optional(Feedback),
  pointValue: Count,
  whenRight: optional(Feedback),
  whenWrong: optional(Feedback),
});
export type Grading = typeof Grading.Type;

/** What a question can be asked as; a file upload is not here, since Google's API makes none. */
const asked = {
  choiceQuestion: optional(Choice),
  dateQuestion: optional(
    Schema.Struct({
      includeTime: optional(Schema.Boolean),
      includeYear: optional(Schema.Boolean),
    })
  ),
  grading: optional(Grading),
  ratingQuestion: optional(
    Schema.Struct({
      iconType: Schema.Literals(["STAR", "HEART", "THUMB_UP"]),
      ratingScaleLevel: Count,
    })
  ),
  required: optional(Schema.Boolean),
  scaleQuestion: optional(
    Schema.Struct({
      high: Schema.Int,
      highLabel: optional(Words),
      low: Schema.Int,
      lowLabel: optional(Words),
    })
  ),
  textQuestion: optional(
    Schema.Struct({ paragraph: optional(Schema.Boolean) })
  ),
  timeQuestion: optional(Schema.Struct({ duration: optional(Schema.Boolean) })),
};
const Question = Schema.Struct(asked);
export type Question = typeof Question.Type;

const Row = Schema.Struct({
  grading: optional(Grading),
  required: optional(Schema.Boolean),
  rowQuestion: Schema.Struct({ title: Words }),
});
const Video = Schema.Struct({
  properties: optional(Media),
  youtubeUri: YouTube,
});
export type Video = typeof Video.Type;
const Empty = Schema.Struct({});

const KIND_FIELDS = [
  "imageItem",
  "pageBreakItem",
  "questionGroupItem",
  "questionItem",
  "textItem",
  "videoItem",
] as const;

const NewItem = Schema.Struct({
  description: optional(Words),
  imageItem: optional(Schema.Struct({ image: Image })),
  itemId: optional(
    Schema.String.check(Schema.isPattern(/^[\w-]{1,64}$/u)).annotate({
      description:
        "An id of your own that the form does not have yet, such as for a section that choices go to. Google gives one unless given.",
    })
  ),
  pageBreakItem: optional(Empty),
  questionGroupItem: optional(
    Schema.Struct({
      grid: Schema.Struct({
        columns: Choice,
        shuffleQuestions: optional(Schema.Boolean),
      }),
      image: optional(Image),
      questions: Schema.Array(Row).check(Schema.isMinLength(1)),
    })
  ),
  questionItem: optional(
    Schema.Struct({ image: optional(Image), question: Question })
  ),
  textItem: optional(Empty),
  title: optional(Words),
  videoItem: optional(
    Schema.Struct({ caption: optional(Words), video: Video })
  ),
}).check(
  Schema.makeFilter((item) =>
    KIND_FIELDS.filter((kind) => item[kind] !== undefined).length === 1
      ? true
      : `an item is exactly one of ${KIND_FIELDS.join(", ")}`
  )
);
export type NewItem = typeof NewItem.Type;
export type Grid = NonNullable<NewItem["questionGroupItem"]>;

const Location = Schema.Struct({
  index: Count.annotate({ description: "Counted from 0." }),
});

/** The fields a mask names, in its order. */
export const namedIn = (mask: string) => mask.split(",");

/** A mask of these fields, each once. */
const maskOf = (fields: readonly string[]) =>
  Schema.String.check(
    Schema.makeFilter((mask: string) => {
      const named = namedIn(mask);
      return named.every((field) => fields.includes(field)) &&
        new Set(named).size === named.length
        ? true
        : `updateMask names one or more of ${fields.join(", ")}, each once, with commas between them`;
    })
  );

/**
 * Refuses a value the mask does not name, which Google would ignore, and a field the mask names
 * without a value, unless leaving it out is how it is removed.
 */
const asMasked = (
  given: readonly string[],
  mask: string,
  removable: readonly string[]
) => {
  const named = namedIn(mask);
  const ignored = given.find((field) => !named.includes(field));
  if (ignored !== undefined) {
    return `${ignored} is given and updateMask does not name it, so Google would ignore it`;
  }
  const empty = named.find(
    (field) => !given.includes(field) && !removable.includes(field)
  );
  return empty === undefined
    ? true
    : `updateMask names ${empty}, which is not given`;
};

const createItem = Schema.Struct({ item: NewItem, location: Location });
const moveItem = Schema.Struct({
  newLocation: Location,
  originalLocation: Location,
});

const INFO = ["title", "description"];
const updateFormInfo = Schema.Struct({
  info: Schema.Struct({ description: optional(Words), title: optional(Words) }),
  updateMask: maskOf(INFO),
}).check(
  Schema.makeFilter(({ info, updateMask }) =>
    asMasked(Object.keys(info), updateMask, INFO)
  )
);

export const QUESTION = "questionItem.question.";
export const VIDEO = "videoItem.";
const REMOVABLE = [
  "title",
  "description",
  `${QUESTION}grading`,
  `${VIDEO}caption`,
];
// Neither an id nor an image is among them: a question that loses its id loses its answers, and an
// image cannot be put back.
const CHANGEABLE = [
  ...REMOVABLE,
  ...Object.keys(asked)
    .filter((field) => field !== "grading")
    .map((field) => `${QUESTION}${field}`),
  `${VIDEO}video`,
];
const ChangedItem = Schema.Struct({
  description: optional(Words),
  questionItem: optional(Schema.Struct({ question: Question })),
  title: optional(Words),
  videoItem: optional(
    Schema.Struct({ caption: optional(Words), video: optional(Video) })
  ),
});
export type ChangedItem = typeof ChangedItem.Type;

const updateItem = Schema.Struct({
  item: ChangedItem,
  location: Location,
  updateMask: maskOf(CHANGEABLE).annotate({
    description: `Which fields change, with commas between them: ${CHANGEABLE.join(", ")}. The rest stays, the ids answers go by too.`,
  }),
}).check(
  Schema.makeFilter(({ item, updateMask }) =>
    asMasked(
      [
        ...["title", "description"].filter((field) => field in item),
        ...Object.keys(item.questionItem?.question ?? {}).map(
          (field) => `${QUESTION}${field}`
        ),
        ...Object.keys(item.videoItem ?? {}).map((field) => `${VIDEO}${field}`),
      ],
      updateMask,
      REMOVABLE
    )
  )
);

const IS_QUIZ = "quizSettings.isQuiz";
const COLLECTION = "emailCollectionType";
const updateSettings = Schema.Struct({
  settings: Schema.Struct({
    emailCollectionType: optional(
      Schema.Literals(["DO_NOT_COLLECT", "VERIFIED", "RESPONDER_INPUT"])
    ),
    quizSettings: optional(Schema.Struct({ isQuiz: Schema.Boolean })),
  }),
  updateMask: maskOf([IS_QUIZ, COLLECTION]),
}).check(
  Schema.makeFilter(({ settings, updateMask }) =>
    asMasked(
      [
        ...(settings.quizSettings === undefined ? [] : [IS_QUIZ]),
        ...(settings.emailCollectionType === undefined ? [] : [COLLECTION]),
      ],
      updateMask,
      []
    )
  )
);

/** What google-forms::forms::batch-update takes; the last it leaves to the function that asks. */
export const Request = Schema.Union([
  Schema.Struct({ createItem }),
  Schema.Struct({ moveItem }),
  Schema.Struct({ updateFormInfo }),
  Schema.Struct({ updateItem }),
  Schema.Struct({ updateSettings }),
  Schema.Struct({ deleteItem: Schema.Struct({ location: Location }) }),
]);
export type Request = typeof Request.Type;

/** The same where the person is asked: an item that is there goes by its title too. */
export const NamedRequest = Schema.Union([
  Schema.Struct({ createItem }),
  Schema.Struct({ item_title_now: itemTitle, moveItem }),
  Schema.Struct({ updateFormInfo }),
  Schema.Struct({ item_title_now: itemTitle, updateItem }),
  Schema.Struct({ updateSettings }),
]);
export type NamedRequest = typeof NamedRequest.Type;
