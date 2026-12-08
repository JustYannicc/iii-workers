// The handlers for skipping, backgrounds, grouping, alt text, stacking order, bullets, alignment,
// lines and YouTube videos. Each is one batchUpdate request, in Google's shape:
// https://developers.google.com/workspace/slides/api/reference/rest/v1/presentations/request
import { implement } from "iii-effect";
import { given } from "signalbox-connect/service";

import { changeOne, createOne } from "./api.ts";
import {
  alignText,
  createLine,
  createVideo,
  groupObjects,
  orderObjects,
  setAltText,
  setBackground,
  setBullets,
  skipSlide,
  ungroupObjects,
} from "./contracts.ts";
import { createElement } from "./editing.ts";
import { cellLocation, rangeOf, rgbOf } from "./text.ts";

export const skipSlideLive = implement(skipSlide, (input) =>
  changeOne(input, {
    updateSlideProperties: {
      fields: "isSkipped",
      objectId: input.slide_id,
      slideProperties: { isSkipped: input.skipped },
    },
  })
);

export const setBackgroundLive = implement(setBackground, (input) =>
  changeOne(input, {
    updatePageProperties: {
      fields: "pageBackgroundFill.solidFill.color",
      objectId: input.slide_id,
      pageProperties: {
        pageBackgroundFill: {
          solidFill: { color: { rgbColor: rgbOf(input.color) } },
        },
      },
    },
  })
);

export const groupObjectsLive = implement(groupObjects, (input) =>
  createOne(
    input,
    "groupObjects",
    given({
      childrenObjectIds: input.object_ids,
      groupObjectId: input.object_id,
    })
  )
);

export const ungroupObjectsLive = implement(ungroupObjects, (input) =>
  changeOne(input, { ungroupObjects: { objectIds: input.group_ids } })
);

export const setAltTextLive = implement(setAltText, (input) =>
  changeOne(input, {
    updatePageElementAltText: given({
      description: input.description,
      objectId: input.object_id,
      title: input.title,
    }),
  })
);

const ORDER = {
  back: "SEND_TO_BACK",
  backward: "SEND_BACKWARD",
  forward: "BRING_FORWARD",
  front: "BRING_TO_FRONT",
} as const;

export const orderObjectsLive = implement(orderObjects, (input) =>
  changeOne(input, {
    updatePageElementsZOrder: {
      operation: ORDER[input.operation],
      pageElementObjectIds: input.object_ids,
    },
  })
);

export const setBulletsLive = implement(setBullets, (input) => {
  const target = {
    ...cellLocation(input.cell),
    objectId: input.object_id,
    textRange: rangeOf(input),
  };
  return changeOne(
    input,
    input.preset === "none"
      ? { deleteParagraphBullets: target }
      : { createParagraphBullets: { ...target, bulletPreset: input.preset } }
  );
});

export const alignTextLive = implement(alignText, (input) =>
  changeOne(input, {
    updateParagraphStyle: {
      ...cellLocation(input.cell),
      fields: "alignment",
      objectId: input.object_id,
      style: { alignment: input.alignment.toUpperCase() },
      textRange: rangeOf(input),
    },
  })
);

export const createLineLive = implement(createLine, (input) =>
  createElement("createLine", input, {
    category: (input.category ?? "straight").toUpperCase(),
  })
);

export const createVideoLive = implement(createVideo, (input) =>
  createElement("createVideo", input, {
    id: input.youtube_id,
    source: "YOUTUBE",
  })
);
