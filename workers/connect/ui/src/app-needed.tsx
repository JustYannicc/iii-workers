// Add or edit an OAuth client. The secret is pasted into a masked field, read once when the form is
// sent and handed to connect, which keeps it. No React state ever holds it: the field is a native
// input nothing controls (secret-field.ts), blanked as it is read, whatever the form does next, and
// blanked again when the tab is hidden, after a while with nothing typed, and when the form goes.
// The kit's Button and Input come in as `controls`, so this module imports nothing of the kit at
// run time and renders as it is in a test; the page draws it in a sheet (sheets.tsx).
import { useId, useState } from "react";
import type { ChangeEvent, ComponentType, ReactNode, SubmitEvent } from "react";

import { GetIt } from "./get-it.tsx";
import { useOneSend } from "./one-send.ts";
import { RedirectUris } from "./redirect-uris.tsx";
import {
  IDLE_BLANK_MS,
  SECRET_INPUT_CLASS,
  takeSecret,
  useSecretField,
} from "./secret-field.ts";
import { whyNotSite } from "./site.ts";
import type {
  AppInput,
  AppRedirects,
  Mutable,
  OAuthApp,
  SuiteRow,
} from "./suites.ts";

export type { AppInput } from "./suites.ts";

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
  readonly disabled?: boolean;
  readonly id?: string;
  readonly value?: string;
  readonly placeholder?: string;
  readonly autoComplete?: string;
  readonly onChange?: (event: ChangeEvent<HTMLInputElement>) => void;
}

/** What the forms ask of a site's field: SiteChoice takes it. */
export interface ControlSiteProps {
  readonly id: string;
  readonly label: string;
  readonly options?: AppRedirects["siteOptions"] | undefined;
  readonly value: string;
  readonly onChange: (value: string) => void;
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

/** The controls an app's form is drawn with. */
export interface AppFormControls extends AppControls {
  /** A site of the service's: picked from its list where it has one, else typed. */
  readonly SiteField: ComponentType<ControlSiteProps>;
}

/** Why the app form cannot be saved as it is, if it cannot. */
const whyNotApp = (
  clientName: string,
  clientId: string,
  site: string | undefined
) => {
  if (clientName.trim() === "") {
    return "Give this client a name.";
  }
  if (!/^[A-Za-z0-9 .&'+()-]{1,48}$/u.test(clientName.trim())) {
    return "Use 1–48 letters, numbers, spaces, or .&'+()- for the client name.";
  }
  if (clientId.trim() === "") {
    return "Give the app's client ID.";
  }
  return site === "" ? "Give the site the app was made at." : null;
};

/** What a suite's first app is called: a person names one only to tell it from another. */
export const firstAppName = (suiteName: string): string =>
  suiteName
    .replaceAll(/[^A-Za-z0-9 .&'+()-]/gu, "")
    .trim()
    .slice(0, 48) || "App";

/** Why the site typed cannot be one of the service's, if it cannot. An empty one is said later. */
const whyNotTyped = (
  { site: name, siteExample, siteKind }: AppRedirects,
  given: string | undefined
): string | null => {
  if (name === undefined || given === undefined || given === "") {
    return null;
  }
  const asks: Mutable<Parameters<typeof whyNotSite>[0]> = { name };
  if (siteKind !== undefined) {
    asks.kind = siteKind;
  }
  if (siteExample !== undefined) {
    asks.example = siteExample;
  }
  return whyNotSite(asks, given.toLowerCase(), "")?.message ?? null;
};

/** What a save says when the page blanked a pasted secret that was never sent. */
const CLEARED = "The secret was cleared for safety. Paste it again.";

const LABEL = "text-sm font-medium";

const ClientOptions = ({
  client,
  firstClient,
  id,
  makeDefault,
  secretRef,
  onMakeDefaultChange,
}: {
  client: OAuthApp | undefined;
  firstClient: boolean;
  id: string;
  makeDefault: boolean;
  secretRef: ReturnType<typeof useSecretField>["fieldRef"];
  onMakeDefaultChange: (event: ChangeEvent<HTMLInputElement>) => void;
}) => (
  <>
    <div className="flex flex-col gap-2">
      <label className={LABEL} htmlFor={`${id}-secret`}>
        {client === undefined ? "Client secret" : "Replace client secret"}
      </label>
      {/* Native and uncontrolled: the kit's and the console's Input keep its value in React state. */}
      <input
        autoComplete="off"
        className={`connect-ui-secret ${SECRET_INPUT_CLASS}`}
        id={`${id}-secret`}
        ref={secretRef}
        spellCheck={false}
        type="password"
      />
      {client !== undefined && (
        <p className="text-muted-foreground text-xs">
          {client.secretSet
            ? "Leave blank to keep the saved secret."
            : "No secret saved. You can add one here."}
        </p>
      )}
    </div>
    {client !== undefined && client.accounts.length > 0 && (
      <p className="text-muted-foreground text-xs">
        The client ID cannot change while accounts use this client.
      </p>
    )}
    {!firstClient &&
      (client === undefined || (client.usable && !client.isDefault)) && (
        <label className="flex items-center gap-2 text-sm">
          <input
            checked={makeDefault}
            onChange={onMakeDefaultChange}
            type="checkbox"
          />
          Make default for new sign-ins
        </label>
      )}
  </>
);

/** What the form hands on: only what was given. */
const appInput = (typed: {
  clientId: string;
  clientRef: string | undefined;
  makeDefault: boolean;
  name: string;
  secret: string;
  site: string | undefined;
}): AppInput => {
  const app: Mutable<AppInput> = {
    clientId: typed.clientId.trim(),
    name: typed.name.trim(),
  };
  if (typed.clientRef !== undefined) {
    app.clientRef = typed.clientRef;
  }
  if (typed.secret !== "") {
    app.secret = typed.secret;
  }
  if (typed.site !== undefined) {
    app.site = typed.site;
  }
  if (typed.makeDefault) {
    app.makeDefault = true;
  }
  return app;
};

/** One labelled line of the form. */
const TextLine = ({
  id,
  input: TextInput,
  label,
  onText,
  ...field
}: Pick<ControlInputProps, "disabled" | "placeholder"> & {
  id: string;
  input: AppControls["Input"];
  label: string;
  onText: (text: string) => void;
  value: string;
}) => (
  <div className="flex flex-col gap-2">
    <label className={LABEL} htmlFor={id}>
      {label}
    </label>
    <TextInput
      autoComplete="off"
      {...field}
      id={id}
      onChange={(event) => {
        onText(event.currentTarget.value);
      }}
    />
  </div>
);

/** What the form is for, and the address to allow at the service. */
const Introduction = ({
  client,
  Copy,
  name,
  needs,
}: {
  client: OAuthApp | undefined;
  Copy: AppControls["Copy"];
  name: string;
  needs: AppRedirects;
}) => (
  <>
    <p className="text-muted-foreground text-sm text-pretty">
      {client === undefined
        ? `Enter the client ID of your OAuth app at ${name}. Add the client secret if the app uses one.`
        : `Edit ${client.name} for ${name}. Its secret is never shown.`}
    </p>
    {client?.usable === false ? (
      <p className="text-muted-foreground text-sm">
        This client belongs to a previous sign-in address.
      </p>
    ) : (
      <RedirectUris app={client?.redirects ?? needs} Copy={Copy} />
    )}
  </>
);

export const AppForm = ({
  name,
  needs,
  controls: { Button: SaveButton, Input: TextInput, SiteField, Copy },
  idleMs = IDLE_BLANK_MS,
  onSave,
  footer,
  pending = false,
  client,
  firstClient = false,
  onlyClient = false,
  saveLabel,
}: {
  name: string;
  needs: AppRedirects;
  controls: AppFormControls;
  idleMs?: number;
  onSave: (given: AppInput) => Promise<void>;
  footer?: ReactNode;
  /** Whether the page has a save of this app in flight already. */
  pending?: boolean;
  /** The client being edited. Its secret is never read back. */
  client?: OAuthApp | undefined;
  /** The first client at a site becomes the default automatically. */
  firstClient?: boolean;
  /** Whether there is no other client, not even one of an earlier address, to tell it from. */
  onlyClient?: boolean;
  /** What the button says, when saving is not all it does. */
  saveLabel?: string;
}) => {
  const asksName = client !== undefined || !onlyClient;
  const [clientName, setClientName] = useState(
    client?.name ?? (onlyClient ? firstAppName(name) : "")
  );
  const [clientId, setClientId] = useState(client?.clientId ?? "");
  const [site, setSite] = useState("");
  const [makeDefault, setMakeDefault] = useState(false);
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
    const given =
      client !== undefined || needs.site === undefined
        ? undefined
        : site.trim();
    // Before the secret is taken: a site to pick again is no reason to paste it again.
    const wrongSite = whyNotTyped(needs, given);
    if (wrongSite !== null) {
      setProblem(wrongSite);
      return;
    }
    const secret = takeSecret(fieldRef.current);
    if (secret === "" && clearedRef.current) {
      setProblem(CLEARED);
      return;
    }
    const why = whyNotApp(clientName, clientId, given);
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
    const app = appInput({
      clientId,
      clientRef: client?.ref,
      makeDefault: makeDefault && !firstClient,
      name: clientName,
      secret,
      site: given,
    });
    void send(async () => {
      await onSave(app);
    });
  };
  return (
    <form className="flex min-h-0 flex-1 flex-col" noValidate onSubmit={submit}>
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 py-2">
        <Introduction client={client} Copy={Copy} name={name} needs={needs} />
        {asksName && (
          <TextLine
            id={`${id}-name`}
            input={TextInput}
            label="Client name"
            onText={setClientName}
            placeholder="For example, personal or work"
            value={clientName}
          />
        )}
        <TextLine
          disabled={client !== undefined && client.accounts.length > 0}
          id={`${id}-client`}
          input={TextInput}
          label="Client ID"
          onText={setClientId}
          placeholder="The app's client ID"
          value={clientId}
        />
        {client === undefined && needs.site !== undefined && (
          <div className="flex flex-col gap-2">
            <SiteField
              id={`${id}-site`}
              label={needs.site}
              onChange={setSite}
              options={needs.siteOptions}
              value={site}
            />
            <GetIt from={needs.siteFrom} what="the site" />
          </div>
        )}
        <ClientOptions
          client={client}
          firstClient={firstClient}
          id={id}
          makeDefault={makeDefault}
          onMakeDefaultChange={(event) => {
            setMakeDefault(event.currentTarget.checked);
          }}
          secretRef={fieldRef}
        />
        {problem !== null && (
          <p className="text-destructive text-sm" role="alert">
            {problem}
          </p>
        )}
        {footer}
      </div>
      <div className="mt-auto flex flex-col gap-2 p-4 sm:flex-row-reverse sm:justify-start">
        <SaveButton disabled={busy || pending} type="submit">
          {saveLabel ?? (client === undefined ? "Add client" : "Save changes")}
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
  saveLabel,
}: {
  suite: SuiteRow;
  controls: AppFormControls;
  /** How long a pasted secret may sit with nothing typed before it is blanked. */
  idleMs?: number;
  onSave: (given: AppInput) => Promise<void>;
  /** Drawn under the fields, such as what connect said of the last save. */
  footer?: ReactNode;
  /** Whether the page has a save of this app in flight already. */
  pending?: boolean;
  saveLabel?: string;
}) =>
  suite.needsApp === undefined ? null : (
    <AppForm
      {...(saveLabel === undefined ? {} : { saveLabel })}
      controls={controls}
      footer={footer}
      pending={pending}
      idleMs={idleMs}
      name={suite.name}
      needs={suite.needsApp}
      firstClient
      onlyClient={suite.clients === undefined}
      onSave={onSave}
    />
  );
