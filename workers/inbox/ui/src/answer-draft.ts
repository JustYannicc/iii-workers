import { InboxError } from "../../src/contracts.ts";
import type { Reply } from "../../src/contracts.ts";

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
