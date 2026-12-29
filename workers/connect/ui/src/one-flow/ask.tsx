// What the dialog asks before a sign-in starts: the OAuth app, the key, an address, what the account
// may do. Each part shows only where the service's data has it.
import { ChoiceInput } from "console-blocks/choice-input";
import { ChoiceSelect } from "console-blocks/choice-select";
import { Button } from "console-blocks/ui/button";
import { Field, FieldGroup, FieldLabel } from "console-blocks/ui/field";
import { Input } from "console-blocks/ui/input";
import { useId, useState } from "react";
import type { ReactNode } from "react";

import {
  saysAppLacksRights,
  saysNotCompleted,
  saysRanOut,
} from "../failure-words.ts";
import { keyPageAt, whyNotBesideKey } from "../site.ts";
import { TYPE_AGAIN, useTyped } from "../streams.ts";
import type { Mutable } from "../suites.ts";
import { CheckTheApp, GetIt, Said, WhereTheApp } from "./app-form.tsx";
import { usedBy } from "./apps-list.tsx";
import { appNow, appsAt, isOwnApp, MENU_WORDS, nothingLeft } from "./flow.ts";
import type { Flow, Happened } from "./flow.ts";
import { CLEARED, SecretInput, useSecret } from "./secret-input.tsx";
import { AUTOMATIC, ITS_OWN, signsInWithApp } from "./service.ts";
import type { App, Asked, Given, Service, Use } from "./service.ts";
import { SiteField, whyNotSiteOf } from "./site-field.tsx";
import { typed } from "./typed.ts";
import { UsesList } from "./uses-list.tsx";
import { isTicked } from "./uses.ts";
import { Rights } from "./waiting-step.tsx";

/**
 * A choice among known values goes by each one's place in the list: a value can be a name made from
 * an email, and whatever a field or its list holds is written into the page.
 */
const placesOf = ({ options = [] }: Asked) =>
  options.map(({ label }, index) => ({ label, value: String(index) }));

const placeOf = ({ options = [] }: Asked, value: string): string => {
  const index = options.findIndex((option) => option.value === value);
  return index === -1 ? "" : String(index);
};

/** Empty for one that left the list since. */
const valueAt = ({ options = [] }: Asked, place: string): string =>
  place === "" ? "" : (options[Number(place)]?.value ?? "");

/** What the form holds for it, as connect takes it. */
const givenFor = (form: FormData, asked: Asked): string => {
  const text = typed(form, asked.name);
  return asked.options !== undefined && asked.only === true
    ? valueAt(asked, text)
    : text;
};

/** A free text beside the key: whatever it is but the address, an email or a login can be typed in it. */
const AskedText = ({
  asked,
  before,
  id,
  onChange,
}: {
  readonly asked: Asked;
  readonly before: string | undefined;
  readonly id: string;
  readonly onChange?: ((value: string) => void) | undefined;
}) => {
  const { isGone, onText, text } = useTyped({
    before,
    own: asked.default,
    stays: asked.name === "site",
  });
  return (
    <Input
      id={id}
      name={asked.name}
      onChange={({ currentTarget: { value } }) => {
        onText(value);
        onChange?.(value);
      }}
      placeholder={isGone ? TYPE_AGAIN : asked.example}
      // Left empty, one that can be would go out as if nothing had been given.
      required={isGone || asked.optional !== true}
      spellCheck={false}
      value={text}
    />
  );
};

const AskedField = ({
  asked,
  before,
  onChange,
}: {
  readonly asked: Asked;
  /** For what the rest of the form follows. */
  readonly onChange?: ((value: string) => void) | undefined;
  /** What the person gave before a sign-in that was refused. */
  readonly before: string | undefined;
}) => {
  const id = useId();
  const [value, setValue] = useState(before ?? asked.default ?? "");
  const required = asked.optional !== true;
  const places = placesOf(asked);
  const place = placeOf(asked, value);
  return (
    <Field>
      <FieldLabel htmlFor={id}>{asked.label}</FieldLabel>
      {asked.options === undefined && (
        <AskedText asked={asked} before={before} id={id} onChange={onChange} />
      )}
      {asked.options !== undefined && asked.only === true && (
        <>
          <ChoiceSelect
            id={id}
            label={asked.label}
            onChange={(next) => {
              setValue(valueAt(asked, next));
            }}
            options={places}
            value={place}
          />
          <input name={asked.name} type="hidden" value={place} />
        </>
      )}
      {asked.options !== undefined && asked.only !== true && (
        <>
          <ChoiceInput
            id={id}
            onChange={setValue}
            options={asked.options}
            placeholder={asked.example}
            required={required}
            value={value}
          />
          <input name={asked.name} type="hidden" value={value} />
        </>
      )}
      <GetIt from={asked.from} words="Where to find it" />
    </Field>
  );
};

const AppChoice = ({
  apps,
  flow,
  onHappen,
  service,
}: {
  readonly apps: readonly App[];
  readonly flow: Flow;
  readonly onHappen: (happened: Happened) => void;
  readonly service: Service;
}) => {
  const id = useId();
  const picked = appNow(service, apps, flow);
  const own = apps.find((app) => app.ref === picked);
  return (
    <Field>
      <div className="flex items-center justify-between gap-2">
        <FieldLabel htmlFor={id}>OAuth app</FieldLabel>
        {own !== undefined && (
          <Button
            onClick={() => {
              onHappen({ app: own.ref, type: "edit-app" });
            }}
            size="xs"
            variant="ghost"
          >
            Edit
          </Button>
        )}
      </div>
      <ChoiceSelect
        {...(service.noNewApp === true ? {} : { add: "Add OAuth app" })}
        id={id}
        label="OAuth app"
        onAdd={() => {
          onHappen({ type: "add-app" });
        }}
        onChange={(app) => {
          onHappen({ app, type: "pick-app" });
        }}
        options={[
          ...(service.keepsApp === true
            ? [{ label: "The app it has now", value: ITS_OWN }]
            : []),
          ...(service.automatic === true
            ? [
                {
                  about: `${service.name} makes one by itself`,
                  label: "Automatic",
                  value: AUTOMATIC,
                },
              ]
            : []),
          ...appsAt(service, apps, flow.site).map((app) => ({
            about: usedBy(app),
            label: app.name,
            value: app.ref,
          })),
        ]}
        value={picked}
      />
    </Field>
  );
};

/** What to say when nothing is left to ask for. */
const whyNothing = (uses: readonly Use[] = []): string => {
  if (!uses.some(({ on }) => on === true)) {
    return "Tick at least one thing it may do.";
  }
  return uses.some(({ fixed }) => fixed === undefined)
    ? "Tick at least one thing to add."
    : "Everything you can add is on already.";
};

const Uses = ({
  flow,
  onHappen,
  service,
}: {
  readonly flow: Flow;
  readonly onHappen: (happened: Happened) => void;
  readonly service: Service;
}) => {
  const uses = service.uses ?? [];
  if (uses.length < 2) {
    return null;
  }
  const on = uses.filter((use) => isTicked(use, flow.leftOut)).length;
  return (
    <details className="group rounded-lg border">
      <summary className="flex cursor-pointer items-center justify-between gap-2 px-3 py-2 font-medium">
        What it may do
        <span className="text-muted-foreground font-normal">
          {on === uses.length ? "Everything" : `${on} of ${uses.length}`}
        </span>
      </summary>
      <div className="max-h-56 overflow-y-auto border-t p-1">
        {service.offInMenu === true && (
          <p className="text-muted-foreground px-2 py-1.5 text-xs text-pretty">
            {`What is already on stays on. To turn it off, choose “${MENU_WORDS.uses}” in the account's menu.`}
          </p>
        )}
        <UsesList
          leftOut={flow.leftOut}
          onChange={(ids) => {
            onHappen({ ids, type: "left-out" });
          }}
          uses={uses}
        />
      </div>
    </details>
  );
};

/** What to look at in the person's own app, for a sign-in through it that ended so. */
const AtTheApp = ({
  addressAbove,
  ownApp,
  said,
  service,
}: {
  /** Whether the address the app has to allow stands above this. */
  readonly addressAbove: boolean;
  /** Whether it surely went through one. */
  readonly ownApp: boolean;
  readonly said: string | undefined;
  readonly service: Service;
}) => {
  if (said === undefined) {
    return null;
  }
  if (saysAppLacksRights(said, service.name)) {
    // Said only of an app somebody registered, and it says already what to do there.
    return <WhereTheApp service={service} />;
  }
  if (
    ownApp &&
    service.appFrom?.noSecret === true &&
    saysNotCompleted(said, service.name)
  ) {
    return (
      <>
        <p className="text-pretty">
          {`An app added here without a secret has to be a public one at ${service.name}.`}
        </p>
        <WhereTheApp service={service} />
      </>
    );
  }
  return ownApp && saysRanOut(said, service.name) ? (
    <CheckTheApp addressAbove={addressAbove} service={service} />
  ) : null;
};

/** Whether its field has to be filled in now, which one that can be left empty has to once it was emptied. */
const isRequired = (form: HTMLFormElement, name: string): boolean => {
  const field = form.elements.namedItem(name);
  return field instanceof HTMLInputElement && field.required;
};

/** What of what stands beside a key cannot be right: left blank, or no address. */
const whyNotBeside = (
  asks: readonly Asked[],
  given: Given["asked"],
  form: HTMLFormElement
): string | undefined => {
  const blank = asks.find(
    ({ name, optional }) =>
      given[name] === "" && (optional !== true || isRequired(form, name))
  );
  if (blank !== undefined) {
    return `Fill in ${blank.label}.`;
  }
  const site = asks.find(({ name }) => name === "site");
  return site && whyNotBesideKey(site, given.site ?? "");
};

const nothing = () => {
  // No sign-in can start, so no app is chosen, added or edited for one.
};

export const Ask = ({
  about,
  addressAbove = false,
  apps,
  before,
  blocked,
  flow,
  formId,
  isMeant,
  onConnect,
  onHappen,
  service,
}: {
  /** Where the sign-in goes, and what to do about one that was refused. */
  readonly about?: ReactNode;
  /** Whether that says the address the app has to allow. */
  readonly addressAbove?: boolean | undefined;
  readonly apps: readonly App[];
  /** What was asked and given before, to try again with. */
  readonly before?: Given["asked"] | undefined;
  /** No sign-in can start now: the form keeps what was typed, and Enter does nothing. */
  readonly blocked: boolean;
  readonly flow: Flow;
  readonly formId: string;
  /** Whether the press that sends the form was meant for what stands beside it now. */
  readonly isMeant?: (() => boolean) | undefined;
  readonly onConnect: (given: Given) => void;
  readonly onHappen: (happened: Happened) => void;
  readonly service: Service;
}) => {
  const { fieldRef, take, wasCleared } = useSecret();
  const [problem, setProblem] = useState<string>();
  const [wrongSite, setWrongSite] = useState<string>();
  const keyName = service.keyName ?? "Key";
  const asks = service.asks ?? [];
  // The site comes first and alone: which apps there are follows from it.
  const site = asks.find(({ name }) => name === service.appSite?.name);
  // The page a key is made on can be at the address given with it.
  const keyAt = asks.find(({ name }) => name === "site");
  const [address, setAddress] = useState(before?.site ?? keyAt?.default ?? "");
  const said = problem ?? (flow.step.at === "ask" ? flow.step.said : undefined);
  const picked = appNow(service, apps, flow);
  return (
    <form
      id={formId}
      onSubmit={(event) => {
        event.preventDefault();
        if (blocked || isMeant?.() === false) {
          return;
        }
        const element = event.currentTarget;
        const form = new FormData(element);
        const why = site && whyNotSiteOf(site, flow.site ?? "");
        setWrongSite(why);
        if (why !== undefined) {
          return;
        }
        if (nothingLeft(service, flow)) {
          setProblem(whyNothing(service.uses));
          return;
        }
        const unpicked = asks.find(
          (each) => each.only === true && givenFor(form, each) === ""
        );
        if (unpicked !== undefined) {
          // Picked, and gone from the list since: connect would take another in its place.
          setProblem(`Pick one under ${unpicked.label}.`);
          return;
        }
        const given: Mutable<Given> = {
          asked: Object.fromEntries(
            asks.map((each) => [
              each.name,
              each === site ? (flow.site ?? "").trim() : givenFor(form, each),
            ])
          ),
          leftOut: flow.leftOut,
        };
        if (picked !== undefined) {
          given.app = picked;
        } else if (signsInWithApp(service)) {
          // No app at that site yet: its form is next.
          onHappen({ type: "add-app" });
          return;
        }
        if (service.kind === "key") {
          // Before the key leaves its field, which it does once: a slip beside it costs no new paste.
          const wrong = whyNotBeside(asks, given.asked, element);
          if (wrong !== undefined) {
            setProblem(wrong);
            return;
          }
          const key = take();
          if (key === "" && (wasCleared() || service.keySaved !== true)) {
            setProblem(wasCleared() ? CLEARED : `Paste the ${keyName}.`);
            return;
          }
          if (key !== "") {
            given.key = key;
          }
        }
        setProblem(undefined);
        onConnect(given);
      }}
    >
      <FieldGroup>
        <Rights service={service} />
        {site !== undefined && (
          <>
            <SiteField
              asked={site}
              onChange={(next) => {
                onHappen({ site: next, type: "gave-site" });
              }}
              problem={wrongSite}
              value={flow.site ?? ""}
            />
            <GetIt from={site.from} words="Where to find it" />
          </>
        )}
        {signsInWithApp(service) && (
          <fieldset className="contents" disabled={blocked}>
            <AppChoice
              apps={apps}
              flow={flow}
              // Its list opens outside this form, where the fieldset turns nothing off.
              onHappen={blocked ? nothing : onHappen}
              service={service}
            />
          </fieldset>
        )}
        {asks.map((asked) =>
          asked === site ? null : (
            <AskedField
              asked={asked}
              before={before?.[asked.name]}
              key={asked.name}
              onChange={asked === keyAt ? setAddress : undefined}
            />
          )
        )}
        {service.kind === "website" && (
          <p className="text-pretty">
            The sign-in page of {service.name} opens beside this one.
          </p>
        )}
        {service.kind === "key" && (
          <>
            <GetIt
              from={keyPageAt(service.keyFrom, address)}
              words={`Get it at ${service.name}`}
            />
            <SecretInput
              fieldRef={fieldRef}
              label={keyName}
              placeholder={
                service.keySaved === true
                  ? "Leave empty to use the one saved here"
                  : undefined
              }
            />
          </>
        )}
        <Uses flow={flow} onHappen={onHappen} service={service} />
        {service.checkCosts !== undefined && (
          <p className="text-muted-foreground text-pretty">
            {`iii checks it with one request, which costs ${service.checkCosts}.`}
          </p>
        )}
        {about}
        <Said said={said} />
        <AtTheApp
          addressAbove={addressAbove}
          ownApp={isOwnApp(service, picked)}
          said={said}
          service={service}
        />
      </FieldGroup>
    </form>
  );
};
