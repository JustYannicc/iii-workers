// Turning Google's pages into what the worker answers: text as plain strings, positions in points,
// groups flattened. No requests here.
import type { Element, PageSummary } from "./contracts.ts";
import { KINDS } from "./google.ts";
import type {
  AffineTransform,
  Page,
  PageElement,
  TextContent,
} from "./google.ts";

const EMU_PER_POINT = 12_700;

/** A length in points, from a magnitude in Google's unit (EMU unless it says PT). */
const points = (magnitude: number, unit: string | undefined) =>
  Math.round((unit === "PT" ? magnitude : magnitude / EMU_PER_POINT) * 100) /
  100;

/** The text of a shape or a cell, without the newline that ends every text in Slides. */
export const textOf = (content: TextContent | undefined) =>
  (content?.textElements ?? [])
    .map(
      (element) => element.textRun?.content ?? element.autoText?.content ?? ""
    )
    .join("")
    .replace(/\n$/u, "");

/** Each non-empty cell of a table, with where it is. */
export const cellsOf = (element: PageElement) =>
  (element.table?.tableRows ?? []).flatMap((row, rowIndex) =>
    (row.tableCells ?? []).flatMap((cell, columnIndex) => {
      const text = textOf(cell.text);
      return text === ""
        ? []
        : [
            {
              column: cell.location?.columnIndex ?? columnIndex,
              row: cell.location?.rowIndex ?? rowIndex,
              text,
            },
          ];
    })
  );

const tableText = (element: PageElement) =>
  (element.table?.tableRows ?? [])
    .map((row) =>
      (row.tableCells ?? []).map((cell) => textOf(cell.text)).join("\t")
    )
    .join("\n");

const kindOf = (element: PageElement): Element["kind"] =>
  KINDS.find(([field]) => element[field] !== undefined)?.[1] ?? "other";

/** Where an element is, in points; Google leaves out a zero. */
export const placeOf = (transform: AffineTransform | undefined) => ({
  scale_x: transform?.scaleX ?? 1,
  scale_y: transform?.scaleY ?? 1,
  shear_x: transform?.shearX ?? 0,
  shear_y: transform?.shearY ?? 0,
  x_pt: points(transform?.translateX ?? 0, transform?.unit),
  y_pt: points(transform?.translateY ?? 0, transform?.unit),
});

/** The text an element holds, or null for one that holds none. */
const textIn = (element: PageElement, kind: Element["kind"]) => {
  if (kind === "table") {
    return tableText(element);
  }
  return kind === "shape" && element.shape?.text !== undefined
    ? textOf(element.shape.text)
    : null;
};

const shapeOf = (element: PageElement) => ({
  placeholder: element.shape?.placeholder?.type ?? null,
  shape_type: element.shape?.shapeType ?? null,
});

const describe = (
  element: PageElement,
  group: string | null,
  textLimit: number
): Element => {
  const kind = kindOf(element);
  const place =
    element.transform === undefined ? undefined : placeOf(element.transform);
  const size = (dimension: "width" | "height", scale: number) => {
    const given = element.size?.[dimension];
    return given === undefined
      ? null
      : points((given.magnitude ?? 0) * scale, given.unit);
  };
  const text = textIn(element, kind);
  return {
    group_id: group,
    height_pt: size("height", place?.scale_y ?? 1),
    kind,
    object_id: element.objectId,
    ...shapeOf(element),
    text: text === null ? null : text.slice(0, textLimit),
    text_truncated: text !== null && text.length > textLimit,
    width_pt: size("width", place?.scale_x ?? 1),
    x_pt: place?.x_pt ?? null,
    y_pt: place?.y_pt ?? null,
  };
};

/** Every element of a page, a group's members right after the group. */
const elementsOf = (
  elements: readonly PageElement[],
  textLimit: number,
  group: string | null = null
): Element[] =>
  elements.flatMap((element) => [
    describe(element, group, textLimit),
    ...elementsOf(
      element.elementGroup?.children ?? [],
      textLimit,
      element.objectId
    ),
  ]);

/** Every element of a page, groups opened, without describing them. */
export const flatten = (elements: readonly PageElement[]): PageElement[] =>
  elements.flatMap((element) => [
    element,
    ...flatten(element.elementGroup?.children ?? []),
  ]);

const notesIdOf = (page: Page) =>
  page.slideProperties?.notesPage?.notesProperties?.speakerNotesObjectId;

/**
 * A slide's speaker notes: the id of the shape that holds them, and their text, "" when the shape
 * is empty or does not exist yet. Undefined for a page without a notes page.
 * https://developers.google.com/workspace/slides/api/guides/notes
 */
export const notesOf = (slide: Page) => {
  const id = notesIdOf(slide);
  const shape = flatten(
    slide.slideProperties?.notesPage?.pageElements ?? []
  ).find((element) => element.objectId === id);
  return id === undefined
    ? undefined
    : { id, text: textOf(shape?.shape?.text) };
};

export const pageOf = (page: Page, textLimit: number): PageSummary => ({
  elements: elementsOf(page.pageElements ?? [], textLimit),
  layout_id: page.slideProperties?.layoutObjectId ?? null,
  notes_object_id: notesIdOf(page) ?? null,
  object_id: page.objectId,
  page_type: page.pageType ?? "SLIDE",
  skipped: page.slideProperties?.isSkipped ?? false,
});

export const editLink = (id: string) =>
  `https://docs.google.com/presentation/d/${encodeURIComponent(id)}/edit`;

/** A length in points, as Google takes it in a request. */
export const pt = (magnitude: number) => ({ magnitude, unit: "PT" });

/** A length of the page in points, or null when Google gave none. */
export const pagePoints = (
  dimension: { readonly magnitude?: number; readonly unit?: string } | undefined
) =>
  dimension === undefined
    ? null
    : points(dimension.magnitude ?? 0, dimension.unit);
