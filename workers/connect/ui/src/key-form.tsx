// A key service's key, given here in one step: paste it and press Connect. Connect keeps it, checks
// it with the service and names the account for whom the service says it is. The key's field is a
// native input nothing controls (secret-field.ts), read through its ref, never React state, and
// blanked as it is read, whatever the send does next: a check that fails means pasting it again.
// It is blanked too when the tab is hidden, after a while with nothing typed, and when the form
// goes. The
// kit's Button and Input come in as `controls`, as the app form's do, so it renders in a test.
import { useId, useState } from "react";
import type { ReactNode, SubmitEvent } from "react";

import type { AppControls } from "./app-needed.tsx";
import { pasteWords } from "./declared.ts";
import { GetIt } from "./get-it.tsx";
import { useOneSend } from "./one-send.ts";
import {
  IDLE_BLANK_MS,
  SECRET_INPUT_CLASS,
  takeSecret,
  useSecretField,
} from "./secret-field.ts";
import { fieldName, keyPageAt, siteGiven } from "./site.ts";
import type { Mutable, SuiteRow } from "./suites.ts";

/** What the key form hands the page: the key as pasted, and the site and fields when it asks for them. */
export interface KeyInput {
  /** The key as pasted; left out, the key saved on the page before and never connected. */
  readonly key?: string;
  readonly user?: string;
  readonly site?: string;
  /** The plain fields beside the key, by name. */
  readonly fields?: Readonly<Record<string, string>>;
  /** For a declared service: the consent connect gave, after the person's yes, to replace a key kept where its copy goes. */
  readonly replace?: string;
  /** The account whose key this replaces (Replace key on its row). */
  readonly account?: string;
}

const LABEL = "text-sm font-medium";

/** What a send says when the page blanked a pasted key that was never sent. */
const CLEARED = "The key was cleared for safety. Paste it again.";

/** Why the form cannot be sent as it is, if it cannot. */
const whyNotFields = (
  suite: SuiteRow,
  site: string,
  /** The label of a plain field left empty, if one is. */
  empty: string | undefined
) => {
  const siteName = suite.keyHere?.site;
  if (siteName !== undefined && site === "") {
    return `Give ${fieldName(siteName)}.`;
  }
  return empty === undefined ? null : `Give ${fieldName(empty)}.`;
};

export const KeyForm = ({
  suite,
  controls: { Button: SendButton, Input: TextInput },
  idleMs = IDLE_BLANK_MS,
  onLink,
  footer,
  pending = false,
  replacing = false,
  startSite,
  submitLabel,
}: {
  suite: SuiteRow;
  controls: AppControls;
  /** How long a pasted key may sit with nothing typed before it is blanked. */
  idleMs?: number;
  onLink: (given: KeyInput) => Promise<void>;
  /** Drawn under the fields, such as what connect said of the last try. */
  footer?: ReactNode;
  /** Whether the page has a send of this key in flight already. */
  pending?: boolean;
  /** An existing account keeps its client ID when the field is left blank. */
  replacing?: boolean;
  /** The address the account has, when this is another key for it. */
  startSite?: string | undefined;
  submitLabel?: string;
}) => {
  const [site, setSite] = useState(() => startSite ?? "");
  const [user, setUser] = useState("");
  const labels = suite.keyHere?.labels;
  const secretLabel = labels?.key ?? `${suite.name} key`;
  const asked = suite.keyHere?.fields ?? [];
  const [values, setValues] = useState<Readonly<Record<string, string>>>(() =>
    Object.fromEntries(asked.map((each) => [each.name, each.default ?? ""]))
  );
  const [problem, setProblem] = useState<string | null>(null);
  const { clearedRef, fieldRef } = useSecretField(idleMs);
  const id = useId();
  const siteName = suite.keyHere?.site;
  const empty = asked.find((each) => (values[each.name] ?? "").trim() === "");
  const { busy, inFlight, send } = useOneSend();
  const submit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    // A send in flight, this form's or the page's, is answered first: nothing is read or sent
    // again meanwhile.
    if (inFlight() || pending) {
      return;
    }
    // Taken, as the app's secret is: the field is blank from here on, whatever happens next.
    const key = takeSecret(fieldRef.current).trim();
    if (key === "" && clearedRef.current) {
      setProblem(
        labels === undefined
          ? CLEARED
          : "The secret was cleared for safety. Paste it again."
      );
      return;
    }
    const given = siteGiven(suite.keyHere?.keyFrom, site);
    const client = labels === undefined ? "" : user.trim();
    const missing = !replacing && client === "" ? labels?.user : undefined;
    const why = whyNotFields(suite, given, missing ?? empty?.label);
    if (why !== null) {
      // Blanked unsent: the next send asks for it again.
      clearedRef.current = key !== "";
      const what = labels === undefined ? "key" : "secret";
      setProblem(key === "" ? why : `${why} Then paste the ${what} again.`);
      return;
    }
    if (key === "") {
      setProblem(`Paste the ${secretLabel}.`);
      return;
    }
    clearedRef.current = false;
    setProblem(null);
    const input: Mutable<KeyInput> = { key };
    if (client !== "") {
      input.user = client;
    }
    if (siteName !== undefined) {
      input.site = given;
    }
    if (asked.length > 0) {
      input.fields = Object.fromEntries(
        asked.map((each) => [each.name, (values[each.name] ?? "").trim()])
      );
    }
    void send(async () => {
      await onLink(input);
    });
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
        {labels !== undefined && (
          <div className="flex flex-col gap-2">
            <label className={LABEL} htmlFor={`${id}-user`}>
              {labels.user}
            </label>
            <TextInput
              aria-describedby={replacing ? `${id}-user-hint` : undefined}
              id={`${id}-user`}
              onChange={(event) => {
                setUser(event.currentTarget.value);
              }}
              value={user}
            />
            {replacing && (
              <p className="text-sm" id={`${id}-user-hint`}>
                Leave blank to keep the current {labels.user}.
              </p>
            )}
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
            {secretLabel}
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
          <GetIt
            from={keyPageAt(suite.keyHere?.keyFrom, site)}
            what={labels === undefined ? "the key" : "the client credentials"}
          />
        </div>
        {problem !== null && (
          <p className="text-destructive text-sm" role="alert">
            {problem}
          </p>
        )}
        {footer}
      </div>
      <div className="mt-auto flex flex-col gap-2 p-4 sm:flex-row-reverse sm:justify-start">
        <SendButton disabled={busy || pending} type="submit">
          {submitLabel ?? pasteWords(suite).button}
        </SendButton>
      </div>
    </form>
  );
};
