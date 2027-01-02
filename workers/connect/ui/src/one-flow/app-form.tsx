// The form of an OAuth app, the same for every service: the address to give the service, a link to
// where the app is made, and the two values the service hands back.
import { CopyButton } from "console-blocks/copy-button";
import { Button } from "console-blocks/ui/button";
import { Field, FieldGroup, FieldLabel } from "console-blocks/ui/field";
import { Input } from "console-blocks/ui/input";
import { ChevronRightIcon, ExternalLinkIcon } from "lucide-react";
import { useId, useState } from "react";
import type { ReactNode } from "react";

import { TYPE_AGAIN, useTyped } from "../streams.ts";
import type { Mutable } from "../suites.ts";
import { whyNotAppName } from "./app-name.ts";
import { Covered } from "./covered.tsx";
import { CLEARED, SecretInput, useSecret } from "./secret-input.tsx";
import type { App, AppGiven, From, Service } from "./service.ts";
import { SiteField, whyNotSiteOf } from "./site-field.tsx";
import { typed } from "./typed.ts";

const isHttps = (url: string): boolean => URL.parse(url)?.protocol === "https:";

/** A link to where something is made or found, with what to do there under it. */
export const GetIt = ({
  from,
  words,
}: {
  readonly from: From | undefined;
  readonly words: string;
}) =>
  from === undefined ? null : (
    <div className="flex flex-col items-start gap-1.5">
      {from.url !== undefined && isHttps(from.url) && (
        <Button
          nativeButton={false}
          render={
            <a href={from.url} rel="noopener noreferrer" target="_blank">
              {words}
              <ExternalLinkIcon aria-hidden data-icon="inline-end" />
            </a>
          }
          size="sm"
          variant="outline"
        />
      )}
      {from.how !== undefined && (
        <p className="text-muted-foreground text-pretty">{from.how}</p>
      )}
    </div>
  );

export const Said = ({ said }: { readonly said: string | undefined }) =>
  said === undefined ? null : (
    <p className="text-destructive text-pretty" role="alert">
      <Covered text={said} />
    </p>
  );

const secretHint = ({ noSecret }: App, { appFrom }: Service): string => {
  if (noSecret === true) {
    return "None saved";
  }
  // Another client ID there is an app without one, so connect drops it.
  return appFrom?.noSecret === true
    ? "Leave empty to keep it for this Client ID"
    : "Leave empty to keep it";
};

/** An app made without a secret is asked for none; one that has a secret can still get another. */
const asksForSecret = (service: Service, editing: App | undefined): boolean =>
  editing === undefined
    ? service.appFrom?.noSecret !== true
    : editing.needsNoSecret !== true;

/** What the form gives for a field: what is saved where the page only stands for it. */
const givenIn = (
  form: FormData,
  name: string,
  own: string | undefined
): string => (form.has(name) ? typed(form, name) : (own ?? ""));

/** What was typed, the secret aside. */
const appTyped = (form: FormData, editing: App | undefined) => {
  // An app accounts sign in through stays the same app.
  const clientId =
    editing?.inUse === true
      ? editing.clientId
      : givenIn(form, "client-id", editing?.clientId);
  const given: Mutable<Omit<AppGiven, "secret">> = { clientId };
  // Not in the form while the saved name is covered and nothing else was typed.
  if (form.has("app-name")) {
    given.name = typed(form, "app-name");
  }
  if (form.has("make-default")) {
    given.makeDefault = true;
  }
  return given;
};

/** Why it cannot be saved, the site and the secret aside. */
const whyNotSaved = ({
  clientId,
  name,
}: ReturnType<typeof appTyped>): string | undefined => {
  if (clientId === "") {
    return "Give the app's Client ID.";
  }
  return name === undefined ? undefined : whyNotAppName(name);
};

const REDIRECT = "Redirect address";

/** The address the service sends people back to, to copy. */
const Address = ({ address }: { readonly address: string }) => (
  <div className="bg-muted flex items-center gap-2 rounded-lg py-1 pr-1 pl-2.5">
    <code className="min-w-0 flex-1 font-mono text-xs break-all select-all">
      {address}
    </code>
    <CopyButton label="Copy the redirect address" value={address} />
  </div>
);

/** Where the address goes in an app that is there: exactly, where the service's description says it. */
export const redirectPlace = (name: string, from: Service["appFrom"]): string =>
  from?.redirectIn === undefined
    ? `Add it in the app's settings at ${name}, under the callback or redirect addresses.`
    : `In the app at ${name}: ${from.redirectIn}.`;

/** That address in the app's form: folded away where nobody has to type it in. */
const Redirect = ({
  address,
  folded,
  place,
}: {
  readonly address: string;
  readonly folded: boolean;
  /** Where it goes, for an app that is there. */
  readonly place: string | undefined;
}) => {
  const copied = (
    <div className="flex flex-col gap-1.5">
      <Address address={address} />
      {place !== undefined && (
        <p className="text-muted-foreground text-pretty">{place}</p>
      )}
    </div>
  );
  return folded ? (
    <details className="group">
      <summary className="text-muted-foreground flex cursor-pointer items-center gap-1">
        <ChevronRightIcon
          aria-hidden
          className="size-4 transition-transform group-open:rotate-90 motion-reduce:transition-none"
        />
        {REDIRECT}
      </summary>
      <div className="pt-2">{copied}</div>
    </details>
  ) : (
    <Field>
      <FieldLabel>{REDIRECT}</FieldLabel>
      {copied}
    </Field>
  );
};

/** What to do with the address, where the service says nothing itself. */
const ALLOW_IT =
  "Add the address below to the app's allowed redirect or callback URLs.";

/** What to know of a form that connect opened with everything it needs. */
const FILLED_IN =
  "The name, the rights and the redirect address are filled in already.";

/**
 * What the link leads to for an app that is there. Only a service that names a form for new apps
 * names, beside it, where the person's own are: elsewhere the one page it names may be a guide, on
 * which nobody finds an app.
 */
const ownAppWords = ({ appFrom, name }: Service): string =>
  appFrom?.newUrl === undefined
    ? "Where to get the app"
    : `Find your app at ${name}`;

/** A link to where the service says its apps are, for what to change in the person's own. */
export const WhereTheApp = ({ service }: { readonly service: Service }) => (
  <GetIt
    from={
      service.appFrom?.url === undefined
        ? undefined
        : { url: service.appFrom.url }
    }
    words={ownAppWords(service)}
  />
);

/**
 * For a sign-in through the person's own app that nobody came back from, or that ran out: a service
 * that refuses for the app's sake can say so on its own page alone, and send nobody back.
 */
export const CheckTheApp = ({
  addressAbove = false,
  service,
}: {
  /** Whether the address and where it goes stand above this already. */
  readonly addressAbove?: boolean;
  readonly service: Service;
}) => {
  const { appFrom, name, redirect } = service;
  return (
    <>
      <p className="text-pretty">
        {`If ${name}'s page said something about permissions ("scopes") or the app, change that in the app's settings first.`}
      </p>
      {addressAbove && (
        <p className="text-pretty">
          If it named a redirect or callback address, the app lacks the one
          above.
        </p>
      )}
      {!addressAbove && redirect !== undefined && (
        <div className="flex flex-col gap-1.5">
          <p className="text-pretty">
            {`If it named a redirect or callback address, the app lacks this one. ${redirectPlace(name, appFrom)}`}
          </p>
          <Address address={redirect} />
        </div>
      )}
      <WhereTheApp service={service} />
    </>
  );
};

/** Where the app is made, and the address it has to allow. */
const Making = ({
  editing,
  service,
}: {
  readonly editing: App | undefined;
  readonly service: Service;
}) => {
  const { appFrom, name, redirect } = service;
  if (editing?.outdated === true) {
    return (
      <p className="text-muted-foreground text-pretty">
        It belongs to an address {name} no longer signs in at.
      </p>
    );
  }
  const making = editing === undefined;
  const url = making ? (appFrom?.newUrl ?? appFrom?.url) : appFrom?.url;
  const from: Mutable<From> = {};
  if (url !== undefined) {
    from.url = url;
  }
  if (making) {
    from.how =
      appFrom?.newUrl === undefined
        ? (appFrom?.how ?? ALLOW_IT)
        : [FILLED_IN, appFrom.how].filter(Boolean).join(" ");
  }
  return (
    <>
      <GetIt
        from={from}
        words={making ? `Make the app at ${name}` : ownAppWords(service)}
      />
      {redirect !== undefined && (
        <Redirect
          address={redirect}
          folded={!making || appFrom?.newUrl !== undefined}
          place={making ? undefined : redirectPlace(name, appFrom)}
        />
      )}
    </>
  );
};

/** The hint in a field that says nothing of what is saved. */
const KEEPS = "Leave empty to keep it";

/**
 * A field of what an app has. `hides`: on a stream or a shared screen what is saved can't be read
 * there. It is kept then and is nowhere in the page, nor in what the form sends, and it is back in the
 * field once the console is off it.
 */
const SavedField = ({
  children,
  disabled = false,
  hides,
  label,
  name,
  own,
  required,
  spellCheck,
}: {
  readonly children?: ReactNode;
  readonly disabled?: boolean;
  readonly hides: boolean;
  readonly label: string;
  readonly name: string;
  readonly own: string | undefined;
  readonly required?: boolean;
  readonly spellCheck?: boolean;
}) => {
  const id = useId();
  const { isGone, onText, text } = useTyped({ own });
  const isCovered = hides && !isGone && text === own;
  const keeps = disabled ? "Hidden in broadcast mode" : KEEPS;
  const hint = isCovered ? keeps : undefined;
  return (
    <Field>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <Input
        autoComplete="off"
        disabled={disabled}
        id={id}
        name={isCovered ? undefined : name}
        onChange={({ currentTarget: { value } }) => {
          // Emptied again, it keeps what is saved, as its hint says then.
          onText(value === "" && hides && !isGone ? (own ?? "") : value);
        }}
        placeholder={isGone ? TYPE_AGAIN : hint}
        required={required === true && !isCovered}
        spellCheck={spellCheck}
        value={isCovered ? "" : text}
      />
      {/* Native required would block Save even when Remove this client is ticked. */}
      {isGone && name === "agents-client-id" && (
        <input type="hidden" name="agents-client-id-cleared" value="yes" />
      )}
      {children}
    </Field>
  );
};

const Default = ({
  app,
  others,
}: {
  readonly app: App;
  readonly others: boolean;
}) =>
  !others || app.isDefault === true || app.outdated === true ? null : (
    <label className="flex items-center gap-2.5">
      <input
        className="accent-primary size-4 shrink-0"
        name="make-default"
        type="checkbox"
      />
      Use it for new accounts
    </label>
  );

/** The tick that takes the client for agents off the app, whatever else its part of the form holds. */
const REMOVES_AGENTS = "remove-agents";

/**
 * The app's second client, for agents: folded away, since nothing but a sign-in for agents needs it.
 * Its secret keeps the same rules as the app's own.
 */
const ForAgents = ({
  agents,
  at,
  fieldRef,
}: {
  readonly agents: NonNullable<App["agents"]>;
  /** Whose app it is, by name: where a removed client still is. */
  readonly at: string;
  readonly fieldRef: ReturnType<typeof useSecret>["fieldRef"];
}) => {
  const staysId = useId();
  return (
    <details className="group">
      <summary className="text-muted-foreground flex cursor-pointer items-center gap-1">
        <ChevronRightIcon
          aria-hidden
          className="size-4 transition-transform group-open:rotate-90 motion-reduce:transition-none"
        />
        For agents
      </summary>
      <div className="flex flex-col gap-4 pt-3">
        <p className="text-muted-foreground text-pretty">{agents.how}</p>
        <SavedField
          hides={agents.hidesClientId === true}
          label="Client ID for agents"
          name="agents-client-id"
          own={agents.clientId}
          spellCheck={false}
        />
        <SecretInput
          fieldRef={fieldRef}
          label="Client Secret for agents"
          placeholder={agents.secretSet ? KEEPS : "None saved"}
        />
        {agents.clientId !== undefined && (
          <div className="flex flex-col gap-1">
            <label className="flex items-center gap-2.5">
              <input
                aria-describedby={staysId}
                className="accent-primary size-4 shrink-0"
                name={REMOVES_AGENTS}
                type="checkbox"
              />
              Remove this client
            </label>
            <p className="text-muted-foreground text-pretty" id={staysId}>
              It stays at {at}
              {agents.secretSet
                ? ", and its secret stays saved on this server."
                : "."}
            </p>
          </div>
        )}
      </div>
    </details>
  );
};

/** The id for agents as typed: nothing where that client stays as it is, or goes. */
const agentsIdTyped = (
  form: FormData,
  editing: App | undefined,
  isFilled: boolean
): string | undefined => {
  if (editing?.agents === undefined || form.has(REMOVES_AGENTS)) {
    return;
  }
  const clientId = givenIn(form, "agents-client-id", editing.agents.clientId);
  return !isFilled &&
    !form.has("agents-client-id-cleared") &&
    clientId === (editing.agents.clientId ?? "")
    ? undefined
    : clientId;
};

/**
 * Why the client for agents cannot be saved, looked at before any secret is taken. One without its
 * secret would be refused only after the person said yes at the service.
 */
const whyNotAgents = (
  clientId: string | undefined,
  editing: App | undefined,
  isFilled: boolean
): string | undefined => {
  if (clientId === undefined) {
    return;
  }
  const { agents } = editing ?? {};
  if (clientId === "") {
    return isFilled || agents?.clientId === undefined
      ? "Give the Client ID for agents too."
      : "Give the Client ID for agents, or tick Remove this client.";
  }
  const isKept = agents?.secretSet === true && agents.clientId === clientId;
  return isFilled || isKept
    ? undefined
    : "Give the Client Secret for agents too.";
};

export const AppForm = ({
  editing,
  formId,
  onSave,
  others,
  service,
  site: givenSite = "",
}: {
  readonly editing: App | undefined;
  readonly formId: string;
  readonly onSave: (given: AppGiven) => void;
  /** Whether another app is there that new accounts could sign in through. */
  readonly others: boolean;
  readonly service: Service;
  /** The site given before, for a service whose apps belong to one. */
  readonly site?: string | undefined;
}) => {
  const { fieldRef, take, wasCleared } = useSecret();
  const forAgents = useSecret();
  const [problem, setProblem] = useState<string>();
  const [site, setSite] = useState(givenSite);
  const [wrongSite, setWrongSite] = useState<string>();
  const appSite = editing === undefined ? service.appSite : undefined;
  return (
    <form
      id={formId}
      onSubmit={(event) => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        const given = appTyped(form, editing);
        // Checked before the secret is taken: neither is a reason to paste that again.
        const whySite = appSite && whyNotSiteOf(appSite, site);
        const isFilled = forAgents.isFilled();
        const removes = form.has(REMOVES_AGENTS);
        const agentsId = agentsIdTyped(form, editing, isFilled);
        const agentProblem =
          !removes && !isFilled && forAgents.wasCleared()
            ? CLEARED
            : whyNotAgents(agentsId, editing, isFilled);
        const why = whyNotSaved(given) ?? agentProblem;
        const part = forAgents.fieldRef.current?.closest("details");
        if (agentProblem !== undefined && part !== null && part !== undefined) {
          part.open = true;
        }
        setWrongSite(whySite);
        setProblem(why);
        if (whySite !== undefined || why !== undefined) {
          return;
        }
        const secret = take();
        if (secret === "" && wasCleared()) {
          setProblem(CLEARED);
          return;
        }
        const app: Mutable<AppGiven> = { ...given, secret };
        // Taken out of its field either way: one typed for a client that goes is kept nowhere.
        const agentsSecret = forAgents.take();
        if (removes) {
          app.agents = "remove";
        } else if (agentsId !== undefined) {
          app.agents = { clientId: agentsId, secret: agentsSecret };
        }
        if (appSite !== undefined) {
          app.site = site.trim();
        }
        onSave(app);
      }}
    >
      <FieldGroup>
        <Making editing={editing} service={service} />
        {appSite !== undefined && (
          <>
            <SiteField
              asked={appSite}
              onChange={setSite}
              problem={wrongSite}
              value={site}
            />
            <GetIt from={appSite.from} words="Where to find it" />
          </>
        )}
        {editing !== undefined && (
          <SavedField
            hides={editing.saved !== undefined}
            label="Name"
            name="app-name"
            own={editing.saved ?? editing.name}
          />
        )}
        <SavedField
          disabled={editing?.inUse === true}
          hides={editing?.hidesClientId === true}
          label="Client ID"
          name="client-id"
          own={editing?.clientId}
          required
          spellCheck={false}
        >
          {editing?.inUse === true && (
            <p className="text-muted-foreground text-pretty">
              It stays while accounts use this app.
            </p>
          )}
        </SavedField>
        {asksForSecret(service, editing) && (
          <SecretInput
            fieldRef={fieldRef}
            label="Client Secret"
            placeholder={editing && secretHint(editing, service)}
          />
        )}
        {editing?.agents !== undefined && (
          <ForAgents
            agents={editing.agents}
            at={service.name}
            fieldRef={forAgents.fieldRef}
          />
        )}
        {editing !== undefined && <Default app={editing} others={others} />}
        <Said said={problem} />
      </FieldGroup>
    </form>
  );
};
