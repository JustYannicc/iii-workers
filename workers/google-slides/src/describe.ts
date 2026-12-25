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
const exactPoints = (magnitude: number, unit: string | undefined) =>
  unit === "PT" ? magnitude : magnitude / EMU_PER_POINT;

const round = (value: number) => Math.round(value * 100) / 100;

/** A length in points as the worker answers it, to a hundredth. */
const points = (magnitude: number, unit: string | undefined) =>
  round(exactPoints(magnitude, unit));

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

/** An element's transform with its translation in points, unrounded; Google leaves out a zero. */
export const placeOf = (transform: AffineTransform | undefined) => ({
  scale_x: transform?.scaleX ?? 1,
  scale_y: transform?.scaleY ?? 1,
  shear_x: transform?.shearX ?? 0,
  shear_y: transform?.shearY ?? 0,
  x_pt: exactPoints(transform?.translateX ?? 0, transform?.unit),
  y_pt: exactPoints(transform?.translateY ?? 0, transform?.unit),
});
type Place = ReturnType<typeof placeOf>;

/**
 * A member of a group is placed relative to its group, so where it is on the slide is the group's
 * transform applied to its own: x' = scale_x * x + shear_x * y + x_pt, and likewise for y.
 * https://developers.google.com/workspace/slides/api/concepts/transforms
 */
const within = (group: Place, own: Place): Place => ({
  scale_x: group.scale_x * own.scale_x + group.shear_x * own.shear_y,
  scale_y: group.shear_y * own.shear_x + group.scale_y * own.scale_y,
  shear_x: group.scale_x * own.shear_x + group.shear_x * own.scale_y,
  shear_y: group.shear_y * own.scale_x + group.scale_y * own.shear_y,
  x_pt: group.scale_x * own.x_pt + group.shear_x * own.y_pt + group.x_pt,
  y_pt: group.shear_y * own.x_pt + group.scale_y * own.y_pt + group.y_pt,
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

interface Parent {
  readonly id: string;
  readonly place: Place;
}

const describe = (
  element: PageElement,
  group: Parent | undefined,
  textLimit: number
): Element => {
  const kind = kindOf(element);
  const own =
    element.transform === undefined ? undefined : placeOf(element.transform);
  const place =
    group === undefined || own === undefined ? own : within(group.place, own);
  const size = (dimension: "width" | "height", scale: number) => {
    const given = element.size?.[dimension];
    return given === undefined
      ? null
      : points((given.magnitude ?? 0) * scale, given.unit);
  };
  const text = textIn(element, kind);
  return {
    group_id: group?.id ?? null,
    height_pt: size("height", place?.scale_y ?? 1),
    kind,
    object_id: element.objectId,
    ...shapeOf(element),
    text: text === null ? null : text.slice(0, textLimit),
    text_truncated: text !== null && text.length > textLimit,
    width_pt: size("width", place?.scale_x ?? 1),
    x_pt: place === undefined ? null : round(place.x_pt),
    y_pt: place === undefined ? null : round(place.y_pt),
  };
};

/** Every element of a page, placed on the slide, a group's members right after the group. */
const elementsOf = (
  elements: readonly PageElement[],
  textLimit: number,
  group?: Parent
): Element[] =>
  elements.flatMap((element) => {
    const own = placeOf(element.transform);
    return [
      describe(element, group, textLimit),
      ...elementsOf(element.elementGroup?.children ?? [], textLimit, {
        id: element.objectId,
        place: group === undefined ? own : within(group.place, own),
      }),
    ];
  });

/** Every element of a page, groups opened, without describing them. */
export const flatten = (elements: readonly PageElement[]): PageElement[] =>
  elements.flatMap((element) => [
    element,
    ...flatten(element.elementGroup?.children ?? []),
  ]);

const notesIdOf = (page: Page) =>
  page.slideProperties?.notesPage?.notesProperties?.speakerNotesObjectId;

/**
 * A slide's speaker notes: the id of the shape that holds them, whether it exists yet, their text, ""
 * when the shape is empty or does not exist yet, and whether they hold what Google fills in itself,
 * which it may count otherwise than the text shows. Undefined for a page without a notes page.
 * https://developers.google.com/workspace/slides/api/guides/notes
 */
export const notesOf = (slide: Page) => {
  const id = notesIdOf(slide);
  const shape = flatten(
    slide.slideProperties?.notesPage?.pageElements ?? []
  ).find((element) => element.objectId === id);
  const text = shape?.shape?.text;
  return id === undefined
    ? undefined
    : {
        exists: shape !== undefined,
        id,
        isFilledIn: (text?.textElements ?? []).some(
          ({ autoText }) => autoText !== undefined
        ),
        text: textOf(text),
      };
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
