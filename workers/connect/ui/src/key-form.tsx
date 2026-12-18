// A key service's key, given here in one step: paste it and press Connect. Connect keeps it, checks
// it with the service and names the account for whom the service says it is. The key's field is a
// native input nothing controls (secret-field.ts), read through its ref, never React state: it
// keeps what was pasted after a save, so a check that fails is tried again without pasting, and is
// blanked when the tab is hidden, after a while with nothing typed, and when the form goes. The
// kit's Button and Input come in as `controls`, as the app form's do, so it renders in a test.
import { useId, useState } from "react";
import type { ReactNode, SubmitEvent } from "react";

import type { AppControls } from "./app-needed.tsx";
import { GetIt } from "./get-it.tsx";
import {
  IDLE_BLANK_MS,
  SECRET_INPUT_CLASS,
  useSecretField,
} from "./secret-field.ts";
import type { Mutable, SuiteRow } from "./suites.ts";

/** What the key form hands the page: the key as pasted, and the site and fields when it asks for them. */
export interface KeyInput {
  /** The key as pasted; left out, the key saved on the page before and never connected. */
  readonly key?: string;
  readonly site?: string;
  /** The plain fields beside the key, by name. */
  readonly fields?: Readonly<Record<string, string>>;
}

const LABEL = "text-sm font-medium";

/** Why the form cannot be sent as it is, if it cannot. */
const whyNotKey = (
  suite: SuiteRow,
  {
    site,
    empty,
    key,
    cleared,
  }: {
    readonly site: string;
    /** The label of a plain field left empty, if one is. */
    readonly empty: string | undefined;
    readonly key: string;
    readonly cleared: boolean;
  }
) => {
  const siteName = suite.keyHere?.site;
  if (siteName !== undefined && site === "") {
    return `Give the ${siteName}.`;
  }
  if (empty !== undefined) {
    return `Give the ${empty}.`;
  }
  if (key !== "") {
    return null;
  }
  return cleared
    ? "The key was cleared for safety. Paste it again."
    : `Paste the ${suite.name} key.`;
};

export const KeyForm = ({
  suite,
  controls: { Button: SendButton, Input: TextInput },
  idleMs = IDLE_BLANK_MS,
  onLink,
  footer,
}: {
  suite: SuiteRow;
  controls: AppControls;
  /** How long a pasted key may sit with nothing typed before it is blanked. */
  idleMs?: number;
  onLink: (given: KeyInput) => void;
  /** Drawn under the fields, such as what connect said of the last try. */
  footer?: ReactNode;
}) => {
  const [site, setSite] = useState("");
  const asked = suite.keyHere?.fields ?? [];
  const [values, setValues] = useState<Readonly<Record<string, string>>>(() =>
    Object.fromEntries(asked.map((each) => [each.name, each.default ?? ""]))
  );
  const [problem, setProblem] = useState<string | null>(null);
  const { clearedRef, fieldRef } = useSecretField(idleMs);
  const id = useId();
  const siteName = suite.keyHere?.site;
  const empty = asked.find((each) => (values[each.name] ?? "").trim() === "");
  const submit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    // Read, not taken: the key stays in its field until the account is connected and the form goes.
    const key = (fieldRef.current?.value ?? "").trim();
    const given = site.trim().toLowerCase();
    const why = whyNotKey(suite, {
      cleared: clearedRef.current,
      empty: empty?.label,
      key,
      site: given,
    });
    setProblem(why);
    if (why !== null) {
      return;
    }
    const input: Mutable<KeyInput> = { key };
    if (siteName !== undefined) {
      input.site = given;
    }
    if (asked.length > 0) {
      input.fields = Object.fromEntries(
        asked.map((each) => [each.name, (values[each.name] ?? "").trim()])
      );
    }
    onLink(input);
  };
  return (
    <form className="flex min-h-0 flex-1 flex-col" noValidate onSubmit={submit}>
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 py-2">
        {siteName !== undefined && (
          <div className="flex flex-col gap-2">
            <label className={LABEL} htmlFor={`${id}-site`}>
              {siteName}
            </label>
            <TextInput
              id={`${id}-site`}
              onChange={(event) => {
                setSite(event.currentTarget.value);
              }}
              value={site}
            />
            <GetIt from={suite.keyHere?.siteFrom} what="the address" />
          </div>
        )}
        {asked.map((each) => (
          <div className="flex flex-col gap-2" key={each.name}>
            <label className={LABEL} htmlFor={`${id}-${each.name}`}>
              {each.label}
            </label>
            <TextInput
              id={`${id}-${each.name}`}
              onChange={(event) => {
                const next = event.currentTarget.value;
                setValues((prev) => ({ ...prev, [each.name]: next }));
              }}
              value={values[each.name] ?? ""}
            />
            <GetIt from={each.from} what={`the ${each.label}`} />
          </div>
        ))}
        <div className="flex flex-col gap-2">
          <label className={LABEL} htmlFor={`${id}-key`}>
            {suite.name} key
          </label>
          {/* Native and uncontrolled: the kit's and the console's Input keep their value in React state. */}
          <input
            autoComplete="off"
            className={`connect-ui-secret ${SECRET_INPUT_CLASS}`}
            id={`${id}-key`}
            ref={fieldRef}
            spellCheck={false}
            type="password"
          />
          <GetIt from={suite.keyHere?.keyFrom} what="the key" />
        </div>
        {problem !== null && (
          <p className="text-destructive text-sm" role="alert">
            {problem}
          </p>
        )}
        {footer}
      </div>
      <div className="mt-auto flex flex-col gap-2 p-4 sm:flex-row-reverse sm:justify-start">
        <SendButton type="submit">Connect {suite.name}</SendButton>
      </div>
    </form>
  );
};
