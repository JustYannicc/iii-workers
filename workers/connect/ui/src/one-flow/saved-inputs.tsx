// What the person gave an account beside its sign-in and connect still keeps, such as a password for
// one function: each by its label and what it is for, and the question before one is deleted.
import { Dialog } from "console-blocks/dialog";
import { Button } from "console-blocks/ui/button";
import { useId, useState } from "react";
import type { ReactElement, ReactNode } from "react";

import { inputName, stopsWithout } from "../asked-words.ts";
import { useSettledPress } from "../double-press.ts";
import { nameOnRow } from "../look.ts";
import type { Manage } from "../manage.ts";
import { useOneSend } from "../one-send.ts";
import type { AccountRow, InputRow, SuiteRow } from "../suites.ts";
import { Said } from "./app-form.tsx";

export const SavedInputs = ({
  inputs,
  onDelete,
  suite,
}: {
  readonly inputs: readonly InputRow[];
  /** Asks about one, which deletes nothing yet. */
  readonly onDelete: (input: InputRow) => void;
  readonly suite: SuiteRow;
}) => {
  const id = useId();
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
              <span>{inputName(suite, input)}</span>
              {input.purpose !== undefined && (
                <span className="text-muted-foreground text-xs text-pretty">
                  {input.purpose}
                </span>
              )}
            </div>
            <Button
              aria-label={`Delete ${inputName(suite, input)}`}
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
    </div>
  );
};

interface DeletesInput {
  /** Asks about one, which deletes nothing yet. */
  readonly onDelete: (input: InputRow) => void;
  readonly question: ReactElement | undefined;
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
    return { onDelete, question: undefined };
  }
  const input = row.saved?.find(
    ({ name, service }) => name === asked.name && service === asked.service
  );
  if (input === undefined) {
    // Gone meanwhile, such as in another window: given again, it is not asked about by itself.
    setAsked(undefined);
    return { onDelete, question: undefined };
  }
  const close = () => {
    if (!inFlight()) {
      setAsked(undefined);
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
    <Dialog
      description={nameOnRow(row)}
      footer={
        <>
          <Button disabled={busy} onClick={close} variant="ghost">
            Cancel
          </Button>
          <Button
            disabled={busy}
            onClick={() => {
              void agree();
            }}
            variant="destructive"
          >
            Delete
          </Button>
        </>
      }
      logo={logo}
      onClose={close}
      open
      title={`Delete “${inputName(suite, input)}”?`}
    >
      <p className="text-pretty">{stopsWithout(input)}</p>
      {input.purpose !== undefined && (
        <p className="text-muted-foreground text-pretty">{input.purpose}</p>
      )}
      <p className="text-pretty">
        The account stays. If something needs this again, iii asks you for it.
      </p>
      <Said said={problem?.of === asked ? problem.why : undefined} />
    </Dialog>
  );
  return { onDelete, question };
};
