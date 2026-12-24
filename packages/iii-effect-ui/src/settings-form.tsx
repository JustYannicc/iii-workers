import {
  Button,
  Input,
  ModelPicker,
  Select,
  SettingsField,
  SettingsList,
  SettingsRow,
  SettingsSection,
  StatusPanel,
  Switch,
} from "@iii-dev/console-ui";
import type {
  ConfigFormProps,
  Host,
  JsonValue,
  ModelOption,
  SettingsFieldControlProps,
} from "@iii-dev/console-ui";
import { constVoid } from "effect/Function";
import { isNumber, isObject, isString } from "effect/Predicate";
import {
  createContext,
  useContext,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import type { ReactNode } from "react";
import type { Logo } from "service-logos";
import { Mark } from "service-logos/mark";
import { PLUG } from "service-logos/plug";

import {
  choices,
  openConnections,
  defaultValue,
  displayName,
  initial,
  isReference,
  itemTitle,
  limits,
  missingLabels,
  modelOptions,
  needsSetup,
  node,
  objectValue,
  pointer,
  readOnlyValue,
  referenceState,
  requiresReference,
  sectionNeedsAttention,
  sectionsOf,
  without,
  words,
} from "./settings-fields.ts";
import type { Document } from "./settings-fields.ts";
import { useSettingsFocus } from "./settings-focus.ts";

type Models = ModelOption[] | null | undefined;

interface Field {
  readonly readOnly: boolean;
  readonly models: Models;
  readonly worker: string;
  readonly schema: Document;
  readonly path: readonly string[];
  readonly value: JsonValue | undefined;
  readonly change: (value: JsonValue) => void;
  readonly errors: ConfigFormProps["errors"];
  readonly label: string;
  readonly overrides: Snapshot["overrides"] | undefined;
}

const scalar = (field: Field, props: SettingsFieldControlProps) => {
  const { schema, value, change } = field;
  const empty = words(schema["x-chat-model-empty"]);
  if (empty) {
    const stored = words(value);
    return (
      <fieldset {...props} tabIndex={-1} aria-label={field.label}>
        <ModelPicker
          value={stored || null}
          options={modelOptions(field.models, stored)}
          onChange={change}
          automatic={{
            label: empty,
            onSelect: () => {
              change("");
            },
          }}
          loading={field.models === undefined}
          showRefresh={false}
          showProviderConfiguration={false}
          showReasoningEffort={false}
          thinkingLevel="off"
          onThinkingLevelChange={constVoid}
        />
      </fieldset>
    );
  }
  if (schema.type === "boolean") {
    return (
      <Switch
        {...props}
        checked={value === true}
        onChange={(event) => {
          change(event.target.checked);
        }}
      />
    );
  }
  const options = choices(schema.enum);
  if (options.length > 0) {
    return (
      <Select
        {...props}
        value={words(value)}
        options={options.map((option) => ({ value: option, label: option }))}
        onChange={change}
      />
    );
  }
  if (schema.type === "integer" || schema.type === "number") {
    return (
      <Input
        {...props}
        type="number"
        step={schema.type === "integer" ? 1 : "any"}
        value={isNumber(value) ? String(value) : ""}
        onChange={(next) => {
          change(next === "" ? "" : Number(next));
        }}
      />
    );
  }
  return <Input {...props} value={words(value)} onChange={change} />;
};

const Remove = ({ remove }: { readonly remove: () => void }) => (
  <Button type="button" size="sm" onClick={remove}>
    Remove
  </Button>
);

/** What ADE hands a form since 1.18.1; the published types do not have it yet. */
interface FormProps extends ConfigFormProps {
  /** Closes Settings, asking about unsaved changes first as its Close button does. */
  readonly requestCloseSettings?: () => void;
}

const Panels = createContext<Host["panels"]>(undefined);
const CloseSettings =
  createContext<FormProps["requestCloseSettings"]>(undefined);
const ConnectionsButton = ({ worker }: { readonly worker: string }) => {
  const panels = useContext(Panels);
  const closeSettings = useContext(CloseSettings);
  const [opened, setOpened] = useState(false);
  if (!panels) {
    return <span>Open Connections in the workspace.</span>;
  }
  return (
    <div className="flex min-w-0 flex-col items-start gap-1">
      <Button
        type="button"
        size="sm"
        onClick={() => {
          openConnections(panels, worker);
          // Seen where Settings stays: an older ADE, or a person who keeps their unsaved changes.
          setOpened(true);
          closeSettings?.();
        }}
      >
        Open Connections
      </Button>
      {opened && (
        <output>
          Connections is open in your workspace. Close Settings to see it.
        </output>
      )}
    </div>
  );
};

const HostSetup = ({ worker }: { readonly worker: string }) => (
  <SettingsRow
    label="This needs a key"
    description="Add this entry and its key name to the server definition, then check it in Connections."
    control={<ConnectionsButton worker={worker} />}
  />
);

const list = (field: Field) => {
  const { schema, value, path, change, errors } = field;
  const items = Array.isArray(value) ? value : [];
  const item = node(schema.items);
  return (
    <>
      {items.map((entry, index) => {
        const child = [...path, String(index)];
        return (
          <SettingsSection
            key={pointer(child)}
            action={
              !field.readOnly &&
              !isReference(item) && (
                <Remove
                  remove={() => {
                    change(items.filter((_, i) => i !== index));
                  }}
                />
              )
            }
          >
            {editor({
              worker: field.worker,
              models: field.models,
              overrides: field.overrides,
              label: itemTitle(schema, entry) || `Item ${index + 1}`,
              path: child,
              value: entry,
              schema: item,
              readOnly: field.readOnly || item.readOnly === true,
              errors,
              change: (next) => {
                change(items.with(index, next));
              },
            })}
          </SettingsSection>
        );
      })}
      {field.readOnly && items.length === 0 && requiresReference(item) && (
        <ConnectionsButton worker={field.worker} />
      )}
      {!field.readOnly &&
        (requiresReference(item) ? (
          <HostSetup worker={field.worker} />
        ) : (
          <Button
            type="button"
            size="sm"
            onClick={() => {
              change([...items, initial(item)]);
            }}
          >
            Add item
          </Button>
        ))}
    </>
  );
};

const NewKey = ({ field }: { readonly field: Field }) => {
  const [key, setKey] = useState("");
  const value = objectValue(field.value);
  const add = () => {
    field.change({
      ...value,
      [key.trim()]: initial(node(field.schema.additionalProperties)),
    });
    setKey("");
  };
  return (
    <SettingsField
      label="New name"
      renderControl={(props) => (
        <Input {...props} value={key} onChange={setKey} />
      )}
      action={
        <Button
          type="button"
          size="sm"
          disabled={!key.trim() || Object.hasOwn(value, key.trim())}
          onClick={add}
        >
          Add
        </Button>
      }
    />
  );
};

const group = (field: Field, keys?: readonly string[]) => {
  const { schema, value, path, change, errors } = field;
  const stored = objectValue(value);
  const map =
    schema.properties === undefined && isObject(schema.additionalProperties);
  const fields = map
    ? Object.keys(stored).map(
        (key) => [key, schema.additionalProperties] as const
      )
    : (keys ?? Object.keys(node(schema.properties))).map(
        (key) => [key, node(schema.properties)[key]] as const
      );
  return (
    <SettingsList>
      {fields.map(([key, definition]) => {
        const child = node(definition);
        const label = words(child.title) || (map ? key : displayName(key));
        const present = Object.hasOwn(stored, key);
        const readOnly = field.readOnly || child.readOnly === true;
        const optional =
          !map &&
          !choices(schema.required).includes(key) &&
          !Object.hasOwn(child, "default");
        const set = (next: JsonValue) => {
          change({ ...stored, [key]: next });
        };
        if (optional && !present && readOnly) {
          return null;
        }
        if (optional && !present) {
          if (requiresReference(child)) {
            return (
              <SettingsSection
                key={key}
                title={label}
                description={words(child.description)}
              >
                <HostSetup worker={field.worker} />
              </SettingsSection>
            );
          }
          return (
            <SettingsRow
              key={key}
              data-setting-path={pointer([...path, key])}
              label={label}
              description={words(child.description)}
              control={
                <Button
                  type="button"
                  size="sm"
                  onClick={() => {
                    set(initial(child));
                  }}
                >
                  Set
                </Button>
              }
            />
          );
        }
        const current: JsonValue | undefined = present
          ? stored[key]
          : defaultValue(child);
        const content = editor({
          worker: field.worker,
          models: field.models,
          overrides: field.overrides,
          label,
          path: [...path, key],
          schema: child,
          readOnly,
          value: current,
          change: set,
          errors,
        });
        if (!readOnly && (map || optional) && !isReference(child)) {
          return (
            <SettingsSection
              key={key}
              action={
                <Remove
                  remove={() => {
                    change(without(stored, key));
                  }}
                />
              }
            >
              {content}
            </SettingsSection>
          );
        }
        return <div key={key}>{content}</div>;
      })}
      {map &&
        !field.readOnly &&
        (requiresReference(node(schema.additionalProperties)) ? (
          <HostSetup worker={field.worker} />
        ) : (
          <NewKey field={field} />
        ))}
    </SettingsList>
  );
};

const sourceNote = (field: Field) => {
  const supplied = field.overrides?.some(
    (path) => pointer(path) === pointer(field.path)
  );
  if (supplied !== true) {
    return null;
  }
  if (field.readOnly) {
    return "Set by the server definition at startup.";
  }
  const dictionary =
    field.schema.properties === undefined &&
    isObject(field.schema.additionalProperties);
  return dictionary
    ? "The server definition restores some entries at restart."
    : "Set by the server definition at startup. Your edits last until the next restart.";
};

const setupError = (field: Field) =>
  needsSetup(field.schema, field.value) ? "Required before use" : undefined;

const collection = (
  field: Field,
  description: ReactNode,
  error: string | undefined,
  source: string | null
) => {
  const { schema, label, value } = field;
  const isList = schema.type === "array";
  const count = Array.isArray(value)
    ? value.length
    : Object.keys(objectValue(value)).length;
  if (field.readOnly) {
    return (
      <SettingsSection
        title={isList ? `${label} (${count})` : label}
        description={description}
      >
        {error !== undefined && <StatusPanel variant="warn" headline={error} />}
        {isList ? list(field) : group(field)}
      </SettingsSection>
    );
  }
  return (
    <details>
      <summary data-setting-path={pointer(field.path)}>
        {label} ({count}) {source !== null && <strong>{source}</strong>}
      </summary>
      <SettingsSection description={words(schema.description)}>
        {error !== undefined && (
          <StatusPanel variant="alert" headline={error} />
        )}
        {isList ? list(field) : group(field)}
      </SettingsSection>
    </details>
  );
};

const fieldHint = ({ schema, models, value }: Field) => {
  if (!words(schema["x-chat-model-empty"])) {
    return limits(schema);
  }
  if (models === null) {
    return "Model list unavailable. Use Refresh to try again.";
  }
  if (models && words(value) && !models.some((option) => option.id === value)) {
    return "The router no longer lists this model. You can keep it or choose another.";
  }
  return models?.length === 0 ? "The router lists no chat models." : "";
};

const editor = (field: Field): ReactNode => {
  const { schema, path, errors, label, value } = field;
  const source = sourceNote(field);
  const warning = words(schema["x-empty-warning"]);
  const description = (
    <>
      {words(schema.description)}
      {warning && (
        <>
          <br />
          <strong>{warning}</strong>
        </>
      )}
      {source && (
        <>
          <br />
          <strong>{source}</strong>
        </>
      )}
    </>
  );
  if (isReference(schema)) {
    return (
      <SettingsRow
        data-setting-path={pointer(path)}
        label={label}
        description={
          <>
            {words(schema.description)}
            <br />
            <strong>{referenceState(value)}</strong>
          </>
        }
        meta={source}
        control={<ConnectionsButton worker={field.worker} />}
      />
    );
  }
  if (isString(value) && value.includes("${")) {
    return (
      <SettingsRow
        label={label}
        description={description}
        control="From the environment"
      />
    );
  }
  if (Array.isArray(schema.anyOf)) {
    const alternatives = schema.anyOf.map(node);
    const selected = alternatives.find((option) =>
      choices(node(node(option.properties).kind).enum).includes(
        words(objectValue(value).kind)
      )
    );
    return selected ? (
      editor({ ...field, schema: selected })
    ) : (
      <SettingsRow
        label={label}
        description={description}
        control="Custom value"
      />
    );
  }
  const error = errors?.get(pointer(path)) ?? setupError(field);
  if (schema.type === "object" || schema.type === "array") {
    return collection(field, description, error, source);
  }
  if (field.readOnly) {
    return (
      <SettingsRow
        label={label}
        description={description}
        control={readOnlyValue(value)}
      />
    );
  }
  return (
    <SettingsField
      field={path.join(".")}
      data-setting-path={pointer(path)}
      label={label}
      description={description}
      meta={fieldHint(field)}
      error={
        value === "" && (schema.type === "number" || schema.type === "integer")
          ? "Enter a number."
          : error
      }
      renderControl={(props) => scalar(field, props)}
    />
  );
};

interface Snapshot {
  readonly overrides: readonly (readonly string[])[] | null;
  readonly entry: string;
  readonly operator: readonly {
    title: string;
    description: string;
    set: boolean;
  }[];
  readonly problem: "unavailable" | "rejected" | null;
  readonly readAt: number | null;
  readonly lastCall: { at: number; id: string; succeeded: boolean } | null;
}

const summary = (state: Snapshot) => {
  if (state.problem) {
    const reason =
      state.problem === "rejected"
        ? "Settings rejected"
        : "Settings unavailable";
    return `${reason}. Using ${state.readAt === null ? "defaults" : "the last accepted settings"}.`;
  }
  return state.readAt === null
    ? "Waiting for settings. Using defaults."
    : `Running · Settings read ${new Date(state.readAt).toLocaleString()}`;
};

const useStatus = (
  host: Host,
  worker: string,
  id: string,
  wantsModels: boolean
) => {
  const [models, setModels] = useState<Models>();
  const latest = useRef(0);
  const [state, setState] = useState<Snapshot | null>();
  const [needsConnection, setNeedsConnection] = useState(false);
  const refresh = useCallback(async () => {
    latest.current += 1;
    const request = latest.current;
    const catalog = wantsModels
      ? host.iii
          .call<{ options: ModelOption[] | null }>(
            `${worker}::settings-models`,
            {},
            { timeoutMs: 5000 }
          )
          .then((result) => result.options)
          .catch(() => null)
      : undefined;
    const needs = host.iii
      .call<{ needs: readonly unknown[] }>(
        `${worker}::connections`,
        {},
        { timeoutMs: 5000 }
      )
      .then((declaration) => declaration.needs.length > 0)
      .catch(() => false);
    const result = await host.iii
      .call<Snapshot>(`${worker}::settings-status`, {}, { timeoutMs: 5000 })
      .catch(() => null);
    if (request === latest.current) {
      setState(result?.entry === id ? result : null);
    }
    const declared = await needs;
    if (request === latest.current) {
      setNeedsConnection(declared);
    }
    const options = await catalog;
    if (request === latest.current) {
      setModels(options);
    }
  }, [host, worker, id, wantsModels]);
  useEffect(() => {
    void refresh();
    return () => {
      latest.current += 1;
    };
  }, [refresh]);
  return {
    models,
    needsConnection,
    state: state && state.entry !== id ? undefined : state,
    refresh: () => {
      setModels(undefined);
      void refresh();
    },
  };
};

const Status = ({
  state,
  refresh,
  worker,
  logo,
  missingFields,
  needsConnection,
}: ReturnType<typeof useStatus> & {
  readonly worker: string;
  readonly logo: Logo | undefined;
  readonly missingFields: readonly string[];
}) => {
  const last = state?.lastCall;
  const detail = last
    ? `Last public call · ${last.id} ${last.succeeded ? "succeeded" : "failed"} at ${new Date(last.at).toLocaleString()}`
    : "No public calls recorded since startup.";
  const incomplete = missingFields.length > 0;
  const missing =
    state === null ? "Worker status unavailable" : "Checking worker…";
  const headline = state ? summary(state) : missing;
  const activity = state ? detail : undefined;
  return (
    <>
      <StatusPanel
        icon={
          <Mark
            decorative
            logo={logo?.kind === "icon" ? logo : PLUG}
            size={24}
          />
        }
        variant={incomplete || state?.problem ? "warn" : "info"}
        headline={
          incomplete
            ? `Finish setup · ${missingFields.join(", ")} required`
            : headline
        }
        detail={incomplete ? headline : activity}
        action={
          <Button type="button" size="sm" onClick={refresh}>
            Refresh
          </Button>
        }
      />
      {needsConnection && (
        <SettingsRow
          label="Connection"
          description="Check sign-in and credential status in Connections."
          control={<ConnectionsButton worker={worker} />}
        />
      )}
      {state?.overrides === null && (
        <StatusPanel
          variant="warn"
          headline="Could not check which settings the server controls."
        />
      )}
      {state && state.operator.length > 0 && (
        <details>
          <summary>Server settings ({state.operator.length})</summary>
          <SettingsSection description="A restart picks up changes to these environment variables. Values stay on the host.">
            <SettingsList>
              {state.operator.map((item) => (
                <SettingsRow
                  key={item.title}
                  label={item.title}
                  description={item.description}
                  control={item.set ? "Set" : "Unset"}
                />
              ))}
            </SettingsList>
          </SettingsSection>
        </details>
      )}
    </>
  );
};

// An error can open a section, but fixing it must not collapse the input under the cursor.
const FormSection = ({
  field,
  keys,
  title,
  first,
}: {
  readonly field: Field;
  readonly keys: readonly string[];
  readonly title: string;
  readonly first: boolean;
}) => {
  const panel = useRef<HTMLDetailsElement>(null);
  const needsAttention = sectionNeedsAttention(
    field.schema,
    keys,
    field.value,
    field.errors
  );
  useEffect(() => {
    if (needsAttention && panel.current) {
      panel.current.open = true;
    }
  }, [needsAttention]);
  return (
    <details ref={panel} open={first}>
      <summary>
        <strong>{title}</strong>
      </summary>
      {group(field, keys)}
    </details>
  );
};

const formFields = (field: Field) => {
  const sections = sectionsOf(field.schema);
  return sections.length === 0
    ? group(field)
    : sections.map(({ title, keys }, index) => (
        <FormSection
          key={pointer(keys)}
          title={title}
          keys={keys}
          first={index === 0}
          field={field}
        />
      ));
};

/**
 * Register the form of `worker`. `logo` is the worker's own mark, which it looks up where it runs
 * (`logoOf`), so no copy of the form carries the others; without one the form shows the plug.
 */
export const registerSettings = (
  host: Host,
  worker: string,
  {
    logo,
    children,
  }: { readonly logo?: Logo; readonly children?: ReactNode } = {}
) => {
  const Form = (props: FormProps) => {
    const { errors, id, schema, value } = props;
    const wantsModels = Object.values(node(schema?.properties)).some((field) =>
      words(node(field)["x-chat-model-empty"])
    );
    const status = useStatus(host, worker, id, wantsModels);
    const editable = schema !== null && (value === null || isObject(value));
    const root = useSettingsFocus(
      id,
      editable ? props.focusField : undefined,
      status.models !== undefined
    );
    return (
      <CloseSettings value={props.requestCloseSettings}>
        <Panels value={host.panels}>
          <SettingsSection
            ref={root}
            title="Worker status"
            description="Saved changes apply without a restart."
          >
            <Status
              {...status}
              logo={logo}
              worker={worker}
              missingFields={missingLabels(schema, value)}
            />
            {editable ? (
              formFields({
                schema,
                path: [],
                readOnly: false,
                label: worker,
                models: status.models,
                worker,
                overrides: status.state?.overrides,
                change: (next) => {
                  props.onChange(next);
                },
                value,
                errors,
              })
            ) : (
              <StatusPanel
                variant="warn"
                headline="This value needs to be edited at its source."
              />
            )}
          </SettingsSection>
          {children}
        </Panels>
      </CloseSettings>
    );
  };
  host.configForms.register(worker, Form);
};
