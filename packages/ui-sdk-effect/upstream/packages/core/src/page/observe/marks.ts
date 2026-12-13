// The marks an app writes on its own elements for the agent bridge: a change
// a person must make (`data-agent-confirm`), a region agents stay out of
// (`data-agent-hidden`) and values that never reach the model
// (`data-agent-secret`). Each covers its element and everything inside it, so
// one mark on a section covers every control in it. People see no
// difference: the marks change no behavior, style or ARIA, and only the
// bridge reads them.
import { checkMarks as warnMarks } from "#dev"
import {
  composedClosest,
  composedContains,
} from "../../foundation/platform/platform"
import {
  accessibleName,
  namedByContent,
  roleOf,
} from "../../foundation/text/accessible-name"
import { apart } from "../../foundation/text/apart"
import { labelElements } from "../../foundation/text/labels"

const marks = ["data-agent-confirm", "data-agent-hidden", "data-agent-secret"]

// Confirm text is page text that reaches the model and the person, so it's
// cut short, like a label would be. Every distinct mark a step touches is
// shown, so approving one warning never approves another unseen.
function confirmOf(elements: Element[]) {
  const texts = new Set<string>()
  for (const el of elements) {
    const text = composedClosest(el, "[data-agent-confirm]")?.getAttribute(
      "data-agent-confirm"
    )
    if (text != null) {
      texts.add(text.trim().slice(0, 200) || "This needs a person.")
    }
  }
  return texts.size ? [...texts].join("; ") : undefined
}

const isOffLimits = (elements: Element[]) =>
  elements.some((el) => composedClosest(el, "[data-agent-hidden]"))

const isSecret = (elements: Element[]) =>
  elements.some((el) => composedClosest(el, "[data-agent-secret]"))

// Not the page's text: what a field holds, like a textarea's value, and
// what `hidden` takes off the page.
const unread = "input, select, textarea, [hidden]"

// An element's text as it reads, with its spaces collapsed and one between its blocks, and
// without the text of the elements in `skip`, like a tree branch's child items, of `data-agent-hidden`
// or of what a screen reader skips, like an item's check mark: "Ada Lovelace", not "✓ Ada Lovelace".
function textOf(el: Element, skip: Element[] = []) {
  let text = ""
  const walk = (node: Node) => {
    for (const child of node.childNodes) {
      if (child.nodeType === Node.TEXT_NODE) {
        text += child.textContent
      } else if (
        child instanceof Element &&
        !skip.includes(child) &&
        !child.matches(unread) &&
        !child.hasAttribute("data-agent-hidden") &&
        child.getAttribute("aria-hidden") !== "true"
      ) {
        const before = text
        text = ""
        walk(child)
        // Only where it has text, since asking for its styles costs.
        const own = text.trim() && apart(child, text) ? ` ${text} ` : text
        text = before + own
      }
    }
  }
  walk(el)
  return text.replace(/\s+/g, " ").trim()
}

const namersOf = (el: Element) => {
  const root = el.getRootNode() as Node & {
    getElementById?: (id: string) => Element | null
  }
  return (el.getAttribute("aria-labelledby") ?? "")
    .split(/\s+/)
    .flatMap((id) => (id && root.getElementById?.(id)) || [])
}

// An element's accessible name without what `data-agent-hidden` keeps from
// agents, or a `data-agent-secret` source: a heading inside one names nothing,
// and one that holds some names with its other text.
function nameOf(el: Element) {
  const by = namersOf(el)
  const labels = labelElements(el)
  const legend =
    el.localName === "fieldset"
      ? [...el.children]
          .filter((child) => child.localName === "legend")
          .slice(0, 1)
      : []
  const content = namedByContent.has(roleOf(el)) ? [el] : []
  const sources = [...by, ...labels, ...legend, ...content]
  const within = sources.flatMap((source) =>
    [...source.querySelectorAll("[aria-labelledby]")].flatMap(namersOf)
  )
  const read = [...sources, ...within]
  // A source inside a secret region the element isn't in is secret too, like a heading it points to.
  const marked = (source: Element) => {
    const region = composedClosest(source, "[data-agent-secret]")
    return (
      source !== el &&
      !!region &&
      (region === source || !composedContains(region, el))
    )
  }
  if (
    !isOffLimits(read) &&
    !isSecret(legend) &&
    !read.some(
      (source) =>
        marked(source) ||
        source.querySelector("[data-agent-hidden], [data-agent-secret]")
    )
  ) {
    return accessibleName(el)
  }
  const shown = (elements: Element[]) =>
    elements
      .filter((each) => !isOffLimits([each]) && !marked(each))
      .map((each) =>
        textOf(each, [...each.querySelectorAll("[data-agent-secret]")])
      )
      .join(" ")
      .trim()
  return (
    shown(by) ||
    el.getAttribute("aria-label")?.trim() ||
    shown(labels) ||
    (isSecret(legend) ? "" : shown(legend)) ||
    shown(content)
  )
}

// A misspelled mark does nothing, so development warns about one.
const checkMarks = (elements: Element[]) => warnMarks(elements, marks)

export { checkMarks, confirmOf, isOffLimits, isSecret, nameOf, textOf, unread }
