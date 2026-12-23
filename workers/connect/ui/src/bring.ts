// Where a press takes the person on the page.

/**
 * Brings part of the page into view by scrolling the page's own column alone. scrollIntoView moves
 * every box around it too, also the console's, which do not scroll for a person: its tabs would
 * slide out of sight and nothing could bring them back.
 */
export const bring = (element: Element, block: "center" | "start") => {
  const column = element.closest("[data-autofocus]");
  if (column === null) {
    return;
  }
  const at = element.getBoundingClientRect();
  const frame = column.getBoundingClientRect();
  const spare =
    block === "center" ? Math.max(0, (frame.height - at.height) / 2) : 0;
  column.scrollBy({ top: at.top - frame.top - spare });
};
