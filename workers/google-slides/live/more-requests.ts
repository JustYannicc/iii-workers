/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// The fake's batchUpdate requests for skipping, backgrounds, grouping, alt text, stacking order,
// bullets, alignment, lines and videos, as Google documents them, and what each does to the deck.
// https://developers.google.com/workspace/slides/api/reference/rest/v1/presentations/request
import { Schema } from "effect";

import {
  elementOf,
  newId,
  place,
  RefusedError,
  slideOf,
  textAt,
} from "./deck.ts";
import type { Deck } from "./deck.ts";
import { CellLocation, ElementProperties, Range } from "./google-requests.ts";

const objectId = Schema.optionalKey(Schema.String);
const Paragraphs = {
  cellLocation: CellLocation,
  objectId: Schema.String,
  textRange: Range,
};

export const MoreRequest = Schema.Union([
  Schema.Struct({
    updateSlideProperties: Schema.Struct({
      fields: Schema.Literal("isSkipped"),
      objectId: Schema.String,
      slideProperties: Schema.Struct({ isSkipped: Schema.Boolean }),
    }),
  }),
  Schema.Struct({
    updatePageProperties: Schema.Struct({
      fields: Schema.Literal("pageBackgroundFill.solidFill.color"),
      objectId: Schema.String,
      pageProperties: Schema.Struct({
        pageBackgroundFill: Schema.Struct({
          solidFill: Schema.Struct({
            color: Schema.Struct({
              rgbColor: Schema.Record(Schema.String, Schema.Finite),
            }),
          }),
        }),
      }),
    }),
  }),
  Schema.Struct({
    groupObjects: Schema.Struct({
      childrenObjectIds: Schema.Array(Schema.String),
      groupObjectId: objectId,
    }),
  }),
  Schema.Struct({
    ungroupObjects: Schema.Struct({ objectIds: Schema.Array(Schema.String) }),
  }),
  Schema.Struct({
    updatePageElementAltText: Schema.Struct({
      description: Schema.optionalKey(Schema.String),
      objectId: Schema.String,
      title: Schema.optionalKey(Schema.String),
    }),
  }),
  Schema.Struct({
    updatePageElementsZOrder: Schema.Struct({
      operation: Schema.Literals([
        "BRING_TO_FRONT",
        "BRING_FORWARD",
        "SEND_BACKWARD",
        "SEND_TO_BACK",
      ]),
      pageElementObjectIds: Schema.Array(Schema.String),
    }),
  }),
  Schema.Struct({
    createParagraphBullets: Schema.Struct({
      ...Paragraphs,
      bulletPreset: Schema.String,
    }),
  }),
  Schema.Struct({ deleteParagraphBullets: Schema.Struct(Paragraphs) }),
  Schema.Struct({
    updateParagraphStyle: Schema.Struct({
      ...Paragraphs,
      fields: Schema.Literal("alignment"),
      style: Schema.Struct({
        alignment: Schema.Literals(["START", "CENTER", "END", "JUSTIFIED"]),
      }),
    }),
  }),
  Schema.Struct({
    createLine: Schema.Struct({
      category: Schema.Literals(["STRAIGHT", "BENT", "CURVED"]),
      elementProperties: ElementProperties,
      objectId,
    }),
  }),
  Schema.Struct({
    createVideo: Schema.Struct({
      elementProperties: ElementProperties,
      id: Schema.String,
      objectId,
      source: Schema.Literals(["YOUTUBE", "DRIVE"]),
    }),
  }),
]);
export type MoreRequest = typeof MoreRequest.Type;

type Reply = Record<string, unknown>;

/** An element that is not inside a group: Google refuses to group or reorder a member. */
const ungrouped = (deck: Deck, id: string) => {
  const found = elementOf(deck, id);
  if (!found.slide.elements.includes(found.element)) {
    throw new RefusedError(`The object (${id}) must not be grouped.`);
  }
  return found;
};

const group = (deck: Deck, ids: readonly string[], groupId?: string): Reply => {
  const found = ids.map((id) => ungrouped(deck, id));
  const [first] = found;
  if (
    first === undefined ||
    found.length < 2 ||
    found.some(
      (each) =>
        each.slide !== first.slide ||
        ["table", "video"].includes(each.element.kind) ||
        each.element.placeholder !== undefined
    )
  ) {
    throw new RefusedError(
      "Groups need two or more elements of one page, none a table, video or placeholder."
    );
  }
  const members = found.map((each) => each.element);
  const id = groupId ?? newId("g");
  first.slide.elements = [
    ...first.slide.elements.filter((each) => !members.includes(each)),
    { ...first.element, children: members, id, kind: "group" },
  ];
  return { groupObjects: { objectId: id } };
};

const ungroup = (deck: Deck, ids: readonly string[]): Reply => {
  for (const id of ids) {
    const { element, slide } = elementOf(deck, id);
    if (element.kind !== "group") {
      throw new RefusedError(`The object (${id}) is not a group.`);
    }
    slide.elements = slide.elements.flatMap((each) =>
      each === element ? (element.children ?? []) : [each]
    );
  }
  return {};
};

const ORDER = {
  BRING_FORWARD: 1,
  BRING_TO_FRONT: Number.POSITIVE_INFINITY,
  SEND_BACKWARD: -1,
  SEND_TO_BACK: Number.NEGATIVE_INFINITY,
} as const;

const reorder = (
  deck: Deck,
  ids: readonly string[],
  operation: keyof typeof ORDER
): Reply => {
  for (const id of ids) {
    const { element, slide } = ungrouped(deck, id);
    const from = slide.elements.indexOf(element);
    const to = Math.min(
      Math.max(from + ORDER[operation], 0),
      slide.elements.length - 1
    );
    slide.elements.splice(from, 1);
    slide.elements.splice(to, 0, element);
  }
  return {};
};

/** Apply one of the requests above and answer its reply, as Google does. */
// oxlint-disable-next-line complexity -- one branch per request kind, as Google's Request union
export const applyMore = (deck: Deck, request: MoreRequest): Reply => {
  if ("updateSlideProperties" in request) {
    const given = request.updateSlideProperties;
    slideOf(deck, given.objectId).skipped = given.slideProperties.isSkipped;
    return {};
  }
  if ("updatePageProperties" in request) {
    const given = request.updatePageProperties;
    slideOf(deck, given.objectId).background = {
      ...given.pageProperties.pageBackgroundFill.solidFill.color.rgbColor,
    };
    return {};
  }
  if ("groupObjects" in request) {
    const given = request.groupObjects;
    return group(deck, given.childrenObjectIds, given.groupObjectId);
  }
  if ("ungroupObjects" in request) {
    return ungroup(deck, request.ungroupObjects.objectIds);
  }
  if ("updatePageElementAltText" in request) {
    const given = request.updatePageElementAltText;
    Object.assign(elementOf(deck, given.objectId).element, {
      ...(given.title === undefined ? {} : { title: given.title }),
      ...(given.description === undefined
        ? {}
        : { description: given.description }),
    });
    return {};
  }
  if ("updatePageElementsZOrder" in request) {
    const given = request.updatePageElementsZOrder;
    return reorder(deck, given.pageElementObjectIds, given.operation);
  }
  if ("createParagraphBullets" in request) {
    const given = request.createParagraphBullets;
    textAt(deck, given);
    elementOf(deck, given.objectId).element.bullets = given.bulletPreset;
    return {};
  }
  if ("deleteParagraphBullets" in request) {
    const given = request.deleteParagraphBullets;
    textAt(deck, given);
    delete elementOf(deck, given.objectId).element.bullets;
    return {};
  }
  if ("updateParagraphStyle" in request) {
    const given = request.updateParagraphStyle;
    textAt(deck, given);
    elementOf(deck, given.objectId).element.alignment = given.style.alignment;
    return {};
  }
  if ("createLine" in request) {
    const line = place(deck, request.createLine, "line");
    line.category = request.createLine.category;
    return { createLine: { objectId: line.id } };
  }
  const given = request.createVideo;
  if (given.source === "DRIVE") {
    throw new RefusedError("A Drive video needs a Drive scope.");
  }
  const video = place(deck, given, "video");
  video.videoId = given.id;
  return { createVideo: { objectId: video.id } };
};
