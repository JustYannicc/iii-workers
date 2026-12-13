import { keepFound, writeAttrs } from "./live"
import type { Attrs } from "./primitive-types"

// The states `openAttrs` and `checkedAttrs` write, of which an element shows one.
const stateSets = [
  ["data-open", "data-closed"],
  ["data-checked", "data-unchecked", "data-indeterminate"],
]

// Server HTML can show one state while the first render shows another, like
// `data-checked` on an item that renders `data-unchecked`. Later writes remove
// only what the channel wrote, so the other half goes now, kept for letting go.
function dropOtherHalf(
  el: HTMLElement,
  attrs: Attrs,
  channel: string,
  channels?: Record<string, Map<string, string>>
) {
  let others: Map<string, string>[] | undefined
  for (const names of stateSets) {
    // A state named alone, like a rating star's `data-checked`, has no half.
    const named = names.filter((name) => name in attrs)
    if (named.length < 2 || named.every((name) => attrs[name] === undefined)) {
      continue
    }
    for (const name of named) {
      if (attrs[name] !== undefined || !el.hasAttribute(name)) {
        continue
      }
      others ??= Object.values(channels ?? {})
      if (!others.some((written) => written.has(name))) {
        keepFound(el, channel, name, el.getAttribute(name))
        el.removeAttribute(name)
      }
    }
  }
}

/**
 * `applyAttrs` for a renderer that writes a part's attributes onto markup
 * nothing rendered them into, like web components and Angular. A channel's
 * first write also takes off the other half of an open or checked state it
 * writes, unless another channel wrote it, and `releaseAttrs` puts it back.
 */
function applyRenderAttrs(el: HTMLElement, attrs: Attrs, channel = "render") {
  writeAttrs(el, attrs, channel, false, dropOtherHalf)
}

export { applyRenderAttrs }
