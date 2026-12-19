// The words a worker hands connect's page (a refusal, an asked field's label, another way's label)
// as the person may read them: the worker's own when they say nothing of how the sign-in is built
// or where, and connect's own neutral phrase when they do. Nothing else of a worker's is drawn.
import { say } from "./said.ts";
import type { AskedField, Instead } from "./step-shapes.ts";
import { saidOf } from "./steps-records.ts";
import type { StepService } from "./steps-records.ts";

/**
 * Words that say how a sign-in is built, or where: an address, a host, the parts in between, or a
 * kind of step or id the contract speaks of. A text holding any is said in connect's words.
 */
const BUILT_WORDS =
  /:\/\/|\b(?:bridge|bridges|bridgev2|mautrix|matrix|homeserver|worker|workers?_steps|provisioning|appservice|user_input|display_and_wait|cookies|webview|sign_in_id|login_id|step_id|flow_id)\b|\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|net|org|io|dev|app|local|internal|lan)\b|\b\d{1,3}(?:\.\d{1,3}){3}\b/iu;

/** Whether the person may read a worker's text as it is. */
export const plain = (text: string, service: StepService): boolean =>
  !BUILT_WORDS.test(text) &&
  !text.toLowerCase().includes(service.worker.toLowerCase());

/** A worker's refusal as the page may show it: its own plain words, or connect's. */
export const refusalWords = (why: string, service: StepService): string =>
  plain(why, service) ? why : saidOf("steps.refused", service).text;

/** What a field is asked as when the worker's label cannot be shown, by its kind. */
const FIELD_SAID = {
  code: () => say("steps.field.code"),
  password: () => say("steps.field.password"),
  phone: () => say("steps.field.phone"),
  text: () => say("steps.field.text"),
} as const;

/** The fields a step asks, each labelled in plain words. */
export const fieldsShown = (
  fields: readonly (typeof AskedField.Type)[],
  service: StepService
): readonly (typeof AskedField.Type)[] =>
  fields.map((field) =>
    plain(field.label, service)
      ? field
      : { ...field, label: FIELD_SAID[field.kind]().text }
  );

/** Another way to sign in, its button in plain words. */
export const insteadShown = (
  instead: typeof Instead.Type,
  service: StepService
): typeof Instead.Type =>
  plain(instead.label, service)
    ? instead
    : { ...instead, label: say("steps.instead").text };
