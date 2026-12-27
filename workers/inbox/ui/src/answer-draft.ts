import { InboxError } from "../../src/contracts.ts";
import type { Item, Reply } from "../../src/contracts.ts";

interface Prompt {
  readonly choices: readonly string[];
  readonly freeText: boolean;
  readonly multiple: boolean;
}

/** Keep a prompt's reply in exactly one mode when a choice is selected. */
export const choose = (prompt: Prompt, reply: Reply, choice: string): Reply => {
  const picked = reply.choices.includes(choice);
  let choices: readonly string[];
  if (prompt.multiple && picked) {
    choices = reply.choices.filter((value) => value !== choice);
  } else if (prompt.multiple) {
    choices = [...reply.choices, choice];
  } else if (picked) {
    choices = [];
  } else {
    choices = [choice];
  }
  return { choices };
};

/** Free text replaces choices because the answer contract accepts one form per prompt. */
export const write = (text: string): Reply => ({ choices: [], text });

/** Whether a question can still be answered here. One that expired in its chat stays open, without prompts. */
const takesAnswer = ({ prompts, status }: Item) =>
  status === "open" && prompts.length > 0;

/**
 * Whether an answer was begun and not sent. A question the list does not have is over, unless the
 * list could not be read, or came without what waits in chats: then it may be back at the next read.
 */
export const unsent = (
  drafts: Readonly<Record<string, readonly Reply[]>>,
  list:
    | { readonly items: readonly Item[]; readonly stockAvailable: boolean }
    | undefined
) =>
  Object.entries(drafts).some(([id, replies]) => {
    const item = list?.items.find((listed) => listed.id === id);
    const waits =
      item === undefined ? list?.stockAvailable !== true : takesAnswer(item);
    return (
      waits &&
      replies.some(
        ({ choices, text = "" }) => choices.length > 0 || text.trim() !== ""
      )
    );
  });

/** Every prompt needs an answer accepted by its offered controls before the form can submit. */
export const ready = (prompts: readonly Prompt[], replies: readonly Reply[]) =>
  prompts.length > 0 &&
  prompts.every((prompt, index) => {
    const reply = replies[index];
    if (reply === undefined) {
      return false;
    }
    const hasChoice = reply.choices.some((choice) =>
      prompt.choices.includes(choice)
    );
    const hasText = prompt.freeText && (reply.text?.trim().length ?? 0) > 0;
    return hasChoice || hasText;
  });

export const answerErrorMessage = (error: Error) => {
  if (error instanceof InboxError) {
    if (error.reason === "forbidden") {
      return "This console connection does not have permission to answer questions.";
    }
    if (error.reason === "expired") {
      return "This question has expired.";
    }
    if (error.reason === "closed" || error.reason === "conflict") {
      return "This question is already closed.";
    }
  }
  return "Couldn’t save this answer. Refresh the page and check its status.";
};
