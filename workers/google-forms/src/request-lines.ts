// The lines a person approves for what changes on a form: every field of every request, with its
// value. What the line has no words for, the contract does not take.
import type { Gone, GonePart, LongList } from "./contracts/gone.ts";
import type {
  Asked,
  ChangedItem,
  Choice,
  ChoiceOption,
  Feedback,
  Grading,
  Grid,
  Image,
  NamedRequest,
  NewItem,
  Question,
  Video,
} from "./contracts/requests.ts";
import {
  CHANGEABLE,
  HAVE_RULES,
  namedIn,
  otherKind,
  QUESTION,
  sectionsAdded,
  VIDEO,
} from "./contracts/requests.ts";
import { formCalled } from "./form-lines.ts";
import { isWhole, quoted, whole } from "./words.ts";
import type { Line, Room } from "./words.ts";

type Part = string | undefined;
/** The sections a call leads to, by id, with their titles. */
type Sections = ReadonlyMap<string, string | null>;

const joined = (parts: readonly Part[]) =>
  parts.filter((part) => part !== undefined).join(", ");

/** `shuffled` or `not shuffled`; nothing when the call does not say. */
const flag = (name: string, value: boolean | undefined): Part => {
  if (value === undefined) {
    return undefined;
  }
  return value ? name : `not ${name}`;
};

const text = (name: string, words: string | undefined, most: number): Part =>
  words === undefined ? undefined : `${name} ${quoted(words, most)}`;

const mediaSaid = (media: Image["properties"]): Part =>
  media === undefined
    ? undefined
    : joined([
        media.alignment?.toLowerCase(),
        media.width === undefined ? undefined : `${media.width} px`,
      ]);

const imageSaid = (image: Image | undefined, most: number): Part =>
  image === undefined
    ? undefined
    : joined([
        `image Google fetches from ${whole(image.sourceUri)}`,
        text("alt text", image.altText, most),
        mediaSaid(image.properties),
      ]);

const videoSaid = (video: Video) =>
  joined([`video ${whole(video.youtubeUri)}`, mediaSaid(video.properties)]);

/** Places are counted from 1 for the person. */
const nth = (index: number) => `no. ${index + 1}`;

const GO_TO = {
  NEXT_SECTION: "to the next section",
  RESTART_FORM: "back to the start",
  SUBMIT_FORM: "submits the form",
} as const;

const sectionCalled = (sections: Sections, id: string, most: number) => {
  const title = sections.get(id) ?? null;
  return title === null
    ? `without a title (${whole(id)})`
    : quoted(title, most);
};

const optionSaid = (option: ChoiceOption, most: number, sections: Sections) => {
  const extra = joined([
    option.isOther === undefined ? undefined : flag("Other", option.isOther),
    option.goToAction === undefined ? undefined : GO_TO[option.goToAction],
    option.goToSectionId === undefined
      ? undefined
      : `to the section ${sectionCalled(sections, option.goToSectionId, most)}`,
    imageSaid(option.image, most),
  ]);
  const value = option.value === undefined ? "" : quoted(option.value, most);
  if (extra === "") {
    return value === "" ? '""' : value;
  }
  return `${value}${value === "" ? "" : " "}(${extra})`;
};

const CHOICES = {
  CHECKBOX: "any of",
  DROP_DOWN: "from a list",
  RADIO: "one of",
} as const;

/** How a list is said for which the call names what is new: all of it, no choice cut, or that. */
type Listing = LongList | "whole";

/** A long list by each choice that is new in it, with its place, and how many stay. */
const longListSaid = (
  { options, type }: Choice,
  { new: places, reordered }: LongList,
  most: number,
  sections: Sections
) => {
  const fresh = options.flatMap((option, place) =>
    places.includes(place)
      ? [`${nth(place)} ${optionSaid(option, most, sections)}`]
      : []
  );
  const stay = `${options.length - fresh.length} stay, ${reordered ? "IN ANOTHER ORDER" : "in their order"}`;
  return `${CHOICES[type]} ${options.length}: ${[...fresh, stay].join(" / ")}`;
};

const choiceSaid = (
  choice: Choice,
  most: number,
  sections: Sections,
  list?: Listing
) =>
  joined([
    list === undefined || list === "whole"
      ? `${CHOICES[choice.type]} ${choice.options.length === 0 ? "nothing" : choice.options.map((option) => optionSaid(option, list === "whole" ? Infinity : most, sections)).join(" / ")}`
      : longListSaid(choice, list, most, sections),
    flag("shuffled", choice.shuffle),
  ]);

const feedbackSaid = (
  name: string,
  feedback: Feedback | undefined,
  most: number
): Part =>
  feedback === undefined
    ? undefined
    : joined([
        text(name, feedback.text, most),
        ...(feedback.material ?? []).flatMap(({ link, video }) => [
          link === undefined ? undefined : `link ${whole(link.uri)}`,
          text("called", link?.displayText, most),
          video === undefined ? undefined : `video ${whole(video.youtubeUri)}`,
          text("called", video?.displayText, most),
        ]),
      ]);

const gradingSaid = (grading: Grading, most: number) =>
  joined([
    `${grading.pointValue} points`,
    grading.correctAnswers === undefined
      ? undefined
      : `right: ${grading.correctAnswers.answers.length === 0 ? "nothing" : grading.correctAnswers.answers.map(({ value }) => quoted(value, most)).join(" / ")}`,
    feedbackSaid("if right", grading.whenRight, most),
    feedbackSaid("if wrong", grading.whenWrong, most),
    feedbackSaid("feedback", grading.generalFeedback, most),
  ]);

const dateSaid = ({
  includeTime,
  includeYear,
}: NonNullable<Question["dateQuestion"]>) =>
  joined([
    "a date",
    flag("with time", includeTime),
    flag("with year", includeYear),
  ]);

const scaleSaid = (
  { high, highLabel, low, lowLabel }: NonNullable<Question["scaleQuestion"]>,
  most: number
) => {
  const end = (value: number, label: string | undefined) =>
    label === undefined ? `${value}` : `${value} ${quoted(label, most)}`;
  return `a scale from ${end(low, lowLabel)} to ${end(high, highLabel)}`;
};

/** A question, by each of its fields that is given: a new field has no words until it is here. */
const questionSaid = (
  question: Question,
  most: number,
  sections: Sections,
  list?: Listing
) => {
  const said = {
    choiceQuestion:
      question.choiceQuestion &&
      choiceSaid(question.choiceQuestion, most, sections, list),
    dateQuestion: question.dateQuestion && dateSaid(question.dateQuestion),
    grading: question.grading && gradingSaid(question.grading, most),
    ratingQuestion:
      question.ratingQuestion &&
      `a rating of up to ${question.ratingQuestion.ratingScaleLevel} (${question.ratingQuestion.iconType})`,
    required: flag("required", question.required),
    scaleQuestion:
      question.scaleQuestion && scaleSaid(question.scaleQuestion, most),
    textQuestion:
      question.textQuestion &&
      (question.textQuestion.paragraph === true
        ? "a long text"
        : "a short text"),
    timeQuestion:
      question.timeQuestion &&
      (question.timeQuestion.duration === true
        ? "a duration"
        : "a time of day"),
  } satisfies { readonly [Field in keyof Question]-?: Part };
  return joined(Object.values(said));
};

const gridSaid = (
  { grid, image, questions }: Grid,
  most: number,
  sections: Sections
) =>
  joined([
    `a grid of ${questions
      .map(({ grading, required, rowQuestion }) => {
        const extra = joined([
          flag("required", required),
          grading && gradingSaid(grading, most),
        ]);
        return `${quoted(rowQuestion.title, most)}${extra === "" ? "" : ` (${extra})`}`;
      })
      .join(" / ")}: ${choiceSaid(grid.columns, most, sections)}`,
    flag("rows shuffled", grid.shuffleQuestions),
    imageSaid(image, most),
  ]);

const newItemSaid = (item: NewItem, most: number, sections: Sections) => {
  const { imageItem, questionGroupItem, questionItem, videoItem } = item;
  return joined([
    item.title === undefined ? "untitled" : quoted(item.title, most),
    item.pageBreakItem && "a new section",
    item.textItem && "a text block",
    imageItem && imageSaid(imageItem.image, most),
    questionItem && questionSaid(questionItem.question, most, sections),
    imageSaid(questionItem?.image, most),
    questionGroupItem && gridSaid(questionGroupItem, most, sections),
    videoItem && videoSaid(videoItem.video),
    text("caption", videoItem?.caption, most),
    text("description", item.description, most),
    item.itemId === undefined ? undefined : `id ${whole(item.itemId)}`,
  ]);
};

const PART_GOES = {
  automatic_scoring: "automatic scoring",
  choice_leads: "where its choices lead",
  feedback: "feedback",
  feedback_when_right: "feedback if right",
  feedback_when_wrong: "feedback if wrong",
  high_label: "high end's label",
  link_name: "a link's name",
  low_label: "low end's label",
  other_choice: "Other",
  other_choice_lead: "where Other leads",
  shuffle: "shuffling",
  something_else: "something this worker does not know",
  time: "time",
  video_alignment: "video's alignment",
  video_width: "video's width",
  year: "year",
} as const satisfies Record<GonePart, string>;

const FEEDBACK: ReadonlySet<GonePart> = new Set([
  "feedback",
  "feedback_when_right",
  "feedback_when_wrong",
]);

/** What Google drops because the update leaves it out; nothing when nothing goes. */
const goneSaid = (
  {
    choices = [],
    leads = [],
    links = [],
    parts = [],
    right_answers = [],
  }: Gone,
  { isAmple, most }: Pick<Room, "isAmple" | "most">
): Part => {
  const each = (name: string, values: readonly string[], after = "") =>
    values.length === 0
      ? undefined
      : `${name} ${values.map((value) => quoted(value, most)).join(" / ")}${after}`;
  // A choice that goes and is a right answer is said once, as both.
  const left = choices.map(
    (value) =>
      `${quoted(value, most)}${right_answers.includes(value) ? " (right answer)" : ""}`
  );
  const isAll = [...FEEDBACK].every((part) => parts.includes(part));
  const goes = joined([
    choices.length === 0
      ? undefined
      : `${choices.length === 1 ? "choice" : "choices"} ${left.join(" / ")}`,
    each("where", leads, " leads"),
    each(
      "right answer",
      right_answers.filter((value) => !choices.includes(value))
    ),
    links.length === 0 ? undefined : `link ${links.map(whole).join(" / ")}`,
    ...(isAll ? ["all feedback"] : []),
    ...parts
      .filter((part) => !(isAll && FEEDBACK.has(part)))
      .map((part) =>
        part === "choice_leads" && !isAmple ? "choice leads" : PART_GOES[part]
      ),
  ]);
  return goes === "" ? undefined : `LOSES ${goes}`;
};

/** What each field a mask names becomes, in words. */
const changesSaid = (
  item: ChangedItem,
  mask: string,
  most: number,
  sections: Sections,
  list?: Listing
) => {
  const question = item.questionItem?.question ?? {};
  return joined([
    ...CHANGEABLE.filter(
      (field) => namedIn(mask).includes(field) && !field.startsWith(QUESTION)
    ).map((field) => {
      if (field === `${VIDEO}video`) {
        return item.videoItem?.video && videoSaid(item.videoItem.video);
      }
      const name = field.replace(VIDEO, "");
      const words =
        field === "title" || field === "description"
          ? item[field]
          : item.videoItem?.caption;
      return text(name, words, most) ?? `no ${name}`;
    }),
    questionSaid(question, most, sections, list) || undefined,
    namedIn(mask).includes(`${QUESTION}grading`) &&
    question.grading === undefined
      ? "no points, right answers or feedback"
      : undefined,
  ]);
};

// https://support.google.com/docs/answer/139706
// https://developers.google.com/workspace/forms/api/reference/rest/v1/forms#EmailCollectionType
const COLLECTS = {
  DO_NOT_COLLECT: "collect no email addresses",
  RESPONDER_INPUT: "nobody can answer without giving an email address",
  VERIFIED:
    "collect the Google address of whoever answers, who has to be signed in and agree",
} as const;

const KINDS = {
  image: "the image",
  other: "the item",
  page_break: "the section heading",
  question: "the question",
  question_group: "the grid of questions",
  text: "the text block",
  video: "the video",
} as const;
/** A question's kind in words. */
const kindSaid = (kind: Asked) => kind.replaceAll("_", " ");

/** What may go that Google's API does not show, or that it does not say what becomes of. */
const mayLose = (
  {
    hasRule = false,
    hasText = false,
    isGraded = false,
    isOther = false,
  }: {
    /** Whether the question may have a rule its answers must meet. */
    readonly hasRule?: boolean;
    /** Whether a title or description that may have formatting is replaced. */
    readonly hasText?: boolean;
    /** Whether the call gives the grading, which is in the line then. */
    readonly isGraded?: boolean;
    readonly isOther?: boolean;
  },
  isAmple: boolean
) => {
  const grading = isAmple
    ? ["points", "right answers", "feedback"]
    : ["grading"];
  const things = [
    ...(isOther && !isGraded ? grading : []),
    ...(isOther || hasRule ? ["answer rule"] : []),
    ...(hasText ? ["formatting", "links"] : []),
  ];
  if (things.length === 0) {
    return "";
  }
  const its = isAmple || !isGraded ? "its " : "";
  const all = [things.slice(0, -1).join(", "), things.at(-1)]
    .filter((each) => each !== "")
    .join(" and ");
  return ` (may lose ${its}${all}${isOther ? "; given answers may not fit" : ""})`;
};

/**
 * What a form without them shows.
 * https://developers.google.com/workspace/forms/api/reference/rest/v1/forms#Info
 */
const GONE = {
  description: "no description",
  title: "no title: people may see its name in Drive",
} as const;

const thereCalled = (title: string | null, index: number, most: number) =>
  `${nth(index)} ${title === null ? "(untitled)" : quoted(title, most)}`;

type Update = Extract<NamedRequest, { readonly updateItem: object }>;

interface Saying extends Pick<Room, "isAmple" | "most"> {
  /** Whether a long list is said by what is new in it. */
  readonly isListed: boolean;
}

const updateSaid = (
  request: Update,
  { isAmple, isListed, most }: Saying,
  sections: Sections
) => {
  const { item, location, updateMask } = request.updateItem;
  const { asks_now, gone = {}, item_kind_now, item_title_now } = request;
  const there = thereCalled(item_title_now, location.index, most);
  // What goes is said first: what comes in its place the call has anyway.
  const goes = goneSaid(gone, { isAmple, most });
  const changes = changesSaid(
    item,
    updateMask,
    most,
    sections,
    isListed ? request.long_list : request.long_list && "whole"
  );
  const told = goes === undefined ? changes : `${goes}; now ${changes}`;
  const other = otherKind(item, asks_now);
  const named = namedIn(updateMask);
  const loses = mayLose(
    {
      hasRule:
        asks_now !== null &&
        HAVE_RULES.has(asks_now) &&
        named.some((field) => field.endsWith("Question")),
      // Whether there is a description now, the call does not say.
      hasText:
        named.includes("description") ||
        (named.includes("title") && (item_title_now ?? "") !== ""),
      isGraded: named.includes(`${QUESTION}grading`),
      isOther: other !== undefined,
    },
    isAmple
  );
  if (other !== undefined) {
    const from = asks_now === null ? "an unknown kind" : kindSaid(asks_now);
    return `change ${there} FROM ${from} TO ${kindSaid(other)}: ${told}${loses}`;
  }
  const kind =
    asks_now === null
      ? KINDS[item_kind_now]
      : `the ${kindSaid(asks_now)} question`;
  return `change ${isAmple ? kind : kind.replace(/^the /u, "")} ${there}${goes === undefined ? " to" : ""}: ${told}${loses}`;
};

const requestSaid = (
  request: NamedRequest,
  {
    isAmple,
    isListed,
    most,
    title_now,
  }: Saying & {
    /** The form's title now. */
    readonly title_now: string;
  },
  sections: Sections
): string => {
  if ("createItem" in request) {
    const { item, location } = request.createItem;
    return `add as ${nth(location.index)}: ${newItemSaid(item, most, sections)}`;
  }
  if ("moveItem" in request) {
    const { newLocation, originalLocation } = request.moveItem;
    const { item_kind_now, item_title_now } = request;
    const after =
      item_kind_now === "page_break"
        ? " (choices that lead there may no longer)"
        : "";
    return `move ${KINDS[item_kind_now]} ${thereCalled(item_title_now, originalLocation.index, most)} to ${nth(newLocation.index)}${after}`;
  }
  if ("updateItem" in request) {
    return updateSaid(request, { isAmple, isListed, most }, sections);
  }
  if ("updateFormInfo" in request) {
    const { info, updateMask } = request.updateFormInfo;
    const said = (field: "description" | "title") =>
      namedIn(updateMask).includes(field)
        ? (text(field, info[field], most) ?? GONE[field])
        : undefined;
    const parts = [said("title"), said("description")];
    // What follows from no title does not run on into the description.
    const named = namedIn(updateMask);
    const loses = mayLose(
      {
        hasText:
          named.includes("description") ||
          (named.includes("title") && title_now !== ""),
      },
      isAmple
    );
    return `the form gets ${said("title") === GONE.title ? parts.filter((part) => part !== undefined).join("; ") : joined(parts)}${loses}`;
  }
  // https://support.google.com/a/users/answer/13344425: grades are released at once by default, and
  // those given by hand do not come back with the quiz.
  const { emailCollectionType, quizSettings } = request.updateSettings.settings;
  return joined([
    quizSettings &&
      (quizSettings.isQuiz
        ? "make it a quiz: people see their grade at once unless that is set otherwise"
        : `no longer a quiz: all points, right answers and feedback are deleted for good${isAmple ? ", and grades given by hand are gone from the form" : ", grades by hand leave the form"}`),
    emailCollectionType && COLLECTS[emailCollectionType],
  ]);
};

interface OnForm {
  readonly account?: string | undefined;
  readonly id: string;
  readonly published_now: boolean;
  readonly title_now: string;
}

/** Who sees a change to the form. */
const seenBy = (isPublished: boolean, isAmple: boolean) => {
  if (!isPublished) {
    return "not published";
  }
  return isAmple ? "published: whoever answers it sees this" : "PUBLISHED";
};

export const changeLine = ({
  account,
  published_now,
  requests,
  sections_now = [],
  ...form
}: OnForm & {
  readonly requests: readonly NamedRequest[];
  readonly sections_now?:
    | readonly { readonly id: string; readonly title: string | null }[]
    | undefined;
}): Line => {
  const sections = new Map(
    [...sections_now, ...sectionsAdded(requests)].map(({ id, title }) => [
      id,
      title,
    ])
  );
  const saying = (isListed: boolean): Line => ({
    account,
    says: ({ isAmple, most }) =>
      `Change ${formCalled(form, most)} (${seenBy(published_now, isAmple)}): ${requests.map((request) => requestSaid(request, { isAmple, isListed, most, title_now: form.title_now }, sections)).join("; ")}`,
  });
  const all = saying(false);
  return isWhole(all) ? all : saying(true);
};

const ANSWERS = "; answers to it may no longer show";
/** What may go with a deleted item: only a question has answers. */
const LOST = {
  image: "",
  other: ANSWERS,
  page_break: "; choices may no longer lead there",
  question: ANSWERS,
  question_group: ANSWERS,
  text: "",
  video: "",
} as const satisfies Record<keyof typeof KINDS, string>;

export const deleteItemLine = ({
  account,
  index_now,
  item_kind,
  item_title_now,
  published_now,
  ...form
}: OnForm & {
  readonly index_now: number;
  readonly item_kind: keyof typeof KINDS;
  readonly item_title_now: string | null;
}): Line => ({
  account,
  says: ({ isAmple, most }) =>
    `Delete ${KINDS[item_kind]} ${thereCalled(item_title_now, index_now, most)} from ${formCalled(form, most)} (${seenBy(published_now, isAmple)}) for good, with all that is set on it${LOST[item_kind]}`,
});
