// An unreadable choice gives the form no defaults.
import { useId } from "react";

import { switchName } from "../agents-way-words.ts";
import type { UsesChange } from "../manage.ts";

type Way = NonNullable<UsesChange["way"]>;
export type Answers = Partial<Omit<Way, "account_id">>;

const Question = <T extends string>({
  answers,
  choose,
  question,
  selected,
}: {
  readonly answers: readonly (readonly [T, string, boolean?])[];
  readonly choose: (value: T) => void;
  readonly question: string;
  readonly selected: T | undefined;
}) => {
  const id = useId();
  return (
    <fieldset className="min-w-0">
      <legend>{question}</legend>
      {answers.map(([value, label, disabled]) => (
        <div className="flex items-start gap-2.5 py-1" key={value}>
          <input
            checked={selected === value}
            className="accent-primary mt-0.5 size-4 shrink-0"
            disabled={disabled}
            id={`${id}-${value}`}
            name={id}
            onChange={() => {
              choose(value);
            }}
            type="radio"
            value={value}
          />
          <label htmlFor={`${id}-${value}`}>{label}</label>
        </div>
      ))}
    </fieldset>
  );
};

/** The normal way needs no answers about the tools: it is kept as where nobody ever chose. */
const NORMAL = {
  agents_after_untick: "by_date",
  agents_use: "api",
  without_tool: "undecided",
} as const;

const wayOf = (answers: Answers, ready: boolean) => {
  const { agents_use, agents_after_untick, without_tool } = answers;
  if (agents_use === "api") {
    return NORMAL;
  }
  return agents_use === "tools" &&
    ready &&
    agents_after_untick !== undefined &&
    without_tool !== undefined
    ? { agents_after_untick, agents_use, without_tool }
    : undefined;
};

export const chooseAgain = (
  account_id: string,
  name: string,
  ready: boolean,
  answers: Answers,
  change: (answers: Answers) => void
) => {
  const way = wayOf(answers, ready);
  const unfinished = way === undefined && Object.keys(answers).length > 0;
  return {
    blocked: unfinished,
    unfinished,
    ...(way !== undefined && { change: { account_id, ...way } }),
    control: (
      <div className="flex min-w-0 flex-col gap-2 border-t px-2 pt-3">
        <p>iii can&apos;t read the earlier choice for agents. Choose again.</p>
        <Question<Way["agents_use"]>
          answers={[
            ["api", "Agents use the normal way"],
            ["tools", switchName(name), !ready],
          ]}
          choose={(value) => {
            change({ ...answers, agents_use: value });
          }}
          question="How should agents use this account?"
          selected={answers.agents_use}
        />
        {!ready && <p>Sign in for agents to use the tools.</p>}
        {answers.agents_use === "tools" && (
          <>
            <Question<"api" | "refuse">
              answers={[
                ["api", "Use the normal way"],
                ["refuse", "Don't do it"],
              ]}
              choose={(value) => {
                change({ ...answers, without_tool: value });
              }}
              question={`Where ${name} has no tool for something:`}
              selected={
                answers.without_tool === "undecided"
                  ? undefined
                  : answers.without_tool
              }
            />
            <Question<Way["agents_after_untick"]>
              answers={[
                ["refuse", "Stop using this account"],
                [
                  "by_date",
                  `Use the normal way until ${name}'s rule for AI agents starts`,
                ],
                ["api", "Keep using the normal way"],
              ]}
              choose={(value) => {
                change({ ...answers, agents_after_untick: value });
              }}
              question={`When ${name}'s tools are turned off:`}
              selected={answers.agents_after_untick}
            />
          </>
        )}
      </div>
    ),
  };
};
