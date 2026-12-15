// What a suite still needs before anyone can connect it, given on the page: the OAuth app the
// instance has not been given, or a key service's key. A secret goes through the console's own
// secrets field (host.components.SecretKeyField), which keeps it in iii's secrets worker for connect
// and hands this page only its secret://NAME reference; the page never holds the value.
import { Button, Input } from "@iii-dev/console-ui";
import type { SecretKeyFieldProps } from "@iii-dev/console-ui";
import { useId, useState } from "react";
import type { ComponentType, SubmitEvent } from "react";

import { inputSecret } from "../../src/input-names.ts";
import { GetIt } from "./get-it.tsx";
import { secretName, tidyName } from "./suites.ts";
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

/** What the app form takes, the secret as its reference. */
export interface AppInput {
  readonly clientId: string;
  readonly secret?: string;
  readonly site?: string;
}

/** Why the app form cannot be saved as it is, if it cannot. */
const whyNotApp = (
  clientId: string,
  secret: string | undefined,
  site: string | undefined
) => {
  if (clientId === "") {
    return "Give the app's client ID.";
  }
  if (secret !== undefined && !REFERENCE.test(secret)) {
    return "Give the secret as secret://NAME.";
  }
  return site === "" ? "Give the site the app was registered at." : null;
};

/** A suite nobody can sign in to until the instance has its OAuth app: where to register it, and the form. */
export const AppNeeded = ({
  suite,
  field,
  onSave,
}: {
  suite: SuiteRow;
  field: SecretField;
  onSave: (given: AppInput) => void;
}) => {
  const [clientId, setClientId] = useState("");
  const [secret, setSecret] = useState<string | undefined>(undefined);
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
    const why = whyNotApp(clientId.trim(), secret, given);
    setProblem(why);
    if (why !== null) {
      return;
    }
    const app: Mutable<AppInput> = {
      clientId: clientId.trim(),
    };
    if (secret !== undefined) {
      app.secret = secret;
    }
    if (given !== undefined) {
      app.site = given;
    }
    onSave(app);
    setClientId("");
    setSecret(undefined);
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
      <SecretInput
        field={field}
        id={`${id}-secret`}
        label="Client secret"
        name={secretName(suite.id, "client_secret")}
        onChange={setSecret}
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

/** What the key form takes, the key as its reference, and the site for a service that has one. */
export interface KeyInput {
  readonly account: string;
  readonly secret: string;
  readonly site?: string;
  /** The plain fields beside the key, by name. */
  readonly fields?: Readonly<Record<string, string>>;
}

/** A key service's first key, given here: a name for the account and the key's reference. */
export const KeyForm = ({
  suite,
  field,
  onLink,
}: {
  suite: SuiteRow;
  field: SecretField;
  onLink: (given: KeyInput) => void;
}) => {
  const [name, setName] = useState("main");
  const [secret, setSecret] = useState<string | undefined>(undefined);
  const [site, setSite] = useState("");
  const asked = suite.keyHere?.fields ?? [];
  const [values, setValues] = useState<Readonly<Record<string, string>>>(() =>
    Object.fromEntries(asked.map((each) => [each.name, each.default ?? ""]))
  );
  const [problem, setProblem] = useState<string | null>(null);
  const id = useId();
  const account = tidyName(name);
  const siteName = suite.keyHere?.site;
  const empty = asked.find((each) => (values[each.name] ?? "").trim() === "");
  const given = site.trim().toLowerCase();
  const submit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    let why: string | null = null;
    if (account === "") {
      why = "Give it a name, such as main or work.";
    } else if (siteName !== undefined && given === "") {
      why = `Give the ${siteName}.`;
    } else if (empty !== undefined) {
      why = `Give the ${empty.label}.`;
    } else if (secret === undefined || !REFERENCE.test(secret)) {
      why = `Give the ${suite.name} key.`;
    }
    setProblem(why);
    if (why !== null || secret === undefined) {
      return;
    }
    const key: Mutable<KeyInput> = { account, secret };
    if (siteName !== undefined) {
      key.site = given;
    }
    if (asked.length > 0) {
      key.fields = Object.fromEntries(
        asked.map((each) => [each.name, (values[each.name] ?? "").trim()])
      );
    }
    // The key stays given: a check that fails is tried again with the same key, never pasted
    // twice. The form goes once the account is connected.
    onLink(key);
  };
  return (
    <form className="connect-ui-give" onSubmit={submit}>
      <label className="connect-ui-label" htmlFor={`${id}-name`}>
        A name for this account
      </label>
      <Input id={`${id}-name`} onChange={setName} value={name} />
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
      <SecretInput
        field={field}
        id={`${id}-secret`}
        label={`${suite.name} key`}
        keysUrl={suite.keyHere?.keyFrom?.url}
        name={secretName(suite.keyHere?.service ?? suite.id, account, "key")}
        onChange={setSecret}
        value={secret}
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
