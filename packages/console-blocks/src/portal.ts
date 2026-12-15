// Where a page's popups go: one element on document.body that carries the page's
// `data-iii-ui`, so the page's scoped rules and shadcn's variables reach a sheet, a select or a
// menu drawn outside the page. build.ts points Base UI's portals here in place of document.body.
const ATTRIBUTE = "data-console-blocks-portals";

/**
 * The page's portal root for `scope` in `doc`, made once and kept: an element with the page's
 * scope on body, and in it the element popups are drawn in, which carries the kit's `Blocks` mark.
 */
export const portalRoot = (scope: string, doc: Document = document) => {
  const found = [
    ...doc.body.querySelectorAll<HTMLElement>(`[${ATTRIBUTE}]`),
  ].find(
    (element) =>
      element.parentElement === doc.body &&
      element.getAttribute(ATTRIBUTE) === scope
  );
  const inner = found?.querySelector<HTMLElement>("[data-console-blocks]");
  if (inner !== null && inner !== undefined) {
    return inner;
  }
  const root = found ?? doc.createElement("div");
  root.setAttribute(ATTRIBUTE, scope);
  root.dataset.iiiUi = scope;
  const blocks = doc.createElement("div");
  blocks.dataset.consoleBlocks = "";
  root.append(blocks);
  if (found === undefined) {
    doc.body.append(root);
  }
  return blocks;
};
