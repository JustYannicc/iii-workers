// An account's inputs, given on the page: a secret through the console's own secrets field
// (host.components.SecretKeyField), which keeps it in iii's secrets worker for connect and hands
// this page only its secret://NAME reference, or a file's bytes. A key service's key is
// key-form.tsx, and the OAuth app's form app-needed.tsx.
import type { SecretKeyFieldProps } from "@iii-dev/console-ui";
import { Button } from "console-blocks/ui/button";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "console-blocks/ui/field";
import { Input } from "console-blocks/ui/input";
import { useId, useRef, useState } from "react";
import type { ComponentType, SubmitEvent } from "react";

import { inputSecret } from "../../src/input-names.ts";
import { useOneSend } from "./one-send.ts";
import { SECRET_INPUT_CLASS } from "./secret-field.ts";
import type { InputRow } from "./suites.ts";

/** The console's secrets field, when this console has one (older ones do not). */
export type SecretField = ComponentType<SecretKeyFieldProps> | undefined;

/** Who may read a secret given here: connect alone. */
const READERS: readonly string[] = ["connect"];

const REFERENCE = /^secret:\/\/\S+$/u;

/**
 * The secret's reference: from the console's own secrets field, or, on a console without one, typed
 * as a reference to a secret kept in iii's secrets worker. Either way the page holds only the
 * reference, and names no secret.
 */
const SecretInput = ({
  field: ConsoleField,
  id,
  label,
  name,
  value,
  onChange,
}: {
  field: SecretField;
  id: string;
  label: string;
  name: string;
  value: string | undefined;
  onChange: (next: string | undefined) => void;
}) => {
  if (ConsoleField !== undefined) {
    return (
      <ConsoleField
        consumers={READERS}
        label={label}
        name={name}
        onChange={onChange}
        value={value}
      />
    );
  }
  // A reference, never the secret itself, so a field that keeps it in state is fine.
  return (
    <Field>
      <FieldLabel htmlFor={id}>{label}, as a secret reference</FieldLabel>
      <Input
        autoComplete="off"
        id={id}
        onChange={(event) => {
          const next = event.currentTarget.value;
          onChange(next === "" ? undefined : next);
        }}
        placeholder="secret://…"
        value={value ?? ""}
      />
      <FieldDescription>
        Keep it in iii&rsquo;s secrets worker, readable by connect, and give its
        reference here.
      </FieldDescription>
    </Field>
  );
};

/** What the input form hands the page: a text's reference, or a file's bytes in base64. */
export interface InputValue {
  readonly secret?: string;
  readonly fileBase64?: string;
}

/** How many bytes go into one string conversion. */
const BASE64_CHUNK = 0x80_00;

/** A file read in the browser, as base64: the bytes go to connect, never anywhere else. */
const readBase64 = async (file: File): Promise<string> => {
  const bytes = new Uint8Array(await file.arrayBuffer());
  // A chunk at a time: one call per byte is slow for a large file, and one call for all of them
  // overflows the argument list.
  const parts: string[] = [];
  for (let at = 0; at < bytes.length; at += BASE64_CHUNK) {
    parts.push(String.fromCodePoint(...bytes.subarray(at, at + BASE64_CHUNK)));
  }
  return btoa(parts.join(""));
};

/** The chosen file, taken from its field: the field is empty when this returns, and nothing kept it. */
const takeFile = (field: HTMLInputElement | null): File | undefined => {
  if (field === null) {
    return undefined;
  }
  const [chosen] = field.files ?? [];
  field.value = "";
  return chosen;
};

/**
 * Gives or replaces one of an account's inputs: a text through the secrets field, or a file. A file
 * is taken from its native field when the form is sent, the field emptied first, and its bytes
 * handed straight on: no File and no base64 is kept by React. One send at a time.
 */
export const InputForm = ({
  input,
  account,
  field,
  onGive,
}: {
  input: InputRow;
  account: string;
  field: SecretField;
  onGive: (value: InputValue) => Promise<void>;
}) => {
  const [secret, setSecret] = useState<string | undefined>(undefined);
  const [problem, setProblem] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const { busy, inFlight, send } = useOneSend();
  const id = useId();
  const giveFile = async (chosen: File) => {
    await send(async () => {
      let fileBase64: string;
      try {
        fileBase64 = await readBase64(chosen);
      } catch {
        setProblem("The file could not be read.");
        return;
      }
      await onGive({ fileBase64 });
    });
  };
  const submit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    // A send in flight is answered first: nothing is read or sent again meanwhile.
    if (inFlight()) {
      return;
    }
    if (input.kind === "file") {
      const chosen = takeFile(fileRef.current);
      if (chosen === undefined) {
        setProblem(`Choose ${input.label}.`);
        return;
      }
      setProblem(null);
      void giveFile(chosen);
      return;
    }
    if (secret === undefined || !REFERENCE.test(secret)) {
      setProblem(`Give ${input.label}.`);
      return;
    }
    setProblem(null);
    setSecret(undefined);
    void send(async () => {
      await onGive({ secret });
    });
  };
  return (
    <form className="flex flex-col gap-2" noValidate onSubmit={submit}>
      {input.kind === "file" ? (
        <Field>
          <FieldLabel className="sr-only" htmlFor={`${id}-file`}>
            {input.label}
          </FieldLabel>
          {/* Native and uncontrolled: the file is read through the ref when the form is sent. */}
          <input
            className={`${SECRET_INPUT_CLASS} file:text-foreground file:mr-2 file:border-0 file:bg-transparent file:text-sm file:font-medium`}
            id={`${id}-file`}
            ref={fileRef}
            type="file"
          />
        </Field>
      ) : (
        <SecretInput
          field={field}
          id={`${id}-secret`}
          label={input.label}
          name={inputSecret(input.service, account, input.name)}
          onChange={setSecret}
          value={secret}
        />
      )}
      {problem !== null && <FieldError>{problem}</FieldError>}
      <div>
        <Button disabled={busy} size="sm" type="submit" variant="outline">
          {input.given ? "Replace" : "Give it"}
        </Button>
      </div>
    </form>
  );
};
