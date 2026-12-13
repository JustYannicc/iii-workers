// Only labelable elements have `labels`, and a custom element can hold its own
// value there, like an option of that name. Read only when needed: Chromium
// walks the page for them.
function labelElements(el: Element) {
  const labels = (el as { labels?: unknown }).labels
  return labels && typeof (labels as NodeList).item === "function"
    ? [...(labels as NodeListOf<HTMLLabelElement>)]
    : []
}

export { labelElements }
