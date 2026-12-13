// A field's root can keep a slot of its own, like an element it takes with
// `as-child`, so a bound root counts as a field whatever its slot says.
const roots = new WeakSet<Element>()

// Elements a field around them doesn't reach into, like a combobox's popup,
// whose search input isn't the field's control, with what each hold lets
// through, like that combobox's own input that a sheet moves into it.
const closed = new WeakMap<Element, Set<(control: Element) => boolean>>()

const finders = new WeakMap<Element, () => void>()

function holdRoot(el: HTMLElement) {
  roots.add(el)
  return () => roots.delete(el)
}

function fieldOf(el: Element) {
  const slotted = el.closest('[data-slot="field"]')
  for (
    let node: Element | null = el;
    node && node !== slotted;
    node = node.parentElement
  ) {
    if (roots.has(node)) {
      return node
    }
    const holds = closed.get(node)
    if (holds && ![...holds].some((lets) => lets(el))) {
      return null
    }
  }
  return slotted
}

// The field around `el` may have taken a control inside it before it closed.
// A microtask later, since Vue binds before the element is in the page.
function refind(el: HTMLElement) {
  queueMicrotask(() => {
    const root = el.parentElement && fieldOf(el.parentElement)
    if (root) {
      finders.get(root)?.()
    }
  })
}

/** Keeps the fields around `el` from reaching the controls inside it, but those `lets` passes. */
function closeToFields(
  el: HTMLElement,
  lets: (control: Element) => boolean = () => false
) {
  const hold = (control: Element) => lets(control)
  const holds = closed.get(el) ?? new Set()
  closed.set(el, holds.add(hold))
  refind(el)
  return () => {
    holds.delete(hold)
    if (!holds.size && closed.get(el) === holds) {
      closed.delete(el)
    }
    refind(el)
  }
}

/** Runs `find` when an element inside the field `root` closes to it or opens again. */
function onFieldClosed(root: HTMLElement, find: () => void) {
  finders.set(root, find)
  return () => {
    if (finders.get(root) === find) {
      finders.delete(root)
    }
  }
}

export { closeToFields, fieldOf, holdRoot, onFieldClosed }
