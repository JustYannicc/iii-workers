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
import { useId, useState } from "react";
import type { ComponentType, SubmitEvent } from "react";

import { inputSecret } from "../../src/input-names.ts";
import type { InputRow } from "./suites.ts";

/** The console's secrets field, when this console has one (older ones do not). */
export type SecretField = ComponentType<SecretKeyFieldProps> | undefined;

/** Who may read a secret given here: connect alone. */
const READERS: readonly string[] = ["connect"];

const REFERENCE = /^secret:\/\/\S+$/u;

/**
 * The secret's reference, from the console's own secrets field. A console without one cannot take
 * it here: the page names no secret and asks for none by name.
 */
const SecretInput = ({
  field: ConsoleField,
  label,
  name,
  value,
  onChange,
}: {
  field: SecretField;
  label: string;
  name: string;
  value: string | undefined;
  onChange: (next: string | undefined) => void;
}) =>
  ConsoleField === undefined ? (
    <FieldDescription>
      This console cannot take {label} here. Update iii&rsquo;s console to give
      it.
    </FieldDescription>
  ) : (
    <ConsoleField
      consumers={READERS}
      label={label}
      name={name}
      onChange={onChange}
      value={value}
    />
  );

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

/** Gives or replaces one of an account's inputs: a text through the secrets field, or a file. */
export const InputForm = ({
  input,
  account,
  field,
  onGive,
}: {
  input: InputRow;
  account: string;
  field: SecretField;
  onGive: (value: InputValue) => void;
}) => {
  const [secret, setSecret] = useState<string | undefined>(undefined);
  const [file, setFile] = useState<File | undefined>(undefined);
  const [problem, setProblem] = useState<string | null>(null);
  const id = useId();
  const submit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (input.kind === "file") {
      if (file === undefined) {
        setProblem(`Choose ${input.label}.`);
        return;
      }
      setProblem(null);
      void readBase64(file)
        .then((fileBase64) => {
          onGive({ fileBase64 });
          return fileBase64;
        })
        .catch(() => {
          setProblem("The file could not be read.");
        });
      return;
    }
    if (secret === undefined || !REFERENCE.test(secret)) {
      setProblem(`Give ${input.label}.`);
      return;
    }
    setProblem(null);
    onGive({ secret });
    setSecret(undefined);
  };
  return (
    <form className="flex flex-col gap-2" noValidate onSubmit={submit}>
      {input.kind === "file" ? (
        <Field>
          <FieldLabel htmlFor={`${id}-file`}>{input.label}</FieldLabel>
          <Input
            id={`${id}-file`}
            onChange={(event) => {
              setFile(event.currentTarget.files?.[0]);
            }}
            type="file"
          />
        </Field>
      ) : (
        <SecretInput
          field={field}
          label={input.label}
          name={inputSecret(input.service, account, input.name)}
          onChange={setSecret}
          value={secret}
        />
      )}
      {problem !== null && <FieldError>{problem}</FieldError>}
      {(input.kind === "file" || field !== undefined) && (
        <div>
          <Button size="sm" type="submit" variant="outline">
            {input.given ? "Replace" : "Give it"}
          </Button>
        </div>
      )}
    </form>
  );
};
