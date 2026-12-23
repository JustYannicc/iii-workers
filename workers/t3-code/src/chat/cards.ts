// T3's questions as iii's cards, and the card's answer as T3 wants it. A card holds one to four
// questions with two to four short choices each, all of it shown; any other question, and every
// permission, is answered in T3.
import { onOneLine } from "../limits.ts";
import type { cardQuestion } from "./stock.ts";
import type { Item, Question } from "./thread.ts";

type CardQuestion = typeof cardQuestion.Type;
type Asking = Extract<
  Item,
  { readonly type: "approval_request" | "user_input_request" }
>;

type Questions = Extract<Item, { readonly type: "user_input_request" }>;

const MOST_QUESTIONS = 4;
const MOST_CHOICES = 4;
const LONGEST_CHOICE = 80;
/** iii folds what is longer below the question, and a list of more parts, which it splits at `;`. */
const LONGEST_QUESTION = 240;
const MOST_PARTS = 4;
const LONGEST_DESCRIPTION = 300;

/**
 * Whether iii draws the text as it is: it makes one space of several, and of a line break, and
 * some characters nobody sees.
 */
const isDrawn = (words: string) => words.trim() === onOneLine(words);

/** Its words alone, with a space around each. */
const wordsOf = (given: string) =>
  ` ${given
    .toLowerCase()
    .replaceAll(/[^\p{L}\p{N}]+/gu, " ")
    .trim()} `;

/** The question with its header, which iii leaves out or cuts off in places. */
const wholeQuestion = ({ header, question }: Question) =>
  wordsOf(question).includes(wordsOf(header)) && wordsOf(header).trim() !== ""
    ? question.trim()
    : `${header.trim()}: ${question.trim()}`;

const choices = (one: Question) =>
  new Set(one.options.map(({ label }) => label));

/**
 * Whether a card shows all of the question, wherever iii draws it: nobody may say yes to what they
 * were not shown. A preview and an answer filled in beforehand have no place on a card.
 */
const fits = (one: Question) =>
  one.options.length >= 2 &&
  one.options.length <= MOST_CHOICES &&
  choices(one).size === one.options.length &&
  one.header.trim() !== "" &&
  one.question.trim() !== "" &&
  one.header.length <= LONGEST_CHOICE &&
  wholeQuestion(one).length <= LONGEST_QUESTION &&
  wholeQuestion(one).split(/;\s/u).length <= MOST_PARTS &&
  isDrawn(wholeQuestion(one)) &&
  (one.initialAnswer ?? "") === "" &&
  (one.minSelections ?? 1) <= 1 &&
  one.options.every(
    ({ description = "", label, preview = "" }) =>
      label.trim() !== "" &&
      label.length <= LONGEST_CHOICE &&
      isDrawn(label) &&
      description.length <= LONGEST_DESCRIPTION &&
      isDrawn(description) &&
      preview === ""
  );

/** Whether T3 waits for a person here. */
export const isAsking = (item: Item): item is Asking =>
  item.type === "approval_request" || item.type === "user_input_request";

export const isOpen = (item: Asking) =>
  item.status === "waiting" || item.status === "pending";

/**
 * The card for T3's question; undefined when iii's card cannot hold it. A permission never has one:
 * nobody may allow what they were not shown, and T3 names some by a title or a summary only, while
 * iii draws a card in several places, not all of which show each line of it.
 */
export const cardFor = (item: Asking): readonly CardQuestion[] | undefined => {
  if (item.type === "approval_request") {
    return undefined;
  }
  const { questions } = item;
  const headers = new Set(questions.map(({ header }) => header));
  if (
    questions.length === 0 ||
    questions.length > MOST_QUESTIONS ||
    headers.size !== questions.length ||
    !questions.every(fits)
  ) {
    return undefined;
  }
  return questions.map((one) => ({
    header: one.header,
    multi_select: one.multiSelect === true,
    options: one.options.map(({ description, label }) =>
      description === undefined || description === label
        ? { label }
        : { description, label }
    ),
    question: wholeQuestion(one),
  }));
};

export interface CardAnswer {
  readonly choice?: string | null;
  readonly choices?: readonly string[] | null;
  readonly header: string;
  readonly other?: string | null;
}

/** What T3 takes for the choice `label`: its value where it has one of its own. */
const valueOf = (one: Question, label: string) =>
  one.options.find((option) => option.label === label)?.value ?? label;

/** The card's answers for T3, by question. */
export const answerFor = (item: Questions, given: readonly CardAnswer[]) => {
  const answers: Record<string, string | readonly string[]> = {};
  for (const one of item.questions) {
    const answer = given.find(({ header }) => header === one.header);
    const picked = (answer?.choices ?? []).map((label) => valueOf(one, label));
    const own = answer?.other ?? "";
    if (picked.length > 0) {
      answers[one.id] = own === "" ? picked : [...picked, own];
    } else if (own !== "") {
      answers[one.id] = own;
    } else if (answer !== undefined && (answer.choice ?? "") !== "") {
      answers[one.id] = valueOf(one, answer.choice ?? "");
    }
  }
  return { answers };
};
