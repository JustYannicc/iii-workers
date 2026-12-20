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
import { PANE_CHECK_MS, PaneContext } from "iii-effect-ui/pane";
import { useContext, useEffect, useId, useRef, useState } from "react";
import type { ComponentType, RefObject, SubmitEvent } from "react";

import { inputSecret } from "../../src/input-names.ts";
import { useOneSend } from "./one-send.ts";
import {
  IDLE_BLANK_MS,
  SECRET_INPUT_CLASS,
  takeSecret,
  useSecretField,
} from "./secret-field.ts";
import type { InputRow } from "./suites.ts";

/** The console's secrets field, when this console has one (older ones do not). */
export type SecretField = ComponentType<SecretKeyFieldProps> | undefined;

/** Who may read a secret given here: connect alone. */
const READERS: readonly string[] = ["connect"];

const REFERENCE = /^secret:\/\/\S+$/u;

/**
 * The secret's reference: from the console's own secrets field, or, on a console without one, typed
 * as a reference to a secret kept in iii's secrets worker. Either way the page holds only the
 * reference, and names no secret. The typed field can take a paste, so it is treated as a secret's:
 * native and uncontrolled, read through `fieldRef` and blanked as it is read (secret-field.ts).
 */
const SecretInput = ({
  field: ConsoleField,
  id,
  label,
  name,
  value,
  onChange,
  fieldRef,
}: {
  field: SecretField;
  id: string;
  label: string;
  name: string;
  value: string | undefined;
  onChange: (next: string | undefined) => void;
  fieldRef: RefObject<HTMLInputElement | null>;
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
  return (
    <Field>
      <FieldLabel htmlFor={id}>{label}, as a secret reference</FieldLabel>
      {/* Native and uncontrolled: whatever is pasted here stays out of React, the secret too. */}
      <input
        autoComplete="off"
        className={`connect-ui-secret ${SECRET_INPUT_CLASS}`}
        id={id}
        placeholder="secret://…"
        ref={fieldRef}
        spellCheck={false}
        type="password"
      />
      <FieldDescription>
        Keep it as a secret on this server that Connections may read, and give
        its reference here.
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

/** A file read that is still allowed to hand on what it read. */
interface FileRead {
  cancelled: boolean;
}

/**
 * Gives or replaces one of an account's inputs: a text through the secrets field, or a file. A file
 * is taken from its native field when the form is sent, the field emptied first, and its bytes
 * handed straight on: no File and no base64 is kept by React. While a file is chosen or being
 * read, the tab being hidden, the page's pane being hidden or the form going empties the field and
 * cancels the read, so nothing read is handed on after. One send at a time, the page's guard
 * included.
 */
export const InputForm = ({
  input,
  account,
  field,
  onGive,
  pending = false,
}: {
  input: InputRow;
  account: string;
  field: SecretField;
  onGive: (value: InputValue) => Promise<void>;
  /** Whether the page has a send of this input in flight already. */
  pending?: boolean;
}) => {
  const [secret, setSecret] = useState<string | undefined>(undefined);
  const [problem, setProblem] = useState<string | null>(null);
  // Whether a file is chosen or being read: only then is the pane watched.
  const [holding, setHolding] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const readRef = useRef<FileRead | null>(null);
  const { clearedRef, fieldRef } = useSecretField(IDLE_BLANK_MS);
  const pane = useContext(PaneContext);
  const { busy, inFlight, send } = useOneSend();
  const id = useId();
  // Hidden, or gone: the chosen file is let go and a read in flight hands nothing on.
  useEffect(() => {
    if (!holding) {
      return;
    }
    const letGo = () => {
      if (readRef.current !== null) {
        readRef.current.cancelled = true;
      }
      takeFile(fileRef.current);
      setHolding(false);
    };
    const check = () => {
      if (!pane.shown()) {
        letGo();
      }
    };
    document.addEventListener("visibilitychange", letGo);
    const timer = setInterval(check, PANE_CHECK_MS);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", letGo);
    };
  }, [holding, pane]);
  useEffect(
    () => () => {
      if (readRef.current !== null) {
        readRef.current.cancelled = true;
      }
    },
    []
  );
  const giveFile = async (chosen: File) => {
    const read: FileRead = { cancelled: false };
    readRef.current = read;
    await send(async () => {
      let fileBase64: string;
      try {
        fileBase64 = await readBase64(chosen);
      } catch {
        setProblem("The file could not be read.");
        return;
      }
      // Let go while it was read: nothing is handed on.
      if (read.cancelled) {
        return;
      }
      await onGive({ fileBase64 });
    });
    if (readRef.current === read) {
      readRef.current = null;
      setHolding(false);
    }
  };
  const giveText = () => {
    if (field !== undefined) {
      if (secret === undefined || !REFERENCE.test(secret)) {
        setProblem(`Give ${input.label}.`);
        return;
      }
      setProblem(null);
      setSecret(undefined);
      void send(async () => {
        await onGive({ secret });
      });
      return;
    }
    // Taken, as a secret is: the field is blank from here on.
    const typed = takeSecret(fieldRef.current).trim();
    if (typed === "" && clearedRef.current) {
      setProblem("The reference was cleared for safety. Paste it again.");
      return;
    }
    if (!REFERENCE.test(typed)) {
      setProblem(`Give ${input.label}.`);
      return;
    }
    clearedRef.current = false;
    setProblem(null);
    void send(async () => {
      await onGive({ secret: typed });
    });
  };
  const submit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    // A send in flight, this form's or the page's, is answered first: nothing is read or sent
    // again meanwhile.
    if (inFlight() || pending) {
      return;
    }
    if (input.kind !== "file") {
      giveText();
      return;
    }
    const chosen = takeFile(fileRef.current);
    if (chosen === undefined) {
      setProblem(`Choose ${input.label}.`);
      return;
    }
    setProblem(null);
    void giveFile(chosen);
  };
  return (
    <form className="flex flex-col gap-2" noValidate onSubmit={submit}>
      {input.kind === "file" ? (
        <Field>
          <FieldLabel className="sr-only" htmlFor={`${id}-file`}>
            {input.label}
          </FieldLabel>
          {/* Native and uncontrolled: the file is read through the ref when the form is sent, and
              no other is picked while one is read. */}
          <input
            className={`${SECRET_INPUT_CLASS} file:text-foreground file:mr-2 file:border-0 file:bg-transparent file:text-sm file:font-medium`}
            disabled={busy}
            id={`${id}-file`}
            onChange={() => {
              setHolding(true);
            }}
            ref={fileRef}
            type="file"
          />
        </Field>
      ) : (
        <SecretInput
          field={field}
          fieldRef={fieldRef}
          id={`${id}-secret`}
          label={input.label}
          name={inputSecret(input.service, account, input.name)}
          onChange={setSecret}
          value={secret}
        />
      )}
      {problem !== null && <FieldError>{problem}</FieldError>}
      <div>
        <Button
          disabled={busy || pending}
          size="sm"
          type="submit"
          variant="outline"
        >
          {input.given ? "Replace" : "Give it"}
        </Button>
      </div>
    </form>
  );
};
