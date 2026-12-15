// The OAuth app a suite's instance has not been given, given on the page: where to register it,
// and its form. The client secret is pasted into a masked field, read from it once when the form is
// sent and handed to connect, which keeps it. No React state ever holds it: the field is a native
// input nothing controls, blanked as it is read, whatever the form does next, and blanked again
// when the tab is hidden, after a while with nothing typed, and when the form goes. The console's Button and Input come in as `controls`, so this module imports
// nothing of the console at run time and renders as it is in a test.
import type { Button, Input } from "@iii-dev/console-ui";
import { useId, useLayoutEffect, useRef, useState } from "react";
import type { SubmitEvent } from "react";

import { GetIt } from "./get-it.tsx";
import type { Mutable, SuiteRow } from "./suites.ts";

/** What the app form takes, the client secret as pasted. */
export interface AppInput {
  readonly clientId: string;
  readonly secret?: string;
  readonly site?: string;
}

/** The console's controls the form is drawn with. */
export interface AppControls {
  readonly Button: typeof Button;
  readonly Input: typeof Input;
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

/** How long a pasted secret may sit in its field with nothing typed before it is blanked. */
export const IDLE_BLANK_MS = 120_000;

/** What a save says when the page blanked a pasted secret that was never sent. */
const CLEARED = "The secret was cleared for safety. Paste it again.";

/** What the secret field holds, read once: the field is blank when this returns. */
const takeSecret = (field: HTMLInputElement | null) => {
  if (field === null) {
    return "";
  }
  const { value } = field;
  field.value = "";
  return value;
};

const AppForm = ({
  name,
  needs,
  controls: { Button: SaveButton, Input: TextInput },
  idleMs,
  onSave,
}: {
  name: string;
  needs: AppNeeds;
  controls: AppControls;
  idleMs: number;
  onSave: (given: AppInput) => void;
}) => {
  const [clientId, setClientId] = useState("");
  const [site, setSite] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const secretField = useRef<HTMLInputElement>(null);
  // Whether the page blanked what was pasted without sending it, since it was last typed in: only
  // that, never the value. A save then asks for it again rather than set the app without it.
  const cleared = useRef(false);
  const id = useId();
  // What was pasted and never sent is blanked when the tab is hidden or shown again (any change of
  // its visibility, so a tab switched away from never comes back holding it), after a while with
  // nothing typed, and when the form goes (the app set, here or in another tab, or the page closed).
  useLayoutEffect(() => {
    const field = secretField.current;
    let idle: ReturnType<typeof setTimeout> | undefined;
    const blank = () => {
      if (takeSecret(field) !== "") {
        cleared.current = true;
      }
    };
    const typed = () => {
      cleared.current = false;
      clearTimeout(idle);
      idle = setTimeout(blank, idleMs);
    };
    document.addEventListener("visibilitychange", blank);
    field?.addEventListener("input", typed);
    return () => {
      clearTimeout(idle);
      document.removeEventListener("visibilitychange", blank);
      field?.removeEventListener("input", typed);
      blank();
    };
  }, [idleMs]);
  const submit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    const secret = takeSecret(secretField.current);
    if (secret === "" && cleared.current) {
      setProblem(CLEARED);
      return;
    }
    const given = needs.site === undefined ? undefined : site.trim();
    const why = whyNotApp(clientId.trim(), given);
    if (why !== null) {
      // Blanked unsent: the next save asks for it again.
      cleared.current = secret !== "";
      setProblem(
        secret === "" ? why : `${why} Then paste the client secret again.`
      );
      return;
    }
    cleared.current = false;
    setProblem(null);
    const app: Mutable<AppInput> = { clientId: clientId.trim() };
    if (secret !== "") {
      app.secret = secret;
    }
    if (given !== undefined) {
      app.site = given;
    }
    onSave(app);
    setClientId("");
  };
  return (
    <form className="connect-ui-give" onSubmit={submit}>
      <p className="connect-ui-give-why">
        Nobody can connect {name} until this instance has its OAuth app.
        Register one at {name} with this redirect address, then give its client
        ID and secret here.
      </p>
      <GetIt from={needs.from} what="the app" />
      <code className="connect-ui-redirect">{needs.redirect}</code>
      <label className="connect-ui-label" htmlFor={`${id}-client`}>
        Client ID
      </label>
      <TextInput
        id={`${id}-client`}
        onChange={setClientId}
        placeholder="The app's client ID"
        value={clientId}
      />
      {needs.site !== undefined && (
        <>
          <label className="connect-ui-label" htmlFor={`${id}-site`}>
            {needs.site}
          </label>
          <TextInput id={`${id}-site`} onChange={setSite} value={site} />
        </>
      )}
      <label className="connect-ui-label" htmlFor={`${id}-secret`}>
        Client secret
      </label>
      {/* Native and uncontrolled: the console's Input keeps its value in React state. */}
      <input
        autoComplete="off"
        className="connect-ui-secret"
        id={`${id}-secret`}
        ref={secretField}
        spellCheck={false}
        type="password"
      />
      <div className="connect-ui-add-row">
        <SaveButton size="sm" type="submit" variant="primary">
          Save the app
        </SaveButton>
      </div>
      {problem !== null && (
        <p className="connect-ui-error" role="alert">
          {problem}
        </p>
      )}
    </form>
  );
};

/** A suite nobody can sign in to until the instance has its OAuth app; nothing once it has one. */
export const AppNeeded = ({
  suite,
  controls,
  idleMs = IDLE_BLANK_MS,
  onSave,
}: {
  suite: SuiteRow;
  controls: AppControls;
  /** How long a pasted secret may sit with nothing typed before it is blanked. */
  idleMs?: number;
  onSave: (given: AppInput) => void;
}) =>
  suite.needsApp === undefined ? null : (
    <AppForm
      controls={controls}
      idleMs={idleMs}
      name={suite.name}
      needs={suite.needsApp}
      onSave={onSave}
    />
  );
