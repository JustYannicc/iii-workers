// The OAuth app a suite's instance has not been given, given on the page: where to register it,
// and its form. The client secret is pasted into a masked field, read from it once when the form is
// sent and handed to connect, which keeps it. No React state ever holds it: the field is a native
// input nothing controls (secret-field.ts), blanked as it is read, whatever the form does next, and
// blanked again when the tab is hidden, after a while with nothing typed, and when the form goes.
// The kit's Button and Input come in as `controls`, so this module imports nothing of the kit at
// run time and renders as it is in a test; the page draws it in a sheet (sheets.tsx).
import { useId, useState } from "react";
import type { ChangeEvent, ComponentType, ReactNode, SubmitEvent } from "react";

import { GetIt } from "./get-it.tsx";
import { useOneSend } from "./one-send.ts";
import {
  IDLE_BLANK_MS,
  SECRET_INPUT_CLASS,
  takeSecret,
  useSecretField,
} from "./secret-field.ts";
import type { Mutable, SuiteRow } from "./suites.ts";

/** What the app form takes, the client secret as pasted. */
export interface AppInput {
  readonly clientId: string;
  readonly secret?: string;
  readonly site?: string;
}

/** What the forms ask of a button: the kit's Button takes it. */
export interface ControlButtonProps {
  readonly children?: ReactNode;
  readonly type?: "button" | "submit";
  readonly variant?: "default" | "outline";
  readonly onClick?: () => void;
  readonly disabled?: boolean;
}

/** What the forms ask of a text field: the kit's Input takes it. */
export interface ControlInputProps {
  readonly id?: string;
  readonly value?: string;
  readonly placeholder?: string;
  readonly autoComplete?: string;
  readonly onChange?: (event: ChangeEvent<HTMLInputElement>) => void;
}

/** The controls the forms are drawn with: the kit's on the page, plain elements in a test. */
export interface AppControls {
  readonly Button: ComponentType<ControlButtonProps>;
  readonly Input: ComponentType<ControlInputProps>;
  /** A button that copies a value, beside the redirect address; left out, the address alone. */
  readonly Copy?: ComponentType<{
    readonly value: string;
    readonly label?: string;
  }>;
}

/** What a suite still needs for its app: where it sends people back, and the site when apps are per site. */
type AppNeeds = NonNullable<SuiteRow["needsApp"]>;

/** Why the app form cannot be saved as it is, if it cannot. */
const whyNotApp = (clientId: string, site: string | undefined) => {
  if (clientId === "") {
    return "Give the app's client ID.";
  }
  return site === "" ? "Give the site the app was registered at." : null;
};

/** What a save says when the page blanked a pasted secret that was never sent. */
const CLEARED = "The secret was cleared for safety. Paste it again.";

const LABEL = "text-sm font-medium";

const AppForm = ({
  name,
  needs,
  controls: { Button: SaveButton, Input: TextInput, Copy },
  idleMs,
  onSave,
  footer,
  pending = false,
}: {
  name: string;
  needs: AppNeeds;
  controls: AppControls;
  idleMs: number;
  onSave: (given: AppInput) => Promise<void>;
  footer?: ReactNode;
  /** Whether the page has a save of this app in flight already. */
  pending?: boolean;
}) => {
  const [clientId, setClientId] = useState("");
  const [site, setSite] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  // Whether the page blanked what was pasted without sending it, since it was last typed in: only
  // that, never the value. A save then asks for it again rather than set the app without it.
  const { clearedRef, fieldRef } = useSecretField(idleMs);
  const id = useId();
  const { busy, inFlight, send } = useOneSend();
  const submit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    // A save in flight is answered first: nothing is read or sent again meanwhile.
    if (inFlight() || pending) {
      return;
    }
    const secret = takeSecret(fieldRef.current);
    if (secret === "" && clearedRef.current) {
      setProblem(CLEARED);
      return;
    }
    const given = needs.site === undefined ? undefined : site.trim();
    const why = whyNotApp(clientId.trim(), given);
    if (why !== null) {
      // Blanked unsent: the next save asks for it again.
      clearedRef.current = secret !== "";
      setProblem(
        secret === "" ? why : `${why} Then paste the client secret again.`
      );
      return;
    }
    clearedRef.current = false;
    setProblem(null);
    const app: Mutable<AppInput> = { clientId: clientId.trim() };
    if (secret !== "") {
      app.secret = secret;
    }
    if (given !== undefined) {
      app.site = given;
    }
    void send(async () => {
      await onSave(app);
    });
    setClientId("");
  };
  return (
    <form className="flex min-h-0 flex-1 flex-col" noValidate onSubmit={submit}>
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 py-2">
        <p className="text-muted-foreground text-sm text-pretty">
          Nobody can connect {name} until this instance has its OAuth app.
          Register one at {name} with this redirect address, then give its
          client ID and secret here.
        </p>
        <GetIt from={needs.from} what="the app" />
        <div className="bg-muted flex min-w-0 items-center gap-2 rounded-lg px-2.5 py-1.5">
          <code className="min-w-0 flex-1 font-mono text-xs [overflow-wrap:anywhere]">
            {needs.redirect}
          </code>
          {Copy === undefined ? null : (
            <Copy label="Copy the redirect address" value={needs.redirect} />
          )}
        </div>
        <div className="flex flex-col gap-2">
          <label className={LABEL} htmlFor={`${id}-client`}>
            Client ID
          </label>
          <TextInput
            autoComplete="off"
            id={`${id}-client`}
            onChange={(event) => {
              setClientId(event.currentTarget.value);
            }}
            placeholder="The app's client ID"
            value={clientId}
          />
        </div>
        {needs.site !== undefined && (
          <div className="flex flex-col gap-2">
            <label className={LABEL} htmlFor={`${id}-site`}>
              {needs.site}
            </label>
            <TextInput
              id={`${id}-site`}
              onChange={(event) => {
                setSite(event.currentTarget.value);
              }}
              value={site}
            />
          </div>
        )}
        <div className="flex flex-col gap-2">
          <label className={LABEL} htmlFor={`${id}-secret`}>
            Client secret
          </label>
          {/* Native and uncontrolled: the kit's and the console's Input keep their value in React state. */}
          <input
            autoComplete="off"
            className={`connect-ui-secret ${SECRET_INPUT_CLASS}`}
            id={`${id}-secret`}
            ref={fieldRef}
            spellCheck={false}
            type="password"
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
        <SaveButton disabled={busy || pending} type="submit">
          Save the app
        </SaveButton>
      </div>
    </form>
  );
};

/** A suite nobody can sign in to until the instance has its OAuth app; nothing once it has one. */
export const AppNeeded = ({
  suite,
  controls,
  idleMs = IDLE_BLANK_MS,
  onSave,
  footer,
  pending = false,
}: {
  suite: SuiteRow;
  controls: AppControls;
  /** How long a pasted secret may sit with nothing typed before it is blanked. */
  idleMs?: number;
  onSave: (given: AppInput) => Promise<void>;
  /** Drawn under the fields, such as what connect said of the last save. */
  footer?: ReactNode;
  /** Whether the page has a save of this app in flight already. */
  pending?: boolean;
}) =>
  suite.needsApp === undefined ? null : (
    <AppForm
      controls={controls}
      footer={footer}
      pending={pending}
      idleMs={idleMs}
      name={suite.name}
      needs={suite.needsApp}
      onSave={onSave}
    />
  );
