// A labelled field for something of an account's own that may have a known list, such as a data
// centre or a region: the kit's list field with one, the plain text field without.
import { ChoiceInput } from "console-blocks/choice-input";
import type { Choice } from "console-blocks/choice-input";
import { Field, FieldLabel } from "console-blocks/ui/field";
import { Input } from "console-blocks/ui/input";

export const SiteChoice = ({
  id,
  label,
  options,
  value,
  onChange,
  placeholder,
  invalid = false,
  describedBy,
}: {
  id: string;
  label: string;
  options?: readonly Choice[] | undefined;
  /** What is sent: a choice's value, or the text as typed. */
  value: string;
  onChange: (value: string) => void;
  placeholder?: string | undefined;
  invalid?: boolean;
  /** The id of the text that says what is wrong with it. */
  describedBy?: string | undefined;
}) => {
  const field = {
    "aria-describedby": invalid ? describedBy : undefined,
    "aria-invalid": invalid || undefined,
    autoCapitalize: "none",
    autoComplete: "off",
    id,
    placeholder,
    spellCheck: false,
    value,
  } as const;
  return (
    <Field data-invalid={invalid || undefined}>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      {options === undefined ? (
        <Input
          {...field}
          onChange={(event) => {
            onChange(event.currentTarget.value);
          }}
        />
      ) : (
        <ChoiceInput {...field} onChange={onChange} options={options} />
      )}
    </Field>
  );
};
