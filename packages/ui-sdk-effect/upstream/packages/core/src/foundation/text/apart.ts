// Anything but plain inline content, like a flex item or an inline-block,
// stands apart from its neighbors, as Chromium names it. An empty inline-block
// doesn't, so an icon between two words leaves them joined.
function apart(el: Element, name: string) {
  const display = el.ownerDocument.defaultView?.getComputedStyle(el).display
  return (
    !!display &&
    display !== "inline" &&
    (!display.startsWith("inline") || !!name.trim())
  )
}

export { apart }
