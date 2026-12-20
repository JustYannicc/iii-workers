// A form in a sheet that asks for one line of text: Rename on a suite's account and on an account
// a worker signs in. Kept apart from manage.tsx, whose dialogs come from iii's console, so a page
// test draws it without the console.
import { FormSheet } from "console-blocks/blocks/forms";
import { Button } from "console-blocks/ui/button";
import { Field, FieldError, FieldLabel } from "console-blocks/ui/field";
import { Input } from "console-blocks/ui/input";
import { useId, useState } from "react";

/** A form in a sheet that asks for one line of text and hands it on, or says why it cannot. */
export const OneLine = ({
  open,
  onOpenChange,
  title,
  description,
  label,
  initial,
  placeholder,
  submit,
  check,
  onSubmit,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
  label: string;
  initial: string;
  placeholder: string;
  submit: string;
  check: (typed: string) => string | null;
  onSubmit: (typed: string) => void;
}) => {
  const [typed, setTyped] = useState(initial);
  const [problem, setProblem] = useState<string | null>(null);
  const field = useId();
  // Opened again, the form starts from the account as it is now.
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setTyped(initial);
      setProblem(null);
    }
  }
  return (
    <FormSheet
      description={description}
      footer={
        <>
          <Button type="submit">{submit}</Button>
          <Button
            onClick={() => {
              onOpenChange(false);
            }}
            type="button"
            variant="outline"
          >
            Cancel
          </Button>
        </>
      }
      onOpenChange={onOpenChange}
      onSubmit={(event) => {
        event.preventDefault();
        const why = check(typed);
        setProblem(why);
        if (why !== null) {
          return;
        }
        onOpenChange(false);
        onSubmit(typed);
      }}
      open={open}
      title={title}
    >
      <Field data-invalid={problem === null ? undefined : true}>
        <FieldLabel htmlFor={field}>{label}</FieldLabel>
        <Input
          aria-describedby={problem === null ? undefined : `${field}-problem`}
          aria-invalid={problem === null ? undefined : true}
          autoComplete="off"
          id={field}
          onChange={(event) => {
            setTyped(event.currentTarget.value);
          }}
          placeholder={placeholder}
          value={typed}
        />
        {problem !== null && (
          <FieldError id={`${field}-problem`}>{problem}</FieldError>
        )}
      </Field>
    </FormSheet>
  );
};
