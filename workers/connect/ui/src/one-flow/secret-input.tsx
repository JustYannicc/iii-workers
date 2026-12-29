// The one field a secret is pasted into, for a key and for an app's secret alike. It is a native
// input nothing controls, read once when its form is sent (secret-field.ts says why), and it is
// blanked when the page's pane goes out of sight as when the tab does.
import { Field, FieldLabel } from "console-blocks/ui/field";
import { useContext, useEffect, useId } from "react";

import { idleFor, PANE_CHECK_MS, PaneContext } from "../pane-visible.ts";
import {
  SECRET_INPUT_CLASS,
  takeSecret,
  useSecretField,
} from "../secret-field.ts";

/** What a form says when what was pasted was blanked before it was sent. */
export const CLEARED = "It was cleared for safety. Paste it again.";

export const useSecret = () => {
  const pane = useContext(PaneContext);
  const { clearedRef, fieldRef } = useSecretField(idleFor(pane));
  useEffect(() => {
    const timer = setInterval(() => {
      if (!pane.shown() && takeSecret(fieldRef.current) !== "") {
        clearedRef.current = true;
      }
    }, PANE_CHECK_MS);
    return () => {
      clearInterval(timer);
    };
  }, [clearedRef, fieldRef, pane]);
  return {
    fieldRef,
    /** Whether something is typed in it, which is left there. */
    isFilled: () => (fieldRef.current?.value.trim() ?? "") !== "",
    /** The secret, once: the field is blank after. */
    take: () => takeSecret(fieldRef.current).trim(),
    /** Whether the page blanked something that was never sent. */
    wasCleared: () => clearedRef.current,
  };
};

export const SecretInput = ({
  fieldRef,
  label,
  placeholder,
}: {
  readonly fieldRef: ReturnType<typeof useSecret>["fieldRef"];
  readonly label: string;
  readonly placeholder?: string | undefined;
}) => {
  const id = useId();
  return (
    <Field>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <input
        autoComplete="off"
        className={`connect-ui-secret ${SECRET_INPUT_CLASS}`}
        id={id}
        placeholder={placeholder}
        ref={fieldRef}
        spellCheck={false}
        type="password"
      />
    </Field>
  );
};
