/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Google's own requests to change a form, as far as this worker sends them: every field is known
// here, so each can be told to the person where they are asked, and one that is not here is refused
// by its name. https://developers.google.com/workspace/forms/api/reference/rest/v1/forms/batchUpdate
// https://developers.google.com/workspace/forms/api/reference/rest/v1/forms#Item
import { Option, Schema } from "effect";

import { itemTitle, readNow } from "../asks.ts";
import { Gone, LongList } from "./gone.ts";

/** The kinds of form item as this worker calls them. */
export const ITEM_KINDS = [
  "question",
  "question_group",
  "page_break",
  "text",
  "image",
  "video",
  "other",
] as const;
/** The kinds of question, by the names google-forms::questions::create has for those it makes. */
export const ASKED = [
  "checkboxes",
  "date",
  "dropdown",
  "duration",
  "file_upload",
  "linear_scale",
  "multiple_choice",
  "paragraph",
  "rating",
  "short_answer",
  "time",
] as const;
export type Asked = (typeof ASKED)[number];

/**
 * The kinds a person can give a rule for their answers, of those that can be changed here.
 * https://support.google.com/docs/answer/3378864
 */
export const HAVE_RULES: ReadonlySet<Asked> = new Set([
  "checkboxes",
  "paragraph",
  "short_answer",
]);

const optional = Schema.optionalKey;

/** What tells a question's kind, as Google gives it: false and what is not set are left out. */
export const KindNow = Schema.Struct({
  choiceQuestion: optional(Schema.Struct({ type: optional(Schema.String) })),
  dateQuestion: optional(Schema.Unknown),
  fileUploadQuestion: optional(Schema.Unknown),
  ratingQuestion: optional(Schema.Unknown),
  scaleQuestion: optional(Schema.Unknown),
  textQuestion: optional(
    Schema.Struct({ paragraph: optional(Schema.Boolean) })
  ),
  timeQuestion: optional(Schema.Struct({ duration: optional(Schema.Boolean) })),
});

const CHOICE_KINDS = new Map<string | undefined, Asked>([
  ["CHECKBOX", "checkboxes"],
  ["DROP_DOWN", "dropdown"],
  ["RADIO", "multiple_choice"],
]);

/** A question's kind; null when it asks for nothing, or for what this worker has no name for. */
export const kindAsked = (question: typeof KindNow.Type): Asked | null => {
  const { choiceQuestion, textQuestion, timeQuestion } = question;
  if (choiceQuestion !== undefined) {
    return CHOICE_KINDS.get(choiceQuestion.type) ?? null;
  }
  if (textQuestion !== undefined) {
    return textQuestion.paragraph === true ? "paragraph" : "short_answer";
  }
  if (timeQuestion !== undefined) {
    return timeQuestion.duration === true ? "duration" : "time";
  }
  if (question.dateQuestion !== undefined) {
    return "date";
  }
  if (question.fileUploadQuestion !== undefined) {
    return "file_upload";
  }
  if (question.ratingQuestion !== undefined) {
    return "rating";
  }
  return question.scaleQuestion === undefined ? null : "linear_scale";
};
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
const isKind = (field: string) => field.endsWith("Question");
const Question = Schema.Struct(asked).check(
  Schema.makeFilter((question) =>
    Object.keys(question).filter(isKind).length <= 1
      ? true
      : "a question is of one kind: give one of its fields that end in Question"
  )
);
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
export const CHANGEABLE = [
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

/** The kind of question an update makes of one that is `now` another; undefined when it stays. */
export const otherKind = ({ questionItem }: ChangedItem, now: Asked | null) => {
  const next = questionItem && kindAsked(questionItem.question);
  return next === null || next === now ? undefined : next;
};

const isOfChoices = (asks: Asked | null) =>
  asks !== null && [...CHOICE_KINDS.values()].includes(asks);

/** Whether an update makes another kind of question of one with choices, which it then has not. */
export const leavesChoices = (changes: ChangedItem, now: Asked | null) => {
  const next = otherKind(changes, now);
  return next !== undefined && isOfChoices(now) && !isOfChoices(next);
};

/** The parts of an item that Google replaces whole, and that can lose some of themselves. */
const WHOLE = new Set([
  `${QUESTION}choiceQuestion`,
  `${QUESTION}dateQuestion`,
  `${QUESTION}grading`,
  `${QUESTION}scaleQuestion`,
  `${VIDEO}video`,
]);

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

export type Changing = typeof updateItem.Type;

const IS_QUIZ = "quizSettings.isQuiz";
const COLLECTION = "emailCollectionType";
/** A whole dotted mask can occur in a check even though the schema declares only its steps. */
export const maskNames = () => [...CHANGEABLE, IS_QUIZ, COLLECTION];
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

/** An item that is there, as the person knows it and by what tells it from any other. */
const thatItem = {
  item_id: Schema.String.annotate({
    description:
      "The id of the item at that place, from google-forms::forms::get.",
  }),
  item_kind_now: Schema.Literals(ITEM_KINDS).annotate({
    description: readNow(
      "The item's kind, as google-forms::forms::get gives it."
    ),
  }),
  item_title_now: itemTitle,
};

/** The same where the person is asked: an item that is there is named beside its place. */
export const NamedRequest = Schema.Union([
  Schema.Struct({ createItem }),
  Schema.Struct({ ...thatItem, moveItem }),
  Schema.Struct({ updateFormInfo }),
  Schema.Struct({
    ...thatItem,
    asks_now: Schema.NullOr(Schema.Literals(ASKED)).annotate({
      description: readNow(
        "The kind of question it is, as asks in google-forms::forms::get; null for what is no question."
      ),
    }),
    gone: optional(Gone),
    long_list: optional(LongList),
    updateItem,
  }).check(
    Schema.makeFilter(({ asks_now, gone, updateItem: { item, updateMask } }) =>
      (namedIn(updateMask).some((field) => WHOLE.has(field)) ||
        leavesChoices(item, asks_now)) ===
      (gone !== undefined)
        ? true
        : "an update says in gone what it leaves out exactly when its mask names choiceQuestion, dateQuestion, grading, scaleQuestion or videoItem.video, which Google replaces whole, or makes another kind of question of one with choices: {} when nothing goes"
    ),
    Schema.makeFilter(({ asks_now, long_list, updateItem: { item } }) => {
      const options = item.questionItem?.question.choiceQuestion?.options ?? [];
      return long_list === undefined ||
        (isOfChoices(asks_now) &&
          long_list.new.every((place) => place < options.length))
        ? true
        : "long_list goes with choiceQuestion for a question that has choices now, and names places in its options";
    })
  ),
  Schema.Struct({ updateSettings }),
]);
export type NamedRequest = typeof NamedRequest.Type;

/** The sections choices lead to, by title: their ids say nothing to a person. */
export const SectionsNow = Schema.Array(
  Schema.Struct({ id: Schema.String, title: Schema.NullOr(Schema.String) })
).annotate({
  description: readNow(
    "Each section a goToSectionId of this call names, but those the call adds itself, with its title in google-forms::forms::get."
  ),
});

type Json = typeof Schema.Json.Type;
const isList = Schema.is(Schema.Array(Schema.Json));
const isObject = Schema.is(Schema.Record(Schema.String, Schema.Json));
const isText = Schema.is(Schema.String);

/** Every section that choices in there lead to, by its id. */
export const sectionsLedTo = (value: Json): readonly string[] => {
  if (isList(value)) {
    return value.flatMap(sectionsLedTo);
  }
  return isObject(value)
    ? Object.entries(value).flatMap(([field, each]) =>
        field === "goToSectionId" && isText(each) ? [each] : sectionsLedTo(each)
      )
    : [];
};

const JSON_OF = Schema.decodeUnknownSync(Schema.Json);
/** The sections a call adds itself, by id, with their titles. */
export const sectionsAdded = (requests: readonly NamedRequest[]) =>
  requests.flatMap((request) =>
    "createItem" in request && request.createItem.item.itemId !== undefined
      ? [
          {
            id: request.createItem.item.itemId,
            title: request.createItem.item.title ?? null,
          },
        ]
      : []
  );

/** Refuses a call that leads to a section the person would not know, or names one it does not lead to. */
export const namesItsSections = Schema.makeFilter(
  ({
    requests,
    sections_now = [],
  }: {
    readonly requests: readonly NamedRequest[];
    readonly sections_now?: typeof SectionsNow.Type | undefined;
  }) => {
    const added = new Set(sectionsAdded(requests).map(({ id }) => id));
    const led = new Set(
      requests
        .flatMap((request) => sectionsLedTo(JSON_OF(request)))
        .filter((id) => !added.has(id))
    );
    const named = sections_now.map(({ id }) => id);
    return named.length === led.size && named.every((id) => led.has(id))
      ? true
      : "sections_now names each section a goToSectionId leads to, once, but those this call adds, and no other";
  }
);

/** What a request replaced, in the shape the same kind of request takes. */
export const Before = Schema.NullOr(
  Schema.Struct({
    index: Schema.optionalKey(
      Schema.Int.annotate({ description: "Where a moved item was." })
    ),
    info: Schema.optionalKey(Schema.Record(Schema.String, Schema.Json)),
    item: Schema.optionalKey(Schema.Record(Schema.String, Schema.Json)),
    item_id: Schema.optionalKey(Schema.NullOr(Schema.String)),
    settings: Schema.optionalKey(Schema.Record(Schema.String, Schema.Json)),
    updateMask: Schema.optionalKey(Schema.String),
  })
);
export type Before = typeof Before.Type;

const exactly = { onExcessProperty: "error" } as const;
const isTaken = {
  item: Schema.decodeUnknownOption(updateItem, exactly),
  settings: Schema.decodeUnknownOption(updateSettings, exactly),
};

/** Whether what was replaced can be given back as it is: nothing in it is unknown here or missing. */
export const canGiveBack = (before: Before) => {
  if (before?.item !== undefined) {
    const { item, updateMask } = before;
    return Option.isSome(
      isTaken.item({ item, location: { index: 0 }, updateMask })
    );
  }
  if (before?.settings !== undefined) {
    const { settings, updateMask } = before;
    return Option.isSome(isTaken.settings({ settings, updateMask }));
  }
  return true;
};
