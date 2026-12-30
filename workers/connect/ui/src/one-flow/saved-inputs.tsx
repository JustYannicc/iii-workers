// What the person gave an account beside its sign-in and connect still keeps, such as a password for
// one function: each by its label and what it is for, and the question before one is deleted.
import { Dialog } from "console-blocks/dialog";
import { Button } from "console-blocks/ui/button";
import { useBroadcasting, usePrivateQuestion } from "iii-effect-ui/react";
import { useId, useState } from "react";
import type { ReactElement, ReactNode } from "react";

import {
  deleteTitle,
  inputAloud,
  savedAhead,
  savedUntil,
} from "../ahead-words.ts";
import { inputName, stopsWithout } from "../asked-words.ts";
import { inQuestion } from "../called.ts";
import { useSettledPress } from "../double-press.ts";
import { calledIn } from "../look.ts";
import type { Manage } from "../manage.ts";
import { useOneSend } from "../one-send.ts";
import type { AccountRow, InputRow, SuiteRow } from "../suites.ts";
import { isGivenAhead, whoseOf } from "./ahead.ts";
import type { InputAhead } from "./ahead.ts";
import { Said } from "./app-form.tsx";
import { Covered } from "./covered.tsx";

/** What one is; given for somebody, also for whom. */
const SavedName = ({
  input,
  name,
}: {
  readonly input: InputRow;
  readonly name: string;
}) => {
  const live = useBroadcasting();
  return isGivenAhead(input) ? (
    <Covered
      called={whoseOf(input.ahead)}
      text={savedAhead(name, input.ahead, live)}
    />
  ) : (
    name
  );
};

/** What it is for, after until when it is kept; nothing where neither is said. */
const aboutOf = (input: InputRow): string =>
  [isGivenAhead(input) ? savedUntil(input.ahead) : undefined, input.purpose]
    .filter((said) => said !== undefined)
    .join(" ");

export const SavedInputs = ({
  inputs,
  onDelete,
  onReplace,
  stayed,
  suite,
}: {
  readonly inputs: readonly InputRow[];
  /** Asks about one, which deletes nothing yet. */
  readonly onDelete: (input: InputRow) => void;
  /** Opens the form for another in the place of one that was given for somebody. */
  readonly onReplace: (input: InputAhead) => void;
  /** Why one that was to be deleted is still there. */
  readonly stayed: string | undefined;
  readonly suite: SuiteRow;
}) => {
  const id = useId();
  const live = useBroadcasting();
  return (
    <div className="flex flex-col gap-2 border-t pt-4">
      <p className="font-medium" id={id}>
        Saved for this account
      </p>
      <ul aria-labelledby={id} className="flex flex-col gap-3">
        {inputs.map((input) => (
          <li
            className="flex items-start gap-3"
            key={`${input.service}:${input.name}`}
          >
            <div className="flex min-w-0 flex-1 flex-col wrap-anywhere">
              <span>
                <SavedName input={input} name={inputName(suite, input)} />
              </span>
              {aboutOf(input) !== "" && (
                <span className="text-muted-foreground text-xs text-pretty">
                  {aboutOf(input)}
                </span>
              )}
            </div>
            {isGivenAhead(input) && (
              <Button
                aria-label={`Replace ${inputAloud(inputName(suite, input), input, live)}`}
                className="shrink-0"
                onClick={() => {
                  onReplace(input);
                }}
                size="sm"
                variant="outline"
              >
                Replace
              </Button>
            )}
            <Button
              aria-label={`Delete ${inputAloud(inputName(suite, input), input, live)}`}
              className="shrink-0"
              onClick={() => {
                onDelete(input);
              }}
              size="sm"
              variant="outline"
            >
              Delete
            </Button>
          </li>
        ))}
      </ul>
      <Said said={stayed} />
    </div>
  );
};

const DeleteQuestion = ({
  busy,
  input,
  logo,
  onClose,
  onYes,
  problem,
  row,
  suite,
}: {
  readonly busy: boolean;
  readonly input: InputRow;
  readonly logo: ReactNode;
  readonly onClose: () => void;
  readonly onYes: () => void;
  /** Why it stayed. */
  readonly problem: string | undefined;
  readonly row: AccountRow;
  readonly suite: SuiteRow;
}) => {
  const { live, wasRead } = usePrivateQuestion();
  return (
    <Dialog
      description={inQuestion(calledIn(suite, row), live)}
      footer={
        <>
          <Button disabled={busy} onClick={onClose} variant="ghost">
            Cancel
          </Button>
          <Button
            disabled={busy}
            onClick={() => {
              if (wasRead()) {
                onYes();
              }
            }}
            variant="destructive"
          >
            Delete
          </Button>
        </>
      }
      logo={logo}
      onClose={onClose}
      open
      title={deleteTitle(inputName(suite, input), input, live)}
    >
      <p className="text-pretty">{stopsWithout(input)}</p>
      {input.purpose !== undefined && (
        <p className="text-muted-foreground text-pretty">{input.purpose}</p>
      )}
      <p className="text-pretty">
        The account stays. If something needs this again, iii asks you for it.
      </p>
      <Said said={problem} />
    </Dialog>
  );
};

interface DeletesInput {
  /** Asks about one, which deletes nothing yet. */
  readonly onDelete: (input: InputRow) => void;
  readonly question: ReactElement | undefined;
  /** Why the last one stayed, once its question went because the input is somebody else's by now. */
  readonly stayed: string | undefined;
}

/**
 * The question before a saved input is deleted, in place of the dialog that lists it. It stays until
 * connect answered, so that a refusal is always read.
 */
export const useDeleteInput = ({
  logo,
  manage,
  row,
  suite,
}: {
  readonly logo: ReactNode;
  readonly manage: Manage;
  readonly row: AccountRow;
  readonly suite: SuiteRow;
}): DeletesInput => {
  const { busy, inFlight, send } = useOneSend();
  const [asked, setAsked] = useState<InputRow>();
  // Why the one asked about stayed.
  const [problem, setProblem] = useState<{ of: InputRow; why: string }>();
  // The question's Delete can lie where the list's was: a double press would agree to it unread.
  const { pressed } = useSettledPress();
  const onDelete = (input: InputRow) => {
    pressed();
    setProblem(undefined);
    setAsked(input);
  };
  if (asked === undefined) {
    const isThere = row.saved?.some(
      ({ name, service }) =>
        name === problem?.of.name && service === problem.of.service
    );
    return {
      onDelete,
      question: undefined,
      stayed: isThere === true ? problem?.why : undefined,
    };
  }
  const input = row.saved?.find(
    ({ ahead, name, service }) =>
      name === asked.name &&
      service === asked.service &&
      // Given for somebody else by now, it is not the one the question names.
      ahead?.for?.id === asked.ahead?.for?.id
  );
  if (input === undefined) {
    // Gone meanwhile, such as in another window: given again, it is not asked about by itself.
    setAsked(undefined);
    return { onDelete, question: undefined, stayed: undefined };
  }
  const close = () => {
    if (!inFlight()) {
      setAsked(undefined);
      setProblem(undefined);
    }
  };
  const agree = async () => {
    if (inFlight()) {
      return;
    }
    setProblem(undefined);
    await send(async () => {
      const why = await manage.deleteInput(suite, row, input);
      // By now the question may be about another: this answer is not that one's.
      if (why === undefined) {
        setAsked((now) => (now === asked ? undefined : now));
      } else {
        setProblem({ of: asked, why });
      }
    });
  };
  const question = (
    <DeleteQuestion
      busy={busy}
      input={input}
      logo={logo}
      onClose={close}
      onYes={() => {
        void agree();
      }}
      problem={problem?.of === asked ? problem.why : undefined}
      row={row}
      suite={suite}
    />
  );
  return { onDelete, question, stayed: undefined };
};
