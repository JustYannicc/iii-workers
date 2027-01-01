// The question a service asks before it runs a tool, read out of its answer, and the answer to it as
// the service takes it: one form with one choice, and a state only the service can read, which goes
// back unchanged. Anything else a service could ask for has no answer here, and the call is refused.
// Make hidden characters visible before the person chooses.
// https://modelcontextprotocol.io/specification/2026-07-28/client/elicitation
import { createHash } from "node:crypto";

import { canonicalJson } from "approval-receipt/canonical";
import { unseenInJson, unseenInText } from "approval-receipt/visible";

import { at, isList, isObject, isText } from "./json-pointer.ts";
import type { Json } from "./json-pointer.ts";
import type { ServiceTools } from "./service-tools.ts";

type Policy = NonNullable<ServiceTools["questions"]>;
type Fields = Readonly<Record<string, Json>>;

export interface Choice {
  /** Whether this choice lets this call go on once. */
  readonly allows: boolean;
  readonly label: string;
  readonly value: string;
}

export interface ToolForm {
  readonly choices: readonly Choice[];
  /** The one field of the form, and the name the service asked it under. */
  readonly field: string;
  readonly key: string;
  /** What would be done, as the service previews it. */
  readonly preview: string;
  /** The service's own state, sent back as it came. */
  readonly state: string;
  readonly title: string;
}

/** The answer to a form, beside the unchanged call: `params` of the second tools/call. */
export interface ToolAnswered {
  readonly inputResponses: Fields;
  readonly requestState: string;
}

const MOST_TITLE = 500;
const MOST_LABEL = 100;
const MOST_NAME = 100;
const MOST_CHOICES = 8;
const VALUE = /^[\w.:-]{1,100}$/u;
/** The most a preview, or a request, may be: the gate takes no more. */
const MOST_TEXT = 256 * 1024;
const MOST_STATE = 64 * 1024;

/** The no that connect adds where a service gives none: it is never sent anywhere. */
const NO: Choice = { allows: false, label: "Don't allow", value: "connect:no" };

const bytesOf = (text: string) => Buffer.byteLength(text, "utf-8");

/** The form's values with their labels, in the service's order: parallel lists, or one of each. */
const optionsOf = (field: Fields): readonly (readonly [Json, Json])[] => {
  const { enum: values, enumNames: names, oneOf } = field;
  // Two lists of choices could differ: neither is shown as the whole.
  if (oneOf !== undefined && values !== undefined) {
    return [];
  }
  if (isList(oneOf)) {
    return oneOf.map((each) =>
      isObject(each) ? [each.const ?? null, each.title ?? null] : [null, null]
    );
  }
  if (!isList(values)) {
    return [];
  }
  if (names === undefined) {
    return values.map((value) => [value, value]);
  }
  return isList(names) && names.length === values.length
    ? values.map((value, index) => [value, names[index] ?? null])
    : [];
};

const labelKey = (label: string) =>
  label.trim().normalize().replaceAll(/ +/gu, " ");

const choicesOf = (
  field: Fields,
  { allows = [], refuses }: Policy
): readonly Choice[] | undefined => {
  const choices: Choice[] = [];
  const values = new Set<string>();
  const labels = new Set<string>();
  for (const [value, name] of optionsOf(field)) {
    if (
      !isText(value) ||
      !VALUE.test(value) ||
      values.has(value) ||
      !isText(name) ||
      name.length > MOST_LABEL
    ) {
      return undefined;
    }
    const label = unseenInJson(name);
    const key = labelKey(label);
    if (!key || label.length > MOST_LABEL || labels.has(key)) {
      return undefined;
    }
    values.add(value);
    labels.add(key);
    const yes = allows.includes(value);
    const no = refuses.includes(value);
    if (yes && no) {
      return undefined;
    }
    if (yes || no) {
      choices.push({ allows: yes, label, value });
    }
  }
  if (!choices.some(({ allows: yes }) => yes)) {
    return undefined;
  }
  if (!choices.some(({ allows: yes }) => !yes)) {
    if (values.has(NO.value) || labels.has(labelKey(NO.label))) {
      return undefined;
    }
    choices.push(NO);
  }
  return choices.length <= MOST_CHOICES ? choices : undefined;
};

/**
 * What a form says beside its message: its title, and a description of it, its field or a choice. It is
 * shown under the message, since a person has to see all of what they answer.
 */
const besides = (
  form: Fields,
  field: Fields,
  choices: readonly Choice[]
): readonly string[] => {
  const { description, oneOf } = field;
  const ofChoices = isList(oneOf)
    ? oneOf.map((each) => {
        const said = at(each, "/description");
        const title = at(each, "/title");
        return isText(said) &&
          isText(title) &&
          choices.some(({ value }) => value === at(each, "/const"))
          ? `${unseenInJson(title)}: ${said}`
          : "";
      })
    : [];
  return [
    isText(form.title) ? unseenInJson(form.title) : undefined,
    form.description,
    description,
    ...ofChoices,
  ].filter((each) => isText(each));
};

const onlyEntry = (
  value: Json | undefined
): readonly [string, Json] | undefined => {
  const entries = isObject(value) ? Object.entries(value) : [];
  return entries.length === 1 ? entries[0] : undefined;
};

/** Only a single required string choice can be answered by this form. */
const singleChoice = (key: string, request: Json) => {
  const root = at(request, "/params/requestedSchema");
  if (
    !isObject(root) ||
    root.type !== "object" ||
    !isList(root.required) ||
    root.required.length !== 1
  ) {
    return;
  }
  const only = onlyEntry(root.properties);
  const message = at(request, "/params/message");
  if (
    at(request, "/method") !== "elicitation/create" ||
    at(request, "/params/mode") !== "form" ||
    only === undefined ||
    !isText(message) ||
    bytesOf(message) > MOST_TEXT
  ) {
    return;
  }
  const [field, schema] = only;
  if (
    !key ||
    key.length > MOST_NAME ||
    !field ||
    field.length > MOST_NAME ||
    root.required[0] !== field ||
    !isObject(schema) ||
    schema.type !== "string"
  ) {
    return;
  }
  return { field, message, root, schema };
};

/**
 * The form a result asks for, or nothing when it is not one a person can be shown whole and answer
 * with one choice from the service description.
 */
export const formOf = (
  result: Json,
  policy: Policy | undefined
): ToolForm | undefined => {
  const asked = onlyEntry(at(result, "/inputRequests"));
  const state = at(result, "/requestState");
  if (
    policy === undefined ||
    asked === undefined ||
    !isText(state) ||
    bytesOf(state) > MOST_STATE
  ) {
    return undefined;
  }
  const [key, request] = asked;
  const choice = singleChoice(key, request);
  if (choice === undefined) {
    return undefined;
  }
  const { field, message, root, schema } = choice;
  const choices = choicesOf(schema, policy);
  if (choices === undefined) {
    return undefined;
  }
  // A form without a question of its own says it in its message.
  const words = schema.title ?? message;
  if (!isText(words) || words.length > MOST_TITLE) {
    return undefined;
  }
  const title = unseenInJson(words);
  const preview = [message, ...besides(root, schema, choices)]
    .map(unseenInText)
    .join("\n\n");
  return title.length <= MOST_TITLE && bytesOf(preview) <= MOST_TEXT
    ? { choices, field, key, preview, state, title }
    : undefined;
};

/** The person's choice as the service takes it. */
export const answerTo = (
  { field, key, state }: Pick<ToolForm, "field" | "key" | "state">,
  value: string
): ToolAnswered => ({
  inputResponses: { [key]: { action: "accept", content: { [field]: value } } },
  requestState: state,
});

/** What is sent to a tool, as text for the person: undefined when it is more than can be shown. */
export const requestText = (
  tool: string,
  given: Fields
): string | undefined => {
  // The same arguments may arrive with their fields in a different order on the next run.
  const ordered: unknown = JSON.parse(canonicalJson(given));
  const text = `${tool}\n${JSON.stringify(ordered, null, 2)}`;
  return bytesOf(text) <= MOST_TEXT ? text : undefined;
};

/** The SHA-256 of what is sent to a tool, in hex: the same only for the same tool and arguments. */
export const requestDigest = (tool: string, given: Fields): string =>
  createHash("sha256")
    .update(canonicalJson({ arguments: given, tool }))
    .digest("hex");
