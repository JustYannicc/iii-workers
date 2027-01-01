// A single approved click. The worker that owns the site names the button once, at registration.
// Neither the handler's arguments nor a run's steps get to choose its words.
import { Schema } from "effect";

import type { Site, Step } from "./contracts.ts";
import { isReadable } from "./deletion.ts";
import { acts } from "./step-shape.ts";
import type { Approval } from "./step-shape.ts";

type Preview = Extract<Step, { readonly do: "preview" }>;
type Act = Preview & { readonly act: string };

export const isAct = (step: Step): step is Act =>
  step.do === "preview" && step.act !== undefined;

// As for the text of other terms, the page reader trims and collapses whitespace, keeping case.
export const buttonText = (words: string) =>
  words.replaceAll(/\s+/gu, " ").trim();

const functionId = /^[^:\s]+(?:::[^:\s]+)+$/u;
const spelling = (words: string) =>
  words.length <= 120 && isReadable(words) && !/\p{Cc}/u.test(words);

const validSpellings = (words: readonly string[]) =>
  words.length > 0 && words.every(spelling);

export const actsRefusal = (
  listed: Site["acts"],
  owner: string
): string | undefined => {
  for (const [id, words] of Object.entries(listed ?? {})) {
    if (!id.startsWith(`${owner}::`) || !functionId.test(id)) {
      return "acts names only functions of the worker that owns the site";
    }
    if (!validSpellings(words)) {
      return "each function in acts needs button words of 1 to 120 characters without control characters";
    }
  }
  return undefined;
};

export const spellingsOf = (listed: Site["acts"], id: string) =>
  listed !== undefined && Object.hasOwn(listed, id) ? listed[id] : undefined;

/** A button label is checked separately. Any other fields are still approved facts. */
export const actRefusal = (
  preview: Act,
  approval: Approval,
  words: readonly string[]
): string | undefined => {
  const mark = approval.contract.on_behalf;
  if (
    (mark !== "sends" && mark !== "acts_physically") ||
    approval.audience !== undefined
  ) {
    return "an act is a send or physical act without an audience";
  }
  if (!validSpellings(words)) {
    return "the site lists no valid button words for the approved function";
  }
  const shown = approval.shows[preview.as] ?? {};
  if (
    !Schema.is(Schema.JsonObject)(shown) ||
    Object.hasOwn(shown, preview.act)
  ) {
    return "only the site description gives the button words for an act, never shows";
  }
  return undefined;
};

const otherTerms = (step: Step) =>
  step.do === "preview" &&
  (step.total !== undefined ||
    step.recipient !== undefined ||
    step.published !== undefined ||
    step.removed !== undefined);

/** Also checked on a preview run, before there is an approval. */
export const actStepsRefusal = (steps: readonly Step[]): string | undefined => {
  const [preview, second] = steps.filter(isAct);
  if (preview === undefined) {
    return undefined;
  }
  if (second !== undefined || steps.some(otherTerms)) {
    return "an act names the button on exactly one preview and has no other terms";
  }
  const field = preview.fields[preview.act];
  if (
    preview.each !== undefined ||
    !Object.hasOwn(preview.fields, preview.act) ||
    field === undefined ||
    field.attr !== undefined ||
    field.prop !== undefined
  ) {
    return "act names a field that reads the button's text, without each, attr or prop";
  }
  const at = steps.indexOf(preview) + 1;
  const click = steps[at];
  if (
    click?.do !== "click" ||
    click.commits !== true ||
    !("css" in click.target) ||
    click.target.css !== field.css
  ) {
    return "the step right after an act must commit by clicking the same CSS selector";
  }
  if (
    steps.some(
      (step, index) =>
        ("prepares" in step && step.prepares) ||
        (index !== at && acts(step)) ||
        (index > at &&
          (step.do === "json" || step.do === "go" || step.do === "fragment"))
    )
  ) {
    return "an act only clicks its button, with no preparation, input or further request";
  }
  return undefined;
};
