// "Use the sign-in from your own browser": the step it is handed over in, and the question whose
// account it is. What is pasted stands in a native field alone, is read here to say how much of it
// counts, and goes to connect once. No cookie's name or value is ever drawn.
import { Button } from "console-blocks/ui/button";
import { Field, FieldLabel } from "console-blocks/ui/field";
import { Private, usePrivateQuestion } from "iii-effect-ui/react";
import { useId, useRef, useState } from "react";
import type { RefObject } from "react";

import { readOwnSignIn } from "../own-sign-in-text.ts";
import type { OwnSignIn } from "../own-sign-in-text.ts";
import { whyNotRead } from "../own-sign-in.ts";
import { Said } from "./app-form.tsx";
import type { Step, Whose } from "./flow.ts";
import { CLEARED, SecretInput, useSecret } from "./secret-input.tsx";
import type { Service } from "./service.ts";
import type { Brought } from "./use-own-browser.ts";
import { Busy } from "./waiting-step.tsx";

const cookies = (count: number) =>
  `${count} ${count === 1 ? "cookie" : "cookies"}`;

/** How much of it counts, or why none does. */
const countOf = (
  read: OwnSignIn,
  hosts: readonly string[],
  name: string
): string => {
  const why = whyNotRead(read, { hosts, name });
  if (why !== undefined || read.kind !== "read") {
    return why ?? "";
  }
  const own = `${cookies(read.cookies.length)} for ${name}.`;
  return read.others === 0
    ? own
    : `${own} ${read.others} for other sites ${read.others === 1 ? "is" : "are"} left out.`;
};

const HowTo = ({
  host,
  line,
}: {
  readonly host: string;
  /** The one line that holds the sign-in, where the first does not. */
  readonly line: Service["ownLine"];
}) => (
  <ol className="flex list-decimal flex-col gap-1 pl-5">
    <li>
      In your own browser, open {host} where you&apos;re signed in, and its
      developer tools (F12, or Option-Command-I on a Mac).
    </li>
    <li>Choose Network there, then reload the page.</li>
    <li>
      {line === undefined
        ? "Right-click the first line"
        : `Type ${line.name} into the filter and right-click the line that starts with it (${line.host})`}
      , choose Copy, then Copy as cURL, and paste it here.
    </li>
  </ol>
);

const UNREADABLE = "That file couldn't be read. Choose it again, or paste.";

/** A chosen file's text; empty without a file, none for one that cannot be read. */
const textOf = async (file: File | undefined): Promise<string | undefined> => {
  try {
    return (await file?.text()) ?? "";
  } catch {
    return undefined;
  }
};

/** Handing it over. The form's own button is the dialog's. */
const BringStep = ({
  another,
  formId,
  onGive,
  service,
  step,
}: {
  readonly another: string | undefined;
  readonly formId: string;
  /** What was pasted or chosen, once. */
  readonly onGive: (text: string) => void;
  readonly service: Service;
  readonly step: Extract<Step, { readonly at: "bring" }>;
}) => {
  const { name, ownBrowser: hosts = [], ownLine } = service;
  const { fieldRef, take, wasCleared } = useSecret();
  const fileRef: RefObject<HTMLInputElement | null> = useRef(null);
  const fileId = useId();
  const [counted, setCounted] = useState<string>();
  const [said, setSaid] = useState<string>();
  /** A file is read before the step says that the site is asked: a second press sends nothing. */
  const isGiving = useRef(false);
  if (step.trying !== undefined) {
    return (
      <Busy>
        Asking {name} whether it takes this sign-in. Nothing is saved.
      </Busy>
    );
  }
  const count = (text: string) => {
    setSaid(undefined);
    setCounted(
      text === "" ? undefined : countOf(readOwnSignIn(text, hosts), hosts, name)
    );
  };
  const countFile = async (file: File | undefined) => {
    const text = await textOf(file);
    count(text ?? "");
    if (text === undefined) {
      setSaid(UNREADABLE);
    }
  };
  const give = async () => {
    if (isGiving.current) {
      return;
    }
    isGiving.current = true;
    const pasted = take();
    const text =
      pasted === "" ? await textOf(fileRef.current?.files?.[0]) : pasted;
    isGiving.current = false;
    if (text === undefined) {
      setSaid(UNREADABLE);
      return;
    }
    if (text === "") {
      setSaid(wasCleared() ? CLEARED : "Paste it, or choose a file.");
      return;
    }
    // Gone with what was pasted: it says nothing of the next one.
    setCounted(undefined);
    onGive(text);
  };
  return (
    // ph-no-capture: a console that records sessions leaves out what stands here.
    <form
      className="ph-no-capture flex flex-col gap-3"
      id={formId}
      onSubmit={(event) => {
        event.preventDefault();
        void give();
      }}
    >
      <p className="text-pretty">
        For when {name} refuses a new sign-in in iii&apos;s browser: iii takes
        over the one you already have in yours.
      </p>
      <HowTo host={hosts[0] ?? name} line={ownLine} />
      {hosts.length > 1 && (
        <p className="text-pretty">
          {name}&apos;s sign-in is spread over several addresses (
          {hosts.join(", ")}), and what you paste holds one of them. If {name}{" "}
          doesn&apos;t take it, choose a cookie file.
        </p>
      )}
      <div
        onInput={() => {
          // What was given last is what counts, here and when it is sent.
          if (fileRef.current !== null) {
            fileRef.current.value = "";
          }
          count(fieldRef.current?.value ?? "");
        }}
      >
        <SecretInput fieldRef={fieldRef} label="Copied as cURL" />
      </div>
      <Field>
        <FieldLabel htmlFor={fileId}>Or a cookie file</FieldLabel>
        <input
          accept=".txt,.json"
          className="text-sm"
          id={fileId}
          onChange={(event) => {
            take();
            void countFile(event.target.files?.[0]);
          }}
          ref={fileRef}
          type="file"
        />
      </Field>
      <p aria-live="polite">{counted}</p>
      <p className="text-muted-foreground text-pretty">
        Only paste this here, on a page you opened yourself. iii never asks for
        it in a chat or a mail, and no person needs it.
      </p>
      <p className="text-muted-foreground text-pretty">
        It&apos;s the same sign-in as in your browser: signing out there signs
        iii out too. Some sites tie it to one browser, and then it doesn&apos;t
        work here.
      </p>
      {another !== undefined && <p className="text-pretty">{another}</p>}
      <Said said={said ?? step.said} />
    </form>
  );
};

const BEFORE = {
  new: undefined,
  other: "This is another account than before.",
  same: "It's the same account as before.",
  unknown: "iii can't tell whether it's the same account as before.",
} as const satisfies Record<Whose["before"], string | undefined>;

const EmptyClipboard = () => {
  const [said, setSaid] = useState<string>();
  const empty = async () => {
    try {
      // One blank: a browser takes no empty text.
      await navigator.clipboard.writeText(" ");
      setSaid("The clipboard is empty.");
    } catch {
      setSaid("The clipboard couldn't be emptied. Put something else in it.");
    }
  };
  return said === undefined ? (
    <Button
      onClick={() => {
        void empty();
      }}
      size="sm"
      variant="outline"
    >
      Empty the clipboard
    </Button>
  ) : (
    <output className="text-muted-foreground">{said}</output>
  );
};

/** Whose account the site says it is. Nothing is connected before the person's yes. */
export const WhoseStep = ({
  busy,
  noAlso,
  onNo,
  onYes,
  said,
  service,
  whose,
}: {
  /** The yes is on its way. */
  readonly busy: boolean;
  /** What a no does beyond this machine, read before the press. */
  readonly noAlso?: string;
  readonly onNo: () => void;
  readonly onYes: () => void;
  /** Why the last answer did not count. */
  readonly said?: string | undefined;
  readonly service: Pick<Service, "name">;
  readonly whose: Pick<Whose, "before" | "name">;
}) => {
  const { live, wasRead } = usePrivateQuestion();
  const { name } = whose;
  const before = BEFORE[whose.before];
  return (
    <div className="ph-no-capture flex flex-col items-start gap-3">
      {name === undefined ? (
        <p className="text-pretty">
          {service.name} takes it, but iii can&apos;t tell whose account this
          is. Only say yes if you copied it from your own browser.
        </p>
      ) : (
        <p className="text-pretty">
          {service.name} says this is the account of{" "}
          {live ? (
            <Private room="long" value={name} what="name" />
          ) : (
            <strong>{name}</strong>
          )}
          . Is that you?
        </p>
      )}
      {before !== undefined && <p className="text-pretty">{before}</p>}
      {noAlso !== undefined && <p className="text-pretty">{noAlso}</p>}
      <div className="flex flex-wrap gap-2">
        <Button
          disabled={busy}
          onClick={() => {
            if (wasRead()) {
              onYes();
            }
          }}
        >
          Yes, that&apos;s my account
        </Button>
        <Button disabled={busy} onClick={onNo} variant="outline">
          No
        </Button>
      </div>
      <Said said={said} />
      <p className="text-muted-foreground text-pretty">
        What you copied works like a password. Delete the file if you used one.
      </p>
      <EmptyClipboard />
    </div>
  );
};

/** The step of a brought sign-in the dialog is on, if it is on one. */
export const OwnSteps = ({
  brought,
  formId,
  service,
  step,
}: {
  readonly brought: Brought | undefined;
  readonly formId: string;
  readonly service: Service;
  readonly step: Step;
}) => {
  if (brought === undefined) {
    return null;
  }
  if (step.at === "bring") {
    return (
      <BringStep
        another={brought.another}
        formId={formId}
        onGive={(text) => {
          brought.give(text);
        }}
        service={service}
        step={step}
      />
    );
  }
  return step.at === "whose" ? (
    <WhoseStep
      busy={brought.busy}
      onNo={() => {
        brought.refuse();
      }}
      onYes={() => {
        brought.confirm();
      }}
      service={service}
      whose={step}
    />
  ) : null;
};
