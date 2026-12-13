import { isAuthored } from "../kernel/live"
import { isDisabledElement } from "./form"

// The element a label names and activates: a control of this package, or the
// first native one. A radio is the control of a label for it alone. A label
// for its whole group finds the group first, since it comes first in the page.
const controlSelector =
  '[data-slot="slider"],[data-slot="rating"],[data-slot="color-picker"],[data-slot="date-input"],[data-slot="time-input"],input:not([type="hidden"]):not([aria-hidden="true"]),select,textarea,[data-slot="checkbox-group"],[role="checkbox"],[role="switch"],[role="radiogroup"],[role="radio"],[role="combobox"],[role="slider"],[role="spinbutton"],[role="textbox"],[role="listbox"],[data-slot="file-input-trigger"],[data-slot="combobox-trigger"]'

// A slider with several thumbs is a group the label names, ahead of its
// thumbs. One thumb is the control itself. Checked here rather than with
// `:has()`, which would make the whole selector throw where it's unsupported.
const isSingleSlider = (el: HTMLElement) =>
  el.matches('[data-slot="slider"]') &&
  !el.querySelector('[data-slot="slider-thumb"][data-index="1"]')

const isControl = (el: HTMLElement) =>
  el.matches(controlSelector) && !isSingleSlider(el)

/**
 * The control at or inside `root` that a label names: `root` itself when it's
 * one, else a ui-sdk control inside it, or its first native one. `accepts`
 * skips controls that belong to something else, like a nested field.
 */
function findControl(
  root: HTMLElement,
  accepts: (el: HTMLElement) => boolean = () => true
) {
  if (isControl(root)) {
    return root
  }
  for (const el of Array.from(
    root.querySelectorAll<HTMLElement>(controlSelector)
  )) {
    if (accepts(el) && !isSingleSlider(el)) {
      return el
    }
  }
}

// The name the author gave a control, which a label around it yields to, not
// one its component wrote, like a read-only rating's score. A slider thumb's
// tells a range's thumbs apart, so a label still names one alone.
function ownLabel(el: HTMLElement) {
  if (
    el.matches('[data-slot="slider-thumb-input"]') ||
    !isAuthored(el, "aria-label")
  ) {
    return undefined
  }
  return el.getAttribute("aria-label") ?? undefined
}

/** Activates a control the way a native label does, and prevents the press's own default. */
function activateControl(control: HTMLElement, event?: Event) {
  const role = control.getAttribute("role")
  const checkable =
    role === "checkbox" ||
    role === "switch" ||
    role === "radio" ||
    (control instanceof HTMLInputElement &&
      (control.type === "checkbox" || control.type === "radio"))
  // A native label clicks a plain button it names, like a FileInputTrigger's.
  // A popup's trigger only focuses, like a select's.
  const plainButton =
    control instanceof HTMLButtonElement &&
    !role &&
    !control.hasAttribute("aria-expanded")
  if (checkable || plainButton || role === "radiogroup") {
    // A native label moves focus to a checkbox or radio it presses.
    if (checkable && !isDisabledElement(control)) {
      control.focus()
    }
    control.click()
  }
  // A group, like a range slider, focuses its first control.
  else if (role === "group") {
    ;(
      control.querySelector<HTMLElement>("input:not([type='hidden'])") ??
      control.querySelector<HTMLElement>('[tabindex="0"]')
    )?.focus()
  } else {
    control.focus()
  }
  event?.preventDefault()
}

// A native label's control that takes no focus itself, like a color picker's
// group: the browser activates it and focuses nothing, so the label does.
function unfocusableControl(label: HTMLElement) {
  const control = label instanceof HTMLLabelElement ? label.control : null
  return control instanceof HTMLElement &&
    control.tabIndex < 0 &&
    !control.hasAttribute("tabindex")
    ? control
    : undefined
}

/** Whether a press on the label `el` lands on its control or on something interactive inside it, like a link. */
function pressesInside(
  event: Event,
  el: HTMLElement,
  control: HTMLElement | undefined
) {
  const target = event.target as Element
  // A label inside its own control, like a slider's, is pressed itself.
  if (
    control?.contains(target) &&
    !(control.contains(el) && el.contains(target))
  ) {
    return true
  }
  const inner = target.closest?.("a[href], button, input, select, textarea")
  return !!inner && inner !== el && el.contains(inner)
}

export {
  activateControl,
  findControl,
  ownLabel,
  pressesInside,
  unfocusableControl,
}
