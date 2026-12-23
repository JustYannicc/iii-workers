// Which way into a service a new account takes, where there are several.
import { ChoiceSelect } from "console-blocks/choice-select";
import { Field, FieldLabel } from "console-blocks/ui/field";
import { useId } from "react";

import type { Service } from "./service.ts";

export const WayChoice = ({
  onChange,
  service,
}: {
  /** None where the service has one way in. */
  readonly onChange: ((way: string) => void) | undefined;
  readonly service: Service;
}) => {
  const id = useId();
  const ways = service.ways ?? [];
  return onChange === undefined || ways.length < 2 ? null : (
    <Field>
      <FieldLabel htmlFor={id}>How to connect</FieldLabel>
      <ChoiceSelect
        id={id}
        label="How to connect"
        onChange={onChange}
        options={ways.map(({ about, id: value, name }) => ({
          about,
          label: name,
          value,
        }))}
        value={service.id}
      />
    </Field>
  );
};
