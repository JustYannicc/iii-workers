// The handlers that make, move, copy and delete slides and elements. Each is one batchUpdate;
// the request shapes are Google's:
// https://developers.google.com/workspace/slides/api/reference/rest/v1/presentations/request
import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { given } from "signalbox-connect/service";

import {
  apply,
  changed,
  changeOne,
  createOne,
  fetchPresentation,
} from "./api.ts";
import {
  batchUpdate,
  createImage,
  createPresentation,
  createShape,
  createSlide,
  createTable,
  deleteObject,
  duplicateObject,
  GroupedElement,
  moveSlides,
  ObjectNotFound,
  transformObject,
} from "./contracts.ts";
import { editLink, flatten, placeOf, pt } from "./describe.ts";
import { Presentation } from "./google.ts";
import { service } from "./service.ts";

interface Placement {
  readonly page_id: string;
  readonly x_pt?: number;
  readonly y_pt?: number;
  readonly width_pt?: number;
  readonly height_pt?: number;
}

// https://developers.google.com/workspace/slides/api/reference/rest/v1/presentations/request#pageelementproperties
const elementProperties = (place: Placement) => ({
  pageObjectId: place.page_id,
  ...(place.width_pt === undefined && place.height_pt === undefined
    ? {}
    : {
        size: given({
          height:
            place.height_pt === undefined ? undefined : pt(place.height_pt),
          width: place.width_pt === undefined ? undefined : pt(place.width_pt),
        }),
      }),
  ...(place.x_pt === undefined && place.y_pt === undefined
    ? {}
    : {
        transform: {
          scaleX: 1,
          scaleY: 1,
          translateX: place.x_pt ?? 0,
          translateY: place.y_pt ?? 0,
          unit: "PT",
        },
      }),
});

export const createPresentationLive = implement(
  createPresentation,
  ({ account, title }) =>
    Effect.gen(function* createPresentationHandler() {
      const log = yield* EvlogLogger;
      // https://developers.google.com/workspace/slides/api/reference/rest/v1/presentations/create
      const deck = yield* service
        .send({
          account,
          body: { title },
          method: "POST",
          path: "/v1/presentations",
        })
        .pipe(service.as(Presentation));
      log.set({ "google-slides": { created: deck.presentationId } });
      return {
        edit_link: editLink(deck.presentationId),
        presentation_id: deck.presentationId,
        revision_id: deck.revisionId ?? null,
        slide_ids: (deck.slides ?? []).map((slide) => slide.objectId),
      };
    })
);

export const batchUpdateLive = implement(
  batchUpdate,
  ({ account, presentation_id, required_revision_id, requests }) =>
    apply({
      account,
      presentation_id,
      requests,
      revision: required_revision_id,
    }).pipe(
      Effect.map((answer) => ({
        ...changed(answer),
        replies: answer.replies ?? [],
      }))
    )
);

// https://developers.google.com/workspace/slides/api/reference/rest/v1/presentations/request#layoutreference
const layoutReference = (input: typeof createSlide.input.Type) => {
  if (input.layout_id !== undefined) {
    return { layoutId: input.layout_id };
  }
  return input.layout === undefined
    ? undefined
    : { predefinedLayout: input.layout };
};

export const createSlideLive = implement(createSlide, (input) =>
  createOne(
    input,
    "createSlide",
    given({
      insertionIndex: input.insertion_index,
      objectId: input.object_id,
      slideLayoutReference: layoutReference(input),
    })
  )
);

export const moveSlidesLive = implement(moveSlides, (input) =>
  changeOne(input, {
    updateSlidesPosition: {
      insertionIndex: input.insertion_index,
      slideObjectIds: input.slide_ids,
    },
  })
);

export const deleteObjectLive = implement(deleteObject, (input) =>
  apply({
    account: input.account,
    presentation_id: input.presentation_id,
    requests: [{ deleteObject: { objectId: input.object_id } }],
    revision: input.required_revision_id,
  }).pipe(Effect.map(changed))
);

export const duplicateObjectLive = implement(duplicateObject, (input) =>
  createOne(input, "duplicateObject", { objectId: input.object_id })
);

// Every transform is sent as an absolute one, worked out from the element as it is now and sent
// at the revision it was read at, so what is not given is kept and nobody's change in between is
// overwritten. Google's own relative mode multiplies matrices, which would scale an element's
// position along with its size.
// https://developers.google.com/workspace/slides/api/reference/rest/v1/presentations/request#updatepageelementtransformrequest
export const transformObjectLive = implement(transformObject, (input) =>
  Effect.gen(function* transformObjectHandler() {
    const { account, object_id, presentation_id } = input;
    const deck = yield* fetchPresentation(
      account,
      presentation_id,
      "revisionId,slides.pageElements"
    );
    const top = (deck.slides ?? []).flatMap(
      (slide) => slide.pageElements ?? []
    );
    const element = top.find((each) => each.objectId === object_id);
    if (element === undefined) {
      const group = top.find((each) =>
        flatten(each.elementGroup?.children ?? []).some(
          (member) => member.objectId === object_id
        )
      );
      return yield* group === undefined
        ? new ObjectNotFound({ object_id, presentation_id })
        : new GroupedElement({ group_id: group.objectId, object_id });
    }
    const now = placeOf(element.transform);
    const relative = input.mode === "relative";
    const answer = yield* apply({
      account,
      presentation_id,
      requests: [
        {
          updatePageElementTransform: {
            applyMode: "ABSOLUTE",
            objectId: object_id,
            transform: {
              scaleX: relative
                ? now.scale_x * (input.scale_x ?? 1)
                : (input.scale_x ?? now.scale_x),
              scaleY: relative
                ? now.scale_y * (input.scale_y ?? 1)
                : (input.scale_y ?? now.scale_y),
              shearX: now.shear_x,
              shearY: now.shear_y,
              translateX: relative
                ? now.x_pt + (input.x_pt ?? 0)
                : (input.x_pt ?? now.x_pt),
              translateY: relative
                ? now.y_pt + (input.y_pt ?? 0)
                : (input.y_pt ?? now.y_pt),
              unit: "PT",
            },
          },
        },
      ],
      revision: deck.revisionId,
    });
    return changed(answer);
  })
);

/** One request that puts a new element on a slide. */
export const createElement = (
  kind:
    | "createImage"
    | "createLine"
    | "createShape"
    | "createTable"
    | "createVideo",
  input: Placement & {
    readonly account?: string | undefined;
    readonly object_id?: string;
    readonly presentation_id: string;
  },
  fields: Readonly<Record<string, unknown>>
) =>
  createOne(
    input,
    kind,
    given({
      ...fields,
      elementProperties: elementProperties(input),
      objectId: input.object_id,
    })
  );

export const createImageLive = implement(createImage, (input) =>
  createElement("createImage", input, { url: input.url })
);

export const createShapeLive = implement(createShape, (input) =>
  createElement("createShape", input, { shapeType: input.shape_type })
);

export const createTableLive = implement(createTable, (input) =>
  createElement("createTable", input, {
    columns: input.columns,
    rows: input.rows,
  })
);
