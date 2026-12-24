// Where a jump takes the person on a page or in a form.

const scrollsForAPerson = (element: Element) => {
  const { overflowY } = getComputedStyle(element);
  return (
    (overflowY === "auto" || overflowY === "scroll") &&
    element.scrollHeight > element.clientHeight
  );
};

/** The nearest box around an element that a person can scroll. */
const columnOf = (element: Element) => {
  let parent = element.parentElement;
  while (parent !== null && !scrollsForAPerson(parent)) {
    parent = parent.parentElement;
  }
  return parent;
};

/**
 * Brings an element into view by scrolling the column it is in and nothing around it.
 * `scrollIntoView` moves every box around the element, also the console's, which clip
 * (`overflow: hidden`) and do not scroll for a person: the tabs would slide out of sight and
 * nothing could bring them back. A column that animates its scrolling jumps for a person who asked
 * for less motion. Outside any such column nothing moves.
 */
export const bring = (element: Element, block: "center" | "start") => {
  const column = columnOf(element);
  if (column === null) {
    return;
  }
  const at = element.getBoundingClientRect();
  // What a column says its sticky header covers (`scroll-padding-top`), "auto" for none.
  const { scrollPaddingTop } = getComputedStyle(column);
  const covered = Number(scrollPaddingTop.replace("px", "")) || 0;
  const top = column.getBoundingClientRect().top + column.clientTop + covered;
  const room = column.clientHeight - covered - at.height;
  const spare = block === "center" ? Math.max(0, room / 2) : 0;
  const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
  column.scrollBy({
    behavior: still ? "instant" : "auto",
    top: at.top - top - spare,
  });
};
