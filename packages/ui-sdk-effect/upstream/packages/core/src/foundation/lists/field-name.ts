import { later } from "../kernel/bound-keys"
import type { Store } from "../kernel/store"
import { labelElements } from "../text/labels"

// How the field is named when no label part names it. A list labelled by the
// input itself would be named by the text typed in it.
type FieldName = { labelledBy: string } | { label: string } | null

function fieldNameOf(el: HTMLElement, id: string) {
  const labelledBy = el.getAttribute("aria-labelledby")
  if (labelledBy && labelledBy !== `${id}-label`) {
    return { labelledBy }
  }
  const labels = labelElements(el)
    .map((label) => label.id)
    .filter(Boolean)
  if (labels.length) {
    return { labelledBy: labels.join(" ") }
  }
  const label = el.getAttribute("aria-label")
  return label ? { label } : null
}

// A microtask later, like the flags parts set when they bind: in Vue a list
// hydrating after a synchronous write keeps the server's attributes. Read
// again as the name changes, since a Field names its control only once it binds.
function bindFieldName(
  el: HTMLElement,
  store: Store<{ fieldName: FieldName }>,
  id: string
) {
  const read = () =>
    later(store, (draft) => {
      const next = fieldNameOf(el, id)
      if (JSON.stringify(next) !== JSON.stringify(store.get().fieldName)) {
        draft.fieldName = next
      }
    })
  read()
  const observer =
    typeof MutationObserver === "undefined"
      ? undefined
      : new MutationObserver(read)
  observer?.observe(el, { attributeFilter: ["aria-labelledby", "aria-label"] })
  return () => observer?.disconnect()
}

// The label names the list, or else what names the field.
function listName(
  state: { labeled?: boolean; fieldName: FieldName },
  id: string
) {
  const named = state.labeled ? null : state.fieldName
  return {
    "aria-labelledby": state.labeled
      ? `${id}-label`
      : named && "label" in named
        ? undefined
        : (named?.labelledBy ?? `${id}-input`),
    "aria-label": named && "label" in named ? named.label : undefined,
  }
}

export { bindFieldName, type FieldName, listName }
