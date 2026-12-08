// The fake's deck in memory, and one batchUpdate request applied to it as Google would. Lengths
// are kept in points; fake.ts answers them in EMU, as Google does.
import type { Request } from "./google-requests.ts";

export const EMU = 12_700;

export interface Element {
  id: string;
  kind: "shape" | "image" | "table" | "line" | "video" | "group";
  /** A group's members. */
  children?: Element[];
  /** Alt text. */
  title?: string;
  description?: string;
  /** A line's category, a video's YouTube id. */
  category?: string;
  videoId?: string;
  /** Paragraph bullets and alignment, as last set on the whole text. */
  bullets?: string;
  alignment?: string;
  shapeType?: string;
  placeholder?: string;
  text?: string;
  cells?: string[][];
  x: number;
  y: number;
  width: number;
  height: number;
  scaleX: number;
  scaleY: number;
}

export interface Slide {
  id: string;
  layout: string;
  /** null while the notes shape does not exist yet. */
  notes: string | null;
  /** Set once the notes shape is made, which gives it an id of its own. */
  notesMade?: boolean;
  skipped?: boolean;
  /** The background colour as Google's RgbColor. */
  background?: Record<string, number>;
  elements: Element[];
}

export interface Deck {
  id: string;
  title: string;
  revision: number;
  slides: Slide[];
}

/** Why a request cannot apply, as Google says it; nothing of the batch is applied then. */
export class RefusedError extends Error {
  override name = "RefusedError";
}

let made = 0;
export const newId = (prefix: string) => {
  made += 1;
  return `${prefix}${String(made).padStart(4, "0")}`;
};

/**
 * The id speakerNotesObjectId names: reserved before the notes shape exists, and, as Google
 * warns, possibly another one once text made it.
 */
export const notesId = (slide: Slide) =>
  slide.notesMade === true
    ? `${slide.id}:notes_made`
    : `${slide.id}:notes_body`;

export const titleSlide = (
  id: string,
  title: string,
  notes: string | null
): Slide => ({
  elements: [
    {
      height: 90,
      id: `${id}_title`,
      kind: "shape",
      placeholder: "TITLE",
      scaleX: 1,
      scaleY: 1,
      shapeType: "TEXT_BOX",
      text: title,
      width: 600,
      x: 60,
      y: 40,
    },
  ],
  id,
  layout: "layout_title",
  notes,
});

export const elementOf = (deck: Deck, id: string) => {
  for (const slide of deck.slides) {
    const element = slide.elements
      .flatMap((each) => [each, ...(each.children ?? [])])
      .find((each) => each.id === id);
    if (element !== undefined) {
      return { element, slide };
    }
  }
  throw new RefusedError(`The object (${id}) could not be found.`);
};

export const slideOf = (deck: Deck, id: string) => {
  const slide = deck.slides.find((each) => each.id === id);
  if (slide === undefined) {
    throw new RefusedError(`The page (${id}) could not be found.`);
  }
  return slide;
};

interface TextTarget {
  readonly objectId: string;
  readonly cellLocation?: {
    readonly rowIndex: number;
    readonly columnIndex: number;
  };
}

/** The text a text request names, a shape's, a cell's or a slide's notes, to read and write. */
export const textAt = (deck: Deck, target: TextTarget) => {
  const notes = deck.slides.find((slide) => notesId(slide) === target.objectId);
  if (notes !== undefined) {
    return {
      get: () => notes.notes ?? "",
      set: (value: string) => {
        notes.notesMade = notes.notesMade === true || notes.notes === null;
        notes.notes = value;
      },
    };
  }
  const { element } = elementOf(deck, target.objectId);
  const { cellLocation } = target;
  if (cellLocation !== undefined) {
    const row = element.cells?.[cellLocation.rowIndex];
    const column = cellLocation.columnIndex;
    if (row?.[column] === undefined) {
      throw new RefusedError("The cell location is out of bounds.");
    }
    return {
      get: () => row[column] ?? "",
      set: (value: string) => {
        row[column] = value;
      },
    };
  }
  if (element.kind !== "shape") {
    throw new RefusedError(`The object (${element.id}) cannot hold text.`);
  }
  return {
    get: () => element.text ?? "",
    set: (value: string) => {
      element.text = value;
    },
  };
};

type Given<K extends string> = Extract<Request, Record<K, unknown>>[K];
type Reply = Record<string, unknown>;

const inPoints = (
  dimension: { magnitude: number; unit: "EMU" | "PT" } | undefined,
  otherwise: number
) => {
  if (dimension === undefined) {
    return otherwise;
  }
  return dimension.unit === "PT"
    ? dimension.magnitude
    : dimension.magnitude / EMU;
};

export const place = (
  deck: Deck,
  given: {
    readonly elementProperties: Given<"createShape">["elementProperties"];
    readonly objectId?: string;
  },
  kind: Element["kind"]
): Element => {
  const properties = given.elementProperties;
  const factor = properties.transform?.unit === "EMU" ? 1 / EMU : 1;
  const element: Element = {
    height: inPoints(properties.size?.height, 100),
    id: given.objectId ?? newId("g"),
    kind,
    scaleX: 1,
    scaleY: 1,
    width: inPoints(properties.size?.width, 100),
    x: (properties.transform?.translateX ?? 0) * factor,
    y: (properties.transform?.translateY ?? 0) * factor,
  };
  slideOf(deck, properties.pageObjectId).elements.push(element);
  return element;
};

const createSlide = (deck: Deck, given: Given<"createSlide">): Reply => {
  const id = given.objectId ?? newId("g");
  const reference = given.slideLayoutReference;
  deck.slides.splice(given.insertionIndex ?? deck.slides.length, 0, {
    elements: [],
    id,
    layout:
      reference !== undefined && "layoutId" in reference
        ? reference.layoutId
        : "layout_blank",
    notes: null,
  });
  return { createSlide: { objectId: id } };
};

const deleteObject = (deck: Deck, given: Given<"deleteObject">): Reply => {
  const index = deck.slides.findIndex((slide) => slide.id === given.objectId);
  if (index === -1) {
    const { element, slide } = elementOf(deck, given.objectId);
    slide.elements = slide.elements.filter((each) => each !== element);
  } else {
    deck.slides.splice(index, 1);
  }
  return {};
};

const duplicateObject = (
  deck: Deck,
  given: Given<"duplicateObject">
): Reply => {
  const id = newId("g");
  const index = deck.slides.findIndex((slide) => slide.id === given.objectId);
  const slide = deck.slides[index];
  if (slide === undefined) {
    const found = elementOf(deck, given.objectId);
    found.slide.elements.push({ ...structuredClone(found.element), id });
  } else {
    const copy = structuredClone(slide);
    copy.id = id;
    copy.elements = copy.elements.map((each) => ({ ...each, id: newId("g") }));
    deck.slides.splice(index + 1, 0, copy);
  }
  return { duplicateObject: { objectId: id } };
};

const moveSlides = (deck: Deck, given: Given<"updateSlidesPosition">) => {
  const moving = given.slideObjectIds.map((id) => slideOf(deck, id));
  const before = deck.slides
    .slice(0, given.insertionIndex)
    .filter((slide) => !moving.includes(slide)).length;
  deck.slides = deck.slides.filter((slide) => !moving.includes(slide));
  deck.slides.splice(before, 0, ...moving);
  return {};
};

const transform = (
  deck: Deck,
  given: Given<"updatePageElementTransform">
): Reply => {
  const { element } = elementOf(deck, given.objectId);
  const matrix = given.transform;
  const factor = matrix.unit === "PT" ? 1 : 1 / EMU;
  if (given.applyMode === "RELATIVE") {
    // The new matrix times the old one: a scale scales the position too.
    element.x = matrix.scaleX * element.x + matrix.translateX * factor;
    element.y = matrix.scaleY * element.y + matrix.translateY * factor;
    element.scaleX *= matrix.scaleX;
    element.scaleY *= matrix.scaleY;
  } else {
    element.scaleX = matrix.scaleX;
    element.scaleY = matrix.scaleY;
    element.x = matrix.translateX * factor;
    element.y = matrix.translateY * factor;
  }
  return {};
};

const insertText = (deck: Deck, given: Given<"insertText">): Reply => {
  const at = textAt(deck, given);
  const now = at.get();
  const index = given.insertionIndex ?? 0;
  if (given.text === "" || index > now.length) {
    throw new RefusedError(
      "The text must not be empty, and the insertion index must be inside the existing text."
    );
  }
  at.set(now.slice(0, index) + given.text + now.slice(index));
  return {};
};

const deleteText = (deck: Deck, given: Given<"deleteText">): Reply => {
  const at = textAt(deck, given);
  const now = at.get();
  if (now === "") {
    throw new RefusedError(`The object (${given.objectId}) has no text.`);
  }
  const range = given.textRange;
  const start = range.type === "ALL" ? 0 : (range.startIndex ?? 0);
  const end =
    range.type === "FIXED_RANGE" ? (range.endIndex ?? now.length) : now.length;
  at.set(now.slice(0, start) + now.slice(end));
  return {};
};

const styleText = (deck: Deck, given: Given<"updateTextStyle">): Reply => {
  textAt(deck, given);
  const named = given.fields.split(",");
  if (given.fields === "" || named.some((field) => !(field in given.style))) {
    throw new RefusedError("fields must name the style fields given.");
  }
  return {};
};

const escape = (text: string) =>
  text.replaceAll(/[.*+?^${}()|[\]\\]/gu, String.raw`\$&`);

const replaceAll = (deck: Deck, given: Given<"replaceAllText">): Reply => {
  const pattern = new RegExp(
    escape(given.containsText.text),
    given.containsText.matchCase === true ? "gu" : "giu"
  );
  let count = 0;
  const replace = (value: string) =>
    value.replace(pattern, () => {
      count += 1;
      return given.replaceText;
    });
  const slides = deck.slides.filter(
    (slide) => given.pageObjectIds?.includes(slide.id) !== false
  );
  for (const element of slides.flatMap((slide) => slide.elements)) {
    if (element.text !== undefined) {
      element.text = replace(element.text);
    }
    if (element.cells !== undefined) {
      element.cells = element.cells.map((row) => row.map(replace));
    }
  }
  return { replaceAllText: count === 0 ? {} : { occurrencesChanged: count } };
};

/** Apply one request to the deck and answer its reply, as Google does. */
export const applyOne = (deck: Deck, request: Request): Reply => {
  if ("createSlide" in request) {
    return createSlide(deck, request.createSlide);
  }
  if ("createShape" in request) {
    const shape = place(deck, request.createShape, "shape");
    shape.shapeType = request.createShape.shapeType;
    return { createShape: { objectId: shape.id } };
  }
  if ("createImage" in request) {
    return {
      createImage: { objectId: place(deck, request.createImage, "image").id },
    };
  }
  if ("createTable" in request) {
    const given = request.createTable;
    const table = place(deck, given, "table");
    table.cells = Array.from({ length: given.rows }, () =>
      Array.from({ length: given.columns }, () => "")
    );
    return { createTable: { objectId: table.id } };
  }
  if ("deleteObject" in request) {
    return deleteObject(deck, request.deleteObject);
  }
  if ("duplicateObject" in request) {
    return duplicateObject(deck, request.duplicateObject);
  }
  if ("updateSlidesPosition" in request) {
    return moveSlides(deck, request.updateSlidesPosition);
  }
  if ("updatePageElementTransform" in request) {
    return transform(deck, request.updatePageElementTransform);
  }
  if ("insertText" in request) {
    return insertText(deck, request.insertText);
  }
  if ("deleteText" in request) {
    return deleteText(deck, request.deleteText);
  }
  if ("updateTextStyle" in request) {
    return styleText(deck, request.updateTextStyle);
  }
  return replaceAll(deck, request.replaceAllText);
};
