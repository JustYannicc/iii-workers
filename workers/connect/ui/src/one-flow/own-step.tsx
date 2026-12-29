// What the waiting step shows of a sign-in its service's own worker runs: a QR code, a code, the
// fields it asks for, or a tab of iii's browser beside the page. A code is drawn only while it
// works, and what a person types sits in fields nothing in React holds, read once on Continue.
import { Button } from "console-blocks/ui/button";
import { useEffect, useId, useState } from "react";

import { QrCode } from "../qr.tsx";
import { SECRET_INPUT_CLASS, takeSecret } from "../secret-field.ts";
import { doThis, lastsFor, secondsLeft } from "../steps.ts";
import type { AskedField, Instead, Phase } from "../steps.ts";
import { useStreams } from "../streams.ts";
import { Said } from "./app-form.tsx";
import { Busy } from "./waiting-step.tsx";

/** The time now, a second at a time, while something shown runs out. */
const useSeconds = () => {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const tick = setInterval(() => {
      setNow(Date.now());
    }, 1000);
    return () => {
      clearInterval(tick);
    };
  }, []);
  return now;
};

const INPUT_TYPE: Readonly<Record<AskedField["kind"], string>> = {
  code: "text",
  password: "password",
  phone: "tel",
  text: "text",
};

const AUTOCOMPLETE: Readonly<Record<AskedField["kind"], string>> = {
  code: "one-time-code",
  password: "off",
  phone: "tel",
  text: "off",
};

type Values = Readonly<Record<string, string>>;

const AskForm = ({
  fields,
  onAnswer,
}: {
  readonly fields: readonly AskedField[];
  readonly onAnswer: (values: Values) => void;
}) => {
  const id = useId();
  const [problem, setProblem] = useState<string>();
  const streams = useStreams();
  return (
    <form
      className="flex flex-col gap-3"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        const { elements } = event.currentTarget;
        const values = Object.fromEntries(
          fields.map(({ name }) => {
            const input = elements.namedItem(name);
            return [
              name,
              input instanceof HTMLInputElement ? takeSecret(input).trim() : "",
            ];
          })
        );
        const empty = fields.find(({ name }) => values[name] === "");
        if (empty !== undefined) {
          setProblem(`Fill in ${empty.label}, then press Continue again.`);
          return;
        }
        setProblem(undefined);
        onAnswer(values);
      }}
    >
      {fields.map((field) => (
        <div className="flex flex-col gap-2" key={field.name}>
          <label className="font-medium" htmlFor={`${id}-${field.name}`}>
            {field.label}
          </label>
          <input
            autoComplete={AUTOCOMPLETE[field.kind]}
            className={SECRET_INPUT_CLASS}
            id={`${id}-${field.name}`}
            inputMode={field.kind === "phone" ? "tel" : undefined}
            // A password is masked and a code is nobody's: what was typed of those stays.
            key={
              field.kind === "phone" || field.kind === "text"
                ? streams
                : undefined
            }
            name={field.name}
            type={INPUT_TYPE[field.kind]}
          />
        </div>
      ))}
      <Said said={problem} />
      <div>
        <Button type="submit">Continue</Button>
      </div>
    </form>
  );
};

const Shown = ({
  name,
  onInstead,
  phase,
}: {
  readonly name: string;
  readonly onInstead: (input: Instead["input"]) => void;
  readonly phase: Extract<Phase, { readonly kind: "code" | "qr" }>;
}) => {
  const now = useSeconds();
  const { expiresAt, instead } = phase;
  const live = secondsLeft(expiresAt, now) > 0;
  return (
    <>
      {live && phase.kind === "qr" && (
        <QrCode data={phase.data} label={`QR code to sign in to ${name}`} />
      )}
      {live && phase.kind === "code" && (
        <p
          aria-label={`Code to sign in to ${name}`}
          className="font-mono text-2xl font-semibold tracking-widest break-all"
        >
          {phase.code}
        </p>
      )}
      <p className="text-muted-foreground">{lastsFor(expiresAt, now)}</p>
      {instead !== undefined && (
        <div>
          <Button
            onClick={() => {
              onInstead(instead.input);
            }}
            size="sm"
            variant="ghost"
          >
            {instead.label}
          </Button>
        </div>
      )}
    </>
  );
};

export const OwnStep = ({
  name,
  onAnswer,
  onInstead,
  onOpenTab,
  phase,
}: {
  /** The service's name. */
  readonly name: string;
  readonly onAnswer: (values: Values) => void;
  readonly onInstead: (input: Instead["input"]) => void;
  readonly onOpenTab: (tab: string) => void;
  readonly phase: Phase;
}) => {
  const what = doThis(phase, name);
  return (
    // ph-no-capture: a console that records sessions leaves out what a step shows or asks.
    <div className="ph-no-capture flex flex-col gap-3">
      {phase.kind === "asking" ? (
        <Busy>{what}</Busy>
      ) : (
        <p className="text-pretty">{what}</p>
      )}
      {(phase.kind === "qr" || phase.kind === "code") && (
        <Shown name={name} onInstead={onInstead} phase={phase} />
      )}
      {phase.kind === "ask" && (
        <AskForm fields={phase.fields} onAnswer={onAnswer} />
      )}
      {phase.kind === "browser" && (
        <div>
          <Button
            onClick={() => {
              onOpenTab(phase.tab);
            }}
            size="sm"
            variant="outline"
          >
            Open the Browser panel
          </Button>
        </div>
      )}
    </div>
  );
};
