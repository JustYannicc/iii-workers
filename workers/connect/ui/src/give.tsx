// The form for one of an account's inputs: a text or a file, read from a native field only when it
// is sent and handed to connect, which keeps it for itself alone. Where it is kept is connect's to
// know, so nothing here names a secret. A key service's key is key-form.tsx, and the OAuth app's form
// app-needed.tsx.
import { Button } from "console-blocks/ui/button";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "console-blocks/ui/field";
import { useContext, useEffect, useId, useRef, useState } from "react";
import type { ReactNode, SubmitEvent } from "react";

import { useOneSend } from "./one-send.ts";
import { PANE_CHECK_MS, PaneContext } from "./pane-visible.ts";
import {
  SECRET_INPUT_CLASS,
  takeSecret,
  useSecretField,
} from "./secret-field.ts";
import { idleFor } from "./sheets.tsx";
import type { InputRow } from "./suites.ts";

/** What the input form hands the page: a text as typed, or a file's bytes in base64. */
export interface InputValue {
  readonly text?: string;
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
 * Gives or replaces one of an account's inputs. A text or a file is taken from its native field when
 * the form is sent, the field emptied first, and handed straight on: React keeps no text, File or
 * base64. While something is typed, chosen or being read, the tab being hidden, the page's pane being
 * hidden or the form going empties the field and cancels the read, so nothing is handed on after. One
 * send at a time, the page's guard included.
 */
export const InputForm = ({
  input,
  heading,
  onGive,
  pending = false,
}: {
  input: InputRow;
  /** What the field is called, drawn as its label; the input's own label when left out. */
  heading?: ReactNode;
  onGive: (value: InputValue) => Promise<void>;
  /** Whether the page has a send of this input in flight already. */
  pending?: boolean;
}) => {
  const [problem, setProblem] = useState<string | null>(null);
  // Whether something is typed, or a file chosen or being read: only then is the pane watched.
  const [holding, setHolding] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const readRef = useRef<FileRead | null>(null);
  const pane = useContext(PaneContext);
  const { clearedRef, fieldRef } = useSecretField(idleFor(pane));
  const { busy, inFlight, send } = useOneSend();
  const id = useId();
  // Hidden, or gone: what was typed or chosen is let go and a read in flight hands nothing on.
  useEffect(() => {
    if (!holding) {
      return;
    }
    const letGo = () => {
      if (readRef.current !== null) {
        readRef.current.cancelled = true;
      }
      takeFile(fileRef.current);
      if (takeSecret(fieldRef.current) !== "") {
        clearedRef.current = true;
      }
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
  }, [clearedRef, fieldRef, holding, pane]);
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
    // Taken, as a key is: the field is blank from here on. A password is sent as typed, spaces too.
    const text = takeSecret(fieldRef.current);
    setHolding(false);
    if (text === "") {
      setProblem(
        clearedRef.current
          ? "It was cleared for safety. Type or paste it again."
          : "Type or paste it first."
      );
      return;
    }
    clearedRef.current = false;
    setProblem(null);
    void send(async () => {
      await onGive({ text });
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
      setProblem("Choose a file first.");
      return;
    }
    setProblem(null);
    void giveFile(chosen);
  };
  const isFile = input.kind === "file";
  const described = input.purpose !== undefined || input.once;
  return (
    <form className="flex flex-col gap-2" noValidate onSubmit={submit}>
      <Field>
        <FieldLabel htmlFor={id}>{heading ?? input.label}</FieldLabel>
        {described && (
          <FieldDescription id={`${id}-about`}>
            {input.purpose}
            {input.once && " It's used once, then forgotten."}
          </FieldDescription>
        )}
        {/* Native and uncontrolled: read through its ref when the form is sent, so React never holds
            what is in it. No other file is picked while one is read. */}
        <input
          aria-describedby={described ? `${id}-about` : undefined}
          autoComplete="off"
          className={`connect-ui-secret ${SECRET_INPUT_CLASS} file:text-foreground file:mr-2 file:border-0 file:bg-transparent file:text-sm file:font-medium`}
          disabled={isFile && busy}
          id={id}
          onChange={() => {
            setHolding(true);
          }}
          ref={isFile ? fileRef : fieldRef}
          spellCheck={false}
          type={isFile ? "file" : "password"}
        />
      </Field>
      {problem !== null && <FieldError>{problem}</FieldError>}
      <div>
        <Button
          aria-label={`${input.given ? "Replace" : "Save"} ${input.label}`}
          disabled={busy || pending}
          size="sm"
          type="submit"
          variant="outline"
        >
          {input.given ? "Replace" : "Save"}
        </Button>
      </div>
    </form>
  );
};
