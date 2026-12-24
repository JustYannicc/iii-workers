// The lines a person approves for what changes on a form: every field of every request, with its
// value. What the line has no words for, the contract does not take.
import type {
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
import { namedIn, QUESTION, VIDEO } from "./contracts/requests.ts";
import { formCalled } from "./form-lines.ts";
import { quoted, whole } from "./words.ts";
import type { Line } from "./words.ts";

type Part = string | undefined;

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

const GO_TO = {
  NEXT_SECTION: "to the next section",
  RESTART_FORM: "back to the start",
  SUBMIT_FORM: "submits the form",
} as const;

const optionSaid = (option: ChoiceOption, most: number) => {
  const extra = joined([
    option.isOther === undefined ? undefined : flag("Other", option.isOther),
    option.goToAction === undefined ? undefined : GO_TO[option.goToAction],
    option.goToSectionId === undefined
      ? undefined
      : `to section ${whole(option.goToSectionId)}`,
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

const choiceSaid = (choice: Choice, most: number) =>
  joined([
    `${CHOICES[choice.type]} ${choice.options.length === 0 ? "nothing" : choice.options.map((option) => optionSaid(option, most)).join(" / ")}`,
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
const questionSaid = (question: Question, most: number) => {
  const said = {
    choiceQuestion:
      question.choiceQuestion && choiceSaid(question.choiceQuestion, most),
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

const gridSaid = ({ grid, image, questions }: Grid, most: number) =>
  joined([
    `a grid of ${questions
      .map(({ grading, required, rowQuestion }) => {
        const extra = joined([
          flag("required", required),
          grading && gradingSaid(grading, most),
        ]);
        return `${quoted(rowQuestion.title, most)}${extra === "" ? "" : ` (${extra})`}`;
      })
      .join(" / ")}: ${choiceSaid(grid.columns, most)}`,
    flag("rows shuffled", grid.shuffleQuestions),
    imageSaid(image, most),
  ]);

const newItemSaid = (item: NewItem, most: number) => {
  const { imageItem, questionGroupItem, questionItem, videoItem } = item;
  return joined([
    item.title === undefined ? "untitled" : quoted(item.title, most),
    item.pageBreakItem && "a new section",
    item.textItem && "a text block",
    imageItem && imageSaid(imageItem.image, most),
    questionItem && questionSaid(questionItem.question, most),
    imageSaid(questionItem?.image, most),
    questionGroupItem && gridSaid(questionGroupItem, most),
    videoItem && videoSaid(videoItem.video),
    text("caption", videoItem?.caption, most),
    text("description", item.description, most),
    item.itemId === undefined ? undefined : `id ${whole(item.itemId)}`,
  ]);
};

/** What each field a mask names becomes, in words. */
const changesSaid = (item: ChangedItem, mask: string, most: number) => {
  const question = item.questionItem?.question ?? {};
  return joined([
    ...namedIn(mask)
      .filter((field) => !field.startsWith(QUESTION))
      .map((field) => {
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
    questionSaid(question, most) || undefined,
    namedIn(mask).includes(`${QUESTION}grading`) &&
    question.grading === undefined
      ? "no points, right answers or feedback"
      : undefined,
  ]);
};

const COLLECTS = {
  DO_NOT_COLLECT: "collect no email addresses",
  RESPONDER_INPUT: "ask people for their email address",
  VERIFIED: "collect the Google address of whoever answers",
} as const;

/** Places are counted from 1 for the person. */
const nth = (index: number) => `no. ${index + 1}`;

const thereCalled = (title: string | null, index: number, most: number) =>
  `${nth(index)} ${title === null ? "(untitled)" : quoted(title, most)}`;

const requestSaid = (request: NamedRequest, most: number): string => {
  if ("createItem" in request) {
    const { item, location } = request.createItem;
    return `add as ${nth(location.index)}: ${newItemSaid(item, most)}`;
  }
  if ("moveItem" in request) {
    const { newLocation, originalLocation } = request.moveItem;
    return `move ${thereCalled(request.item_title_now, originalLocation.index, most)} to ${nth(newLocation.index)}`;
  }
  if ("updateItem" in request) {
    const { item, location, updateMask } = request.updateItem;
    return `change ${thereCalled(request.item_title_now, location.index, most)} to: ${changesSaid(item, updateMask, most)}`;
  }
  if ("updateFormInfo" in request) {
    const { info, updateMask } = request.updateFormInfo;
    return `the form gets ${joined(
      namedIn(updateMask).map(
        (field) =>
          text(
            field,
            field === "title" ? info.title : info.description,
            most
          ) ?? `no ${field}`
      )
    )}`;
  }
  const { emailCollectionType, quizSettings } = request.updateSettings.settings;
  return joined([
    quizSettings &&
      (quizSettings.isQuiz
        ? "make it a quiz"
        : "no longer a quiz: all points, right answers and feedback are deleted for good"),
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
  ...form
}: OnForm & { readonly requests: readonly NamedRequest[] }): Line => ({
  account,
  says: ({ isAmple, most }) =>
    `Change ${formCalled(form, most)} (${seenBy(published_now, isAmple)}): ${requests.map((request) => requestSaid(request, most)).join("; ")}`,
});

const KINDS = {
  image: "the image",
  other: "the item",
  page_break: "the section heading",
  question: "the question",
  question_group: "the grid of questions",
  text: "the text block",
  video: "the video",
} as const;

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
    `Delete ${KINDS[item_kind]} ${thereCalled(item_title_now, index_now, most)} from ${formCalled(form, most)} (${seenBy(published_now, isAmple)}) for good, with all that is set on it; ${item_kind === "page_break" ? "choices may no longer lead there" : "answers to it may no longer show"}`,
});
