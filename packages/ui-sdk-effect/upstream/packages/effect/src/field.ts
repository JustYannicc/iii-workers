import { Component, Mount } from "effect/ui"
import { field, fieldGroup, fieldSet } from "@ui-sdk/core/field"
import {
  checkFieldOutside,
  fieldControlId as controlIdOf,
  fieldOutsideAttrs,
  type FieldOutsideSlot,
} from "@ui-sdk/core/renderer"
import { Effect, Schema } from "effect"
import { createParts } from "./create-parts"

const formTags = new Set(["input", "select", "textarea"])

/**
 * Ties a form control to its label, description and error messages.
 * Its `view` gets the parts: `root`, `label`, `description`, `error` and `control`.
 * @experimental
 */
const Field = /* @__PURE__ */ createParts(
  field,
  {
    root: "div",
    label: "label",
    description: "p",
    error: "div",
    control: "input",
  },
  // A native control submits under the field's name unless it has its own; a
  // button never does. On another part's element, like a select's trigger,
  // the control stays that part for styling.
  {
    yieldTo: { control: ["data-slot"] },
    madeValue: ["description", "error"],
    native: {
      control: (_props, options, tag) => ({
        name: formTags.has(tag)
          ? (options.name as string | undefined)
          : undefined,
      }),
    },
  }
)

/**
 * Lays fields out. It has no role: a FieldSet is what names and disables a group.
 * Its `view` gets the parts: `group`.
 * @experimental
 */
const FieldGroup = /* @__PURE__ */ createParts(
  fieldGroup,
  {
    group: "div",
  },
  { name: "FieldGroup" }
)

/**
 * A group of fields under a legend. On a native <fieldset>, `disabled` disables
 * every control inside it.
 * Its `view` gets the parts: `set`, `legend` and `description`.
 * @experimental
 */
const FieldSet = /* @__PURE__ */ createParts(
  fieldSet,
  {
    set: "div",
    legend: "legend",
    description: "p",
  },
  {
    name: "FieldSet",
    // On a <fieldset>, which disables every control inside it.
    native: {
      set: (_props, options) => ({
        disabled: options.disabled ? "" : undefined,
      }),
    },
  }
)

// Checks a part outside a field once it's in the page: in development, a label
// that labels nothing or a control nothing names warns.
const CheckFieldOutside = Mount.make(
  "UiSdk.CheckFieldOutside",
  {
    args: {
      slot: Schema.Literals(["label", "description", "error", "control"]),
    },
  },
  (node: Element, { slot }) =>
    Effect.sync(() => checkFieldOutside(node, slot)).pipe(
      Effect.as(Component.noop)
    )
)

type OutsideElement = {
  attrs(attributes: Readonly<Record<string, string>>): OutsideElement
  onMount(mount: ReturnType<typeof CheckFieldOutside>): OutsideElement
}

/**
 * A field part outside any Field: a plain element with only its slot and no
 * field wiring, so a label labels the control it wraps the native way, like a
 * choice card's label around a whole Field. In development, a label that
 * labels nothing, or a control nothing names, warns.
 *
 * @example
 * ```ts
 * fieldOutside(h.label, "label").children(
 *   Field(h, { props: { name: "plan" }, view: (f) => ... })
 * )
 * ```
 * @experimental
 */
function fieldOutside<E>(element: E, slot: FieldOutsideSlot) {
  return (element as OutsideElement & E)
    .attrs(fieldOutsideAttrs(slot))
    .onMount(CheckFieldOutside({ slot })) as E
}

/**
 * The id a Field's label points at. A component whose control has an id of
 * its own takes it, so the label names it from the server render on: a
 * NumberInput's or PasswordInput's `controlId`, or a Slider's `thumbInputId`.
 * @example
 * ```ts
 * NumberInput(h, { props: { controlId: fieldControlId(field) }, view })
 * ```
 * @experimental
 */
function fieldControlId(field: { readonly api: { readonly id: string } }) {
  return controlIdOf(field.api.id)
}

export type {
  FieldApi,
  FieldDescriptionState,
  FieldErrorProps,
  FieldErrorState,
  FieldGroupPrimitive,
  FieldOptions,
  FieldPrimitive,
  FieldSetOptions,
  FieldSetPrimitive,
  FieldSetState,
  FieldState,
  ValidityKey,
} from "@ui-sdk/core/field"

export { Field, fieldControlId, FieldGroup, FieldSet, fieldOutside }
