// What a suite still needs before anyone can connect it, given on the page: the OAuth app the
// instance has not been given, or a key service's key. A key goes through the console's own secrets
// field (host.components.SecretKeyField), which keeps it in iii's secrets worker for connect and
// hands this page only its secret://NAME reference. An app's client secret is pasted into a masked
// field and handed once to connect, which keeps it; the field is cleared when it is saved.
import { Button, Input } from "@iii-dev/console-ui";
import type { SecretKeyFieldProps } from "@iii-dev/console-ui";
import { useId, useState } from "react";
import type { ComponentType, SubmitEvent } from "react";

import { inputSecret } from "../../src/input-names.ts";
import { GetIt } from "./get-it.tsx";
import type { InputRow, Mutable, SuiteRow } from "./suites.ts";

/** The console's secrets field, when this console has one (older ones do not). */
export type SecretField = ComponentType<SecretKeyFieldProps> | undefined;

/** Who may read a secret given here: connect alone. */
const READERS: readonly string[] = ["connect"];

const REFERENCE = /^secret:\/\/\S+$/u;

/** The secret's reference: from the console's field, or typed as secret://NAME where it has none. */
const SecretInput = ({
  field: Field,
  id,
  label,
  name,
  value,
  onChange,
  keysUrl,
}: {
  field: SecretField;
  id: string;
  label: string;
  name: string;
  value: string | undefined;
  onChange: (next: string | undefined) => void;
  /** Where the key is made, which the console's field links to. */
  keysUrl?: string | undefined;
}) => {
  if (Field !== undefined) {
    return keysUrl === undefined ? (
      <Field
        consumers={READERS}
        label={label}
        name={name}
        onChange={onChange}
        value={value}
      />
    ) : (
      <Field
        consumers={READERS}
        keysUrl={keysUrl}
        label={label}
        name={name}
        onChange={onChange}
        value={value}
      />
    );
  }
  return (
    <>
      <label className="connect-ui-label" htmlFor={id}>
        {label}, as secret://NAME
      </label>
      <Input
        id={id}
        onChange={(next) => {
          onChange(next === "" ? undefined : next);
        }}
        placeholder={`secret://${name}`}
        value={value ?? ""}
      />
      <p className="connect-ui-quiet">
        Keep it in iii&rsquo;s secrets worker, readable by connect, and give its
        name here.
      </p>
    </>
  );
};

/** What the app form takes, the client secret as pasted. */
export interface AppInput {
  readonly clientId: string;
  readonly secret?: string;
  readonly site?: string;
}

/** Why the app form cannot be saved as it is, if it cannot. */
const whyNotApp = (clientId: string, site: string | undefined) => {
  if (clientId === "") {
    return "Give the app's client ID.";
  }
  return site === "" ? "Give the site the app was registered at." : null;
};

/** A suite nobody can sign in to until the instance has its OAuth app: where to register it, and the form. */
export const AppNeeded = ({
  suite,
  onSave,
}: {
  suite: SuiteRow;
  onSave: (given: AppInput) => void;
}) => {
  const [clientId, setClientId] = useState("");
  const [secret, setSecret] = useState("");
  const [site, setSite] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const id = useId();
  const needs = suite.needsApp;
  if (needs === undefined) {
    return null;
  }
  const submit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    const given = needs.site === undefined ? undefined : site.trim();
    const why = whyNotApp(clientId.trim(), given);
    setProblem(why);
    if (why !== null) {
      return;
    }
    const app: Mutable<AppInput> = {
      clientId: clientId.trim(),
    };
    if (secret !== "") {
      app.secret = secret;
    }
    if (given !== undefined) {
      app.site = given;
    }
    onSave(app);
    setClientId("");
    setSecret("");
  };
  return (
    <form className="connect-ui-give" onSubmit={submit}>
      <p className="connect-ui-give-why">
        Nobody can connect {suite.name} until this instance has its OAuth app.
        Register one at {suite.name} with this redirect address, then give its
        client ID and secret here.
      </p>
      <GetIt from={needs.from} what="the app" />
      <code className="connect-ui-redirect">{needs.redirect}</code>
      <label className="connect-ui-label" htmlFor={`${id}-client`}>
        Client ID
      </label>
      <Input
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
          <Input id={`${id}-site`} onChange={setSite} value={site} />
        </>
      )}
      <label className="connect-ui-label" htmlFor={`${id}-secret`}>
        Client secret
      </label>
      {/* A plain masked field: connect keeps the value, and nothing of it is shown again. */}
      <Input
        autoComplete="off"
        id={`${id}-secret`}
        onChange={setSecret}
        spellCheck={false}
        type="password"
        value={secret}
      />
      <div className="connect-ui-add-row">
        <Button size="sm" type="submit" variant="primary">
          Save the app
        </Button>
      </div>
      {problem !== null && (
        <p className="connect-ui-error" role="alert">
          {problem}
        </p>
      )}
    </form>
  );
};

/** What the key form hands the page: the key as pasted, and the site and fields when it asks for them. */
export interface KeyInput {
  /** The key as pasted; left out, the key saved on the page before and never connected. */
  readonly key?: string;
  readonly site?: string;
  /** The plain fields beside the key, by name. */
  readonly fields?: Readonly<Record<string, string>>;
}

/**
 * A key service's key, given here in one step: paste it and press Connect. Connect keeps it, checks
 * it with the service and names the account for whom the service says it is. The key stays in the
 * field until the account is connected, so a check that fails is tried again without pasting.
 */
export const KeyForm = ({
  suite,
  onLink,
}: {
  suite: SuiteRow;
  onLink: (given: KeyInput) => void;
}) => {
  const [key, setKey] = useState("");
  const [site, setSite] = useState("");
  const asked = suite.keyHere?.fields ?? [];
  const [values, setValues] = useState<Readonly<Record<string, string>>>(() =>
    Object.fromEntries(asked.map((each) => [each.name, each.default ?? ""]))
  );
  const [problem, setProblem] = useState<string | null>(null);
  const id = useId();
  const siteName = suite.keyHere?.site;
  const empty = asked.find((each) => (values[each.name] ?? "").trim() === "");
  const given = site.trim().toLowerCase();
  const submit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    let why: string | null = null;
    if (siteName !== undefined && given === "") {
      why = `Give the ${siteName}.`;
    } else if (empty !== undefined) {
      why = `Give the ${empty.label}.`;
    } else if (key.trim() === "") {
      why = `Paste the ${suite.name} key.`;
    }
    setProblem(why);
    if (why !== null) {
      return;
    }
    const input: Mutable<KeyInput> = { key: key.trim() };
    if (siteName !== undefined) {
      input.site = given;
    }
    if (asked.length > 0) {
      input.fields = Object.fromEntries(
        asked.map((each) => [each.name, (values[each.name] ?? "").trim()])
      );
    }
    // The key stays in the field: a check that fails is tried again without pasting it twice.
    // The form goes once the account is connected.
    onLink(input);
  };
  return (
    <form className="connect-ui-give" onSubmit={submit}>
      {siteName !== undefined && (
        <>
          <label className="connect-ui-label" htmlFor={`${id}-site`}>
            {siteName}
          </label>
          <Input id={`${id}-site`} onChange={setSite} value={site} />
          <GetIt from={suite.keyHere?.siteFrom} what="the address" />
        </>
      )}
      {asked.map((each) => (
        <div className="connect-ui-field" key={each.name}>
          <label className="connect-ui-label" htmlFor={`${id}-${each.name}`}>
            {each.label}
          </label>
          <Input
            id={`${id}-${each.name}`}
            onChange={(next) => {
              setValues({ ...values, [each.name]: next });
            }}
            value={values[each.name] ?? ""}
          />
          <GetIt from={each.from} what={`the ${each.label}`} />
        </div>
      ))}
      <label className="connect-ui-label" htmlFor={`${id}-key`}>
        {suite.name} key
      </label>
      <Input
        autoComplete="off"
        id={`${id}-key`}
        onChange={setKey}
        spellCheck={false}
        type="password"
        value={key}
      />
      <GetIt from={suite.keyHere?.keyFrom} what="the key" />
      <div className="connect-ui-add-row">
        <Button size="sm" type="submit" variant="primary">
          Connect {suite.name}
        </Button>
      </div>
      {problem !== null && (
        <p className="connect-ui-error" role="alert">
          {problem}
        </p>
      )}
    </form>
  );
};

/** What the input form hands the page: a text's reference, or a file's bytes in base64. */
export interface InputValue {
  readonly secret?: string;
  readonly fileBase64?: string;
}

/** A file read in the browser, as base64: the bytes go to connect, never anywhere else. */
const readBase64 = async (file: File): Promise<string> => {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCodePoint(byte);
  }
  return btoa(binary);
};

/** Gives or replaces one of an account's inputs: a text through the secrets field, or a file. */
export const InputForm = ({
  input,
  account,
  field,
  onGive,
}: {
  input: InputRow;
  account: string;
  field: SecretField;
  onGive: (value: InputValue) => void;
}) => {
  const [secret, setSecret] = useState<string | undefined>(undefined);
  const [file, setFile] = useState<File | undefined>(undefined);
  const [problem, setProblem] = useState<string | null>(null);
  const id = useId();
  const submit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (input.kind === "file") {
      if (file === undefined) {
        setProblem(`Choose ${input.label}.`);
        return;
      }
      setProblem(null);
      void readBase64(file)
        .then((fileBase64) => {
          onGive({ fileBase64 });
          return fileBase64;
        })
        .catch(() => {
          setProblem("The file could not be read.");
        });
      return;
    }
    if (secret === undefined || !REFERENCE.test(secret)) {
      setProblem(`Give ${input.label}.`);
      return;
    }
    setProblem(null);
    onGive({ secret });
    setSecret(undefined);
  };
  return (
    <form className="connect-ui-give" onSubmit={submit}>
      {input.kind === "file" ? (
        <>
          <label className="connect-ui-label" htmlFor={`${id}-file`}>
            {input.label}
          </label>
          <input
            id={`${id}-file`}
            onChange={(event) => {
              setFile(event.currentTarget.files?.[0]);
            }}
            type="file"
          />
        </>
      ) : (
        <SecretInput
          field={field}
          id={`${id}-secret`}
          label={input.label}
          name={inputSecret(input.service, account, input.name)}
          onChange={setSecret}
          value={secret}
        />
      )}
      <div className="connect-ui-add-row">
        <Button size="sm" type="submit" variant="secondary">
          {input.given ? "Replace" : "Give it"}
        </Button>
      </div>
      {problem !== null && (
        <p className="connect-ui-error" role="alert">
          {problem}
        </p>
      )}
    </form>
  );
};
