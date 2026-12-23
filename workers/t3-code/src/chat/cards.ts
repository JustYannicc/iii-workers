// T3's questions as iii's cards, and the card's answer as T3 wants it. A card holds one to four
// questions with two to four short choices each; any other question, and every permission, is answered in T3.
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
const LONGEST_QUESTION = 1000;
const LONGEST_DESCRIPTION = 300;

const choices = (one: Question) =>
  new Set(one.options.map(({ label }) => label));

const fits = (one: Question) =>
  one.options.length >= 2 &&
  one.options.length <= MOST_CHOICES &&
  choices(one).size === one.options.length &&
  one.header.trim() !== "" &&
  one.question.trim() !== "" &&
  one.header.length <= LONGEST_CHOICE &&
  one.question.length <= LONGEST_QUESTION &&
  one.options.every(
    ({ description, label }) =>
      label.trim() !== "" &&
      label.length <= LONGEST_CHOICE &&
      (description ?? "").length <= LONGEST_DESCRIPTION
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
    question: one.question,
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
