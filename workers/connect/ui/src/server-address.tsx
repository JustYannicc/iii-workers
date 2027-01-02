import { Field, FieldLabel } from "console-blocks/ui/field";
import { Input } from "console-blocks/ui/input";
import { useEffect, useId, useRef, useState } from "react";

import { Refusal } from "./mcp-proposals.tsx";
import type { ServerProblem } from "./mcp-server-state.ts";
import { EXAMPLE, WILL_ASK } from "./mcp-server-words.ts";
import type { Reach } from "./needs-you.tsx";
import { typed } from "./one-flow/typed.ts";

export const Address = ({
  busy,
  formId,
  locked,
  problem,
  show,
  submit,
}: {
  readonly busy: boolean;
  readonly formId: string;
  readonly locked: boolean;
  readonly problem: ServerProblem | undefined;
  readonly show: Reach["show"];
  readonly submit: (address: string) => void;
}) => {
  const field = useRef<HTMLInputElement>(null);
  const id = useId();
  const description = useId();
  // The kit puts focus on Close when a dialog opens.
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      field.current?.focus();
    });
    return () => {
      cancelAnimationFrame(frame);
    };
  }, []);
  const [edited, setEdited] = useState(true);
  const [tooLong, setTooLong] = useState(false);
  const answer = edited ? undefined : problem;
  const refusal = tooLong
    ? { said: "Use an address of at most 2,048 characters." }
    : answer;
  return (
    <form
      id={formId}
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (!locked && !busy) {
          const address = typed(new FormData(event.currentTarget), "address");
          if (address.length > 2048) {
            setTooLong(true);
            return;
          }
          setEdited(false);
          submit(address);
        }
      }}
    >
      <Field>
        <FieldLabel htmlFor={id}>Address of the MCP server</FieldLabel>
        <Input
          aria-describedby={description}
          aria-invalid={refusal !== undefined}
          autoComplete="off"
          disabled={busy}
          id={id}
          name="address"
          onInput={() => {
            setEdited(true);
            setTooLong(false);
          }}
          placeholder={EXAMPLE}
          ref={field}
          type="url"
        />
        <div className="flex flex-col items-start gap-2" id={description}>
          {refusal === undefined ? (
            <p className="text-muted-foreground">{WILL_ASK}</p>
          ) : (
            <Refusal problem={refusal} show={show} />
          )}
        </div>
      </Field>
    </form>
  );
};
