// The lines a person approves for what changes on a form: every field of every request, with its
// value. What the line has no words for, the contract does not take.
import { between, clearest, inWords } from "google-suite/words";
import {
  address,
  cutName,
  cutNameSized,
  cutSized,
  exact,
  joined,
  line,
  nothing,
  own,
} from "person-approval/line";
import type { Said } from "person-approval/line";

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

type Part = Said | undefined;
/** The sections a call leads to, by id, with their titles. */
type Sections = ReadonlyMap<string, string | null>;

const isGiven = (part: Part) => part !== undefined;
/** What the call says of these; nothing when it says none of it. */
const given = (parts: readonly Part[]): Part =>
  parts.some(isGiven) ? joined(parts.filter(isGiven)) : undefined;
/** The pieces with a slash between them, as choices and answers stand. */
const slashed = (pieces: readonly Said[]) => between(pieces, line` / `);
/** The same in brackets, or nothing when the call says none of it. */
const aside = (part: Part) => (part === undefined ? nothing : line` (${part})`);

/** `shuffled` or `not shuffled`; nothing when the call does not say. */
const flag = (name: Said, value: boolean | undefined): Part => {
  if (value === undefined) {
    return undefined;
  }
  return value ? name : line`not ${name}`;
};

const text = (name: Said, words: string | undefined): Part =>
  words === undefined ? undefined : line`${name} ${cutSized(words)}`;

const ALIGNED = {
  CENTER: line`center`,
  LEFT: line`left`,
  RIGHT: line`right`,
} as const;
const mediaSaid = (media: Image["properties"]): Part =>
  media === undefined
    ? undefined
    : given([
        media.alignment && ALIGNED[media.alignment],
        media.width === undefined ? undefined : line`${media.width} px`,
      ]);

const imageSaid = (image: Image | undefined): Part =>
  image === undefined
    ? undefined
    : given([
        line`image Google fetches from ${address(image.sourceUri)}`,
        text(line`alt text`, image.altText),
        mediaSaid(image.properties),
      ]);

const videoSaid = (video: Video) =>
  given([line`video ${exact(video.youtubeUri)}`, mediaSaid(video.properties)]);

const GO_TO = {
  NEXT_SECTION: line`to the next section`,
  RESTART_FORM: line`back to the start`,
  SUBMIT_FORM: line`submits the form`,
} as const;

const sectionCalled = (sections: Sections, id: string) => {
  const title = sections.get(id) ?? null;
  return title === null ? line`without a title (${exact(id)})` : cutName(title);
};

/** Places are counted from 1 for the person. */
const nth = (index: number) => line`no. ${index + 1}`;

/** `says` is `exact` where no choice may be cut. */
const optionSaid = (
  option: ChoiceOption,
  sections: Sections,
  says: (words: string) => Said = cutSized
) => {
  const extra = given([
    option.isOther === undefined
      ? undefined
      : flag(line`Other`, option.isOther),
    option.goToAction === undefined ? undefined : GO_TO[option.goToAction],
    option.goToSectionId === undefined
      ? undefined
      : line`to the section ${sectionCalled(sections, option.goToSectionId)}`,
    imageSaid(option.image),
  ]);
  if (option.value === undefined && extra !== undefined) {
    return line`(${extra})`;
  }
  return line`${says(option.value ?? "")}${aside(extra)}`;
};

const CHOICES = {
  CHECKBOX: line`any of`,
  DROP_DOWN: line`from a list`,
  RADIO: line`one of`,
} as const;

/** How a list is said for which the call names what is new: all of it, no choice cut, or that. */
type Listing = LongList | "whole";

/** A long list by each choice that is new in it, with its place, and how many stay. */
const longListSaid = (
  { options, type }: Choice,
  { new: places, reordered }: LongList,
  sections: Sections
) => {
  const fresh = options.flatMap((option, place) =>
    places.includes(place)
      ? [line`${nth(place)} ${optionSaid(option, sections)}`]
      : []
  );
  const stay = line`${options.length - fresh.length} stay, ${reordered ? line`IN ANOTHER ORDER` : line`in their order`}`;
  return line`${CHOICES[type]} ${options.length}: ${slashed([...fresh, stay])}`;
};

/** A list by every choice in it. */
const listSaid = (
  { options, type }: Choice,
  sections: Sections,
  says?: (words: string) => Said
) =>
  line`${CHOICES[type]} ${options.length === 0 ? line`nothing` : slashed(options.map((option) => optionSaid(option, sections, says)))}`;

const choiceSaid = (choice: Choice, sections: Sections, list?: Listing) =>
  given([
    list === undefined || list === "whole"
      ? listSaid(choice, sections, list && exact)
      : longListSaid(choice, list, sections),
    flag(line`shuffled`, choice.shuffle),
  ]);

const feedbackSaid = (name: Said, feedback: Feedback | undefined): Part =>
  feedback === undefined
    ? undefined
    : given([
        text(name, feedback.text),
        ...(feedback.material ?? []).flatMap(({ link, video }) => [
          link === undefined ? undefined : line`link ${address(link.uri)}`,
          text(line`called`, link?.displayText),
          video === undefined
            ? undefined
            : line`video ${exact(video.youtubeUri)}`,
          text(line`called`, video?.displayText),
        ]),
      ]);

const gradingSaid = (grading: Grading) =>
  given([
    line`${grading.pointValue} points`,
    grading.correctAnswers === undefined
      ? undefined
      : line`right: ${
          grading.correctAnswers.answers.length === 0
            ? line`nothing`
            : slashed(
                grading.correctAnswers.answers.map(({ value }) =>
                  cutNameSized(value)
                )
              )
        }`,
    feedbackSaid(line`if right`, grading.whenRight),
    feedbackSaid(line`if wrong`, grading.whenWrong),
    feedbackSaid(line`feedback`, grading.generalFeedback),
  ]);

const dateSaid = ({
  includeTime,
  includeYear,
}: NonNullable<Question["dateQuestion"]>) =>
  given([
    line`a date`,
    flag(line`with time`, includeTime),
    flag(line`with year`, includeYear),
  ]);

const end = (value: number, label: string | undefined) =>
  label === undefined ? line`${value}` : line`${value} ${cutNameSized(label)}`;
const scaleSaid = ({
  high,
  highLabel,
  low,
  lowLabel,
}: NonNullable<Question["scaleQuestion"]>) =>
  line`a scale from ${end(low, lowLabel)} to ${end(high, highLabel)}`;

/** A question, by each of its fields that is given: a new field has no words until it is here. */
const questionSaid = (
  question: Question,
  sections: Sections,
  list?: Listing
) => {
  const said = {
    choiceQuestion:
      question.choiceQuestion &&
      choiceSaid(question.choiceQuestion, sections, list),
    dateQuestion: question.dateQuestion && dateSaid(question.dateQuestion),
    grading: question.grading && gradingSaid(question.grading),
    ratingQuestion:
      question.ratingQuestion &&
      line`a rating of up to ${question.ratingQuestion.ratingScaleLevel} (${own(question.ratingQuestion.iconType)})`,
    required: flag(line`required`, question.required),
    scaleQuestion: question.scaleQuestion && scaleSaid(question.scaleQuestion),
    textQuestion:
      question.textQuestion &&
      (question.textQuestion.paragraph === true
        ? line`a long text`
        : line`a short text`),
    timeQuestion:
      question.timeQuestion &&
      (question.timeQuestion.duration === true
        ? line`a duration`
        : line`a time of day`),
  } satisfies { readonly [Field in keyof Question]-?: Part };
  return given(Object.values(said));
};

const gridSaid = ({ grid, image, questions }: Grid, sections: Sections) =>
  given([
    line`a grid of ${slashed(
      questions.map(
        ({ grading, required, rowQuestion }) =>
          line`${cutNameSized(rowQuestion.title)}${aside(
            given([
              flag(line`required`, required),
              grading && gradingSaid(grading),
            ])
          )}`
      )
    )}: ${choiceSaid(grid.columns, sections) ?? nothing}`,
    flag(line`rows shuffled`, grid.shuffleQuestions),
    imageSaid(image),
  ]);

const newItemSaid = (item: NewItem, sections: Sections) => {
  const { imageItem, questionGroupItem, questionItem, videoItem } = item;
  return given([
    item.title === undefined ? line`untitled` : cutNameSized(item.title),
    item.pageBreakItem && line`a new section`,
    item.textItem && line`a text block`,
    imageItem && imageSaid(imageItem.image),
    questionItem && questionSaid(questionItem.question, sections),
    imageSaid(questionItem?.image),
    questionGroupItem && gridSaid(questionGroupItem, sections),
    videoItem && videoSaid(videoItem.video),
    text(line`caption`, videoItem?.caption),
    text(line`description`, item.description),
    item.itemId === undefined ? undefined : line`id ${exact(item.itemId)}`,
  ]);
};

const PART_GOES = {
  automatic_scoring: line`automatic scoring`,
  choice_leads: line`where its choices lead`,
  feedback: line`feedback`,
  feedback_when_right: line`feedback if right`,
  feedback_when_wrong: line`feedback if wrong`,
  high_label: line`high end's label`,
  link_name: line`a link's name`,
  low_label: line`low end's label`,
  other_choice: line`Other`,
  other_choice_lead: line`where Other leads`,
  shuffle: line`shuffling`,
  something_else: line`something this worker does not know`,
  time: line`time`,
  video_alignment: line`video's alignment`,
  video_width: line`video's width`,
  year: line`year`,
} as const satisfies Record<GonePart, Said>;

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
  isAmple: boolean
): Part => {
  const each = (name: Said, values: readonly string[], after = nothing) =>
    values.length === 0
      ? undefined
      : line`${name} ${slashed(values.map((value) => cutNameSized(value)))}${after}`;
  // A choice that goes and is a right answer is said once, as both.
  const left = choices.map(
    (value) =>
      line`${cutNameSized(value)}${right_answers.includes(value) ? line` (right answer)` : nothing}`
  );
  const isAll = [...FEEDBACK].every((part) => parts.includes(part));
  const goes = given([
    choices.length === 0
      ? undefined
      : line`${choices.length === 1 ? line`choice` : line`choices`} ${slashed(left)}`,
    each(line`where`, leads, line` leads`),
    each(
      line`right answer`,
      right_answers.filter((value) => !choices.includes(value))
    ),
    links.length === 0 ? undefined : line`link ${slashed(links.map(address))}`,
    ...(isAll ? [line`all feedback`] : []),
    ...parts
      .filter((part) => !(isAll && FEEDBACK.has(part)))
      .map((part) =>
        part === "choice_leads" && !isAmple
          ? line`choice leads`
          : PART_GOES[part]
      ),
  ]);
  return goes && line`LOSES ${goes}`;
};

/** What each field a mask names becomes, in words. */
const changesSaid = (
  item: ChangedItem,
  mask: string,
  sections: Sections,
  list?: Listing
) => {
  const question = item.questionItem?.question ?? {};
  return given([
    ...CHANGEABLE.filter(
      (field) => namedIn(mask).includes(field) && !field.startsWith(QUESTION)
    ).map((field) => {
      if (field === `${VIDEO}video`) {
        return item.videoItem?.video && videoSaid(item.videoItem.video);
      }
      const [name, words] =
        field === "title" || field === "description"
          ? [own(field), item[field]]
          : [line`caption`, item.videoItem?.caption];
      return text(name, words) ?? line`no ${name}`;
    }),
    questionSaid(question, sections, list),
    namedIn(mask).includes(`${QUESTION}grading`) &&
    question.grading === undefined
      ? line`no points, right answers or feedback`
      : undefined,
  ]);
};

// https://support.google.com/docs/answer/139706
// https://developers.google.com/workspace/forms/api/reference/rest/v1/forms#EmailCollectionType
const COLLECTS = {
  DO_NOT_COLLECT: line`collect no email addresses`,
  RESPONDER_INPUT: line`nobody can answer without giving an email address`,
  VERIFIED: line`collect the Google address of whoever answers, who has to be signed in and agree`,
} as const;

const KINDS = {
  image: line`image`,
  other: line`item`,
  page_break: line`section heading`,
  question: line`question`,
  question_group: line`grid of questions`,
  text: line`text block`,
  video: line`video`,
} as const;
/** A question's kind in words. */
const ASKS = {
  checkboxes: line`checkboxes`,
  date: line`date`,
  dropdown: line`dropdown`,
  duration: line`duration`,
  file_upload: line`file upload`,
  linear_scale: line`linear scale`,
  multiple_choice: line`multiple choice`,
  paragraph: line`paragraph`,
  rating: line`rating`,
  short_answer: line`short answer`,
  time: line`time`,
} as const satisfies Record<Asked, Said>;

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
): Said => {
  const grading = isAmple
    ? [line`points`, line`right answers`, line`feedback`]
    : [line`grading`];
  const things = [
    ...(isOther && !isGraded ? grading : []),
    ...(isOther || hasRule ? [line`answer rule`] : []),
    ...(hasText ? [line`formatting`, line`links`] : []),
  ];
  const last = things.at(-1);
  if (last === undefined) {
    return nothing;
  }
  const its = isAmple || !isGraded ? line`its ` : nothing;
  const all =
    things.length === 1
      ? last
      : line`${joined(things.slice(0, -1))} and ${last}`;
  return line` (may lose ${its}${all}${isOther ? line`; given answers may not fit` : nothing})`;
};

/**
 * What a form without them shows.
 * https://developers.google.com/workspace/forms/api/reference/rest/v1/forms#Info
 */
const GONE = {
  description: line`no description`,
  title: line`no title: people may see its name in Drive`,
} as const;

const thereCalled = (title: string | null, index: number) =>
  line`${nth(index)} ${title === null ? line`(untitled)` : cutName(title)}`;

type Update = Extract<NamedRequest, { readonly updateItem: object }>;

interface Saying {
  readonly isAmple: boolean;
  /** Whether a long list is said by what is new in it. */
  readonly isListed: boolean;
}

const updateSaid = (
  request: Update,
  { isAmple, isListed }: Saying,
  sections: Sections
) => {
  const { item, location, updateMask } = request.updateItem;
  const { asks_now, gone = {}, item_kind_now, item_title_now } = request;
  const there = thereCalled(item_title_now, location.index);
  // What goes is said first: what comes in its place the call has anyway.
  const goes = goneSaid(gone, isAmple);
  const changes =
    changesSaid(
      item,
      updateMask,
      sections,
      isListed ? request.long_list : request.long_list && "whole"
    ) ?? nothing;
  const told = goes === undefined ? changes : line`${goes}; now ${changes}`;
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
    const from = asks_now === null ? line`an unknown kind` : ASKS[asks_now];
    return line`change ${there} FROM ${from} TO ${ASKS[other]}: ${told}${loses}`;
  }
  const kind =
    asks_now === null ? KINDS[item_kind_now] : line`${ASKS[asks_now]} question`;
  return line`change ${isAmple ? line`the ` : nothing}${kind} ${there}${goes === undefined ? line` to` : nothing}: ${told}${loses}`;
};

const requestSaid = (
  request: NamedRequest,
  {
    isAmple,
    isListed,
    title_now,
  }: Saying & {
    /** The form's title now. */
    readonly title_now: string;
  },
  sections: Sections
): Said => {
  if ("createItem" in request) {
    const { item, location } = request.createItem;
    return line`add as ${nth(location.index)}: ${newItemSaid(item, sections) ?? nothing}`;
  }
  if ("moveItem" in request) {
    const { newLocation, originalLocation } = request.moveItem;
    const { item_kind_now, item_title_now } = request;
    const after =
      item_kind_now === "page_break"
        ? line` (choices that lead there may no longer)`
        : nothing;
    return line`move the ${KINDS[item_kind_now]} ${thereCalled(item_title_now, originalLocation.index)} to ${nth(newLocation.index)}${after}`;
  }
  if ("updateItem" in request) {
    return updateSaid(request, { isAmple, isListed }, sections);
  }
  if ("updateFormInfo" in request) {
    const { info, updateMask } = request.updateFormInfo;
    const said = (field: "description" | "title") =>
      namedIn(updateMask).includes(field)
        ? (text(own(field), info[field]) ?? GONE[field])
        : undefined;
    const parts = [said("title"), said("description")].filter(isGiven);
    const named = namedIn(updateMask);
    const loses = mayLose(
      {
        hasText:
          named.includes("description") ||
          (named.includes("title") && title_now !== ""),
      },
      isAmple
    );
    // What follows from no title does not run on into the description.
    return line`the form gets ${between(parts, said("title") === GONE.title ? line`; ` : line`, `)}${loses}`;
  }
  // https://support.google.com/a/users/answer/13344425: grades are released at once by default, and
  // those given by hand do not come back with the quiz.
  const { emailCollectionType, quizSettings } = request.updateSettings.settings;
  return (
    given([
      quizSettings &&
        (quizSettings.isQuiz
          ? line`make it a quiz: people see their grade at once unless that is set otherwise`
          : line`no longer a quiz: all points, right answers and feedback are deleted for good${isAmple ? line`, and grades given by hand are gone from the form` : line`, grades by hand leave the form`}`),
      emailCollectionType && COLLECTS[emailCollectionType],
    ]) ?? nothing
  );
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
    return line`not published`;
  }
  return isAmple
    ? line`published: whoever answers it sees this`
    : line`PUBLISHED`;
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
}) => {
  const sections = new Map(
    [...sections_now, ...sectionsAdded(requests)].map(({ id, title }) => [
      id,
      title,
    ])
  );
  const saying = (isListed: boolean) =>
    inWords(
      (isAmple) =>
        line`Change ${formCalled(form)} (${seenBy(published_now, isAmple)}): ${between(
          requests.map((request) =>
            requestSaid(
              request,
              { isAmple, isListed, title_now: form.title_now },
              sections
            )
          ),
          line`; `
        )}`,
      { account }
    );
  return clearest([saying(false), saying(true)]);
};

const ANSWERS = line`; answers to it may no longer show`;
/** What may go with a deleted item: only a question has answers. */
const LOST = {
  image: nothing,
  other: ANSWERS,
  page_break: line`; choices may no longer lead there`,
  question: ANSWERS,
  question_group: ANSWERS,
  text: nothing,
  video: nothing,
} as const satisfies Record<keyof typeof KINDS, Said>;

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
}) =>
  inWords(
    (isAmple) =>
      line`Delete the ${KINDS[item_kind]} ${thereCalled(item_title_now, index_now)} from ${formCalled(form)} (${seenBy(published_now, isAmple)}) for good, with all that is set on it${LOST[item_kind]}`,
    { account }
  );
