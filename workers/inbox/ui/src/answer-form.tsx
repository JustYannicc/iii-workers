import { Button } from "console-blocks/ui/button";
import { Field, FieldLabel } from "console-blocks/ui/field";
import { Textarea } from "console-blocks/ui/textarea";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { failureOf } from "iii-effect-ui";
import { useAtom, useAtomValue, useStanding } from "iii-effect-ui/react";
import { Check } from "lucide-react";

import type { Item, Reply } from "../../src/contracts.ts";
import { answerErrorMessage, choose, ready, write } from "./answer-draft.ts";
import { answerItem, drafts, queue } from "./state.ts";

type Prompt = Item["prompts"][number];

const PromptAnswer = ({
  inputId,
  onChange,
  prompt,
  reply,
}: {
  readonly inputId: string;
  readonly onChange: (reply: Reply) => void;
  readonly prompt: Prompt;
  readonly reply: Reply;
}) => (
  <fieldset className="flex min-w-0 flex-col gap-3">
    <legend className="text-sm font-medium">
      {prompt.label.length > 0 ? prompt.label : "Your answer"}
    </legend>
    {prompt.choices.length > 0 ? (
      <div className="flex flex-col gap-2">
        <p className="text-muted-foreground text-xs">
          {prompt.multiple ? "Choose any that fit" : "Choose one"}
        </p>
        <div className="flex flex-wrap gap-2">
          {prompt.choices.map((choice) => {
            const selected = reply.choices.includes(choice);
            return (
              <Button
                aria-pressed={selected}
                className="h-auto min-h-9 max-w-full justify-start text-left whitespace-normal"
                key={choice}
                onClick={() => {
                  onChange(choose(prompt, reply, choice));
                }}
                size="sm"
                type="button"
                variant={selected ? "default" : "outline"}
              >
                {selected ? (
                  <Check aria-hidden data-icon="inline-start" />
                ) : null}
                {choice}
              </Button>
            );
          })}
        </div>
      </div>
    ) : null}
    {prompt.freeText ? (
      <Field>
        <FieldLabel htmlFor={inputId}>Write an answer</FieldLabel>
        <Textarea
          id={inputId}
          onChange={(event) => {
            onChange(write(event.target.value));
          }}
          placeholder="Type your answer"
          value={reply.text ?? ""}
        />
      </Field>
    ) : null}
  </fieldset>
);

const safeId = (id: string) => id.replaceAll(/[^a-zA-Z0-9_-]/gu, "-");

export const AnswerForm = ({ item }: { readonly item: Item }) => {
  const [draftMap, setDraftMap] = useAtom(drafts);
  const [answerResult, submitAnswer] = useAtom(answerItem(item.id));
  // An item from an earlier visit may be answered or expired by now.
  const { kind } = useStanding(useAtomValue(queue));
  if (item.prompts.length === 0) {
    return null;
  }

  const answers =
    draftMap[item.id] ?? item.prompts.map(() => ({ choices: [] }));
  const currentError = AsyncResult.isFailure(answerResult)
    ? failureOf(answerResult)
    : undefined;
  const saving = answerResult.waiting;
  const disabled = saving || kind !== "fresh";
  const canSubmit = ready(item.prompts, answers);
  const promptHasNoAnswerField = item.prompts.some(
    (prompt) => prompt.choices.length === 0 && !prompt.freeText
  );
  let feedback;
  if (currentError !== undefined) {
    feedback = (
      <p className="text-destructive text-sm" role="alert">
        {answerErrorMessage(currentError)}
      </p>
    );
  } else if (
    !canSubmit &&
    (promptHasNoAnswerField || item.prompts.length > 1)
  ) {
    feedback = (
      <output className="text-muted-foreground text-xs">
        {promptHasNoAnswerField
          ? "This question has a prompt with no answer field."
          : "Answer each prompt before sending."}
      </output>
    );
  }

  const updatePrompt = (index: number, reply: Reply) => {
    const next = Array.from(
      { length: item.prompts.length },
      (_, promptIndex) => answers[promptIndex] ?? { choices: [] }
    );
    next[index] = reply;
    setDraftMap({ ...draftMap, [item.id]: next });
  };

  return (
    <form
      className="mt-5 flex flex-col gap-4 border-t pt-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (!canSubmit || disabled) {
          return;
        }
        submitAnswer({ id: item.id, replies: answers });
      }}
    >
      {item.prompts.map((prompt, index) => (
        <PromptAnswer
          inputId={`inbox-${safeId(item.id)}-prompt-${index}`}
          key={`${item.id}-prompt-${index}`}
          onChange={(reply) => {
            updatePrompt(index, reply);
          }}
          prompt={prompt}
          reply={answers[index] ?? { choices: [] }}
        />
      ))}
      {feedback}
      <div className="flex justify-end">
        <Button disabled={disabled || !canSubmit} type="submit">
          {saving ? "Saving…" : "Send answer"}
        </Button>
      </div>
    </form>
  );
};
