// What a person can do in Google Slides that Google's Slides API does not offer. Each stands under
// the name it will keep and fails with NeedsAnotherRoute, naming the route that will do it, so
// the gap is visible to an agent instead of silent.
import { Schema } from "effect";
import { reads, writes } from "google-suite";
import { defineFunction } from "iii-effect";

import {
  account,
  Failure,
  NeedsAnotherRoute,
  ObjectId,
  objectId,
  pageId,
  presentationId,
} from "./shared.ts";

/** iii's browser worker driving Google's own Slides editor, signed in as the account. */
export const BROWSER =
  "iii's browser worker on Google's own Slides editor, once the account is signed in in the browser worker's profile";
/** The Google Drive API, through the google-drive worker. */
export const DRIVE = "the Google Drive API, through the google-drive worker";
/** The Slides API itself, once this worker asks for one more scope. */
export const SCOPE = (scope: string) =>
  `the Slides API itself, once this worker also asks for ${scope} (every account then signs in again)`;

/** The capability and route of each refusing function, by its id, for its handler. */
export const PLANNED = new Map<string, { capability: string; route: string }>();

interface Refusal {
  readonly id: string;
  readonly does: string;
  readonly capability: string;
  readonly route: string;
}

const refusal = (spec: Refusal) => {
  PLANNED.set(spec.id, { capability: spec.capability, route: spec.route });
  return {
    description: `${spec.does} Google's Slides API does not offer this: it fails with NeedsAnotherRoute until the planned route, ${spec.route}, is built.`,
    error: Schema.Union([Failure, NeedsAnotherRoute]),
    id: spec.id,
    output: Schema.Struct({ done: Schema.Boolean }),
  };
};

/** The parts of a refusing function that changes something, if it worked. */
const refusingWrite = (spec: Refusal) => ({ ...writes, ...refusal(spec) });
/** The parts of a refusing function that only reads. */
const refusingRead = (spec: Refusal) => ({ ...reads, ...refusal(spec) });

const on = <const F extends Schema.Struct.Fields>(fields: F) =>
  Schema.Struct({ account, presentation_id: presentationId, ...fields });

const optional = Schema.optionalKey;

export const renamePresentation = defineFunction({
  ...refusingWrite({
    capability: "renaming a presentation",
    does: "Changes a presentation's title, which is its name in Drive.",
    id: "google-slides::presentations::rename",
    route: DRIVE,
  }),
  input: on({ title: Schema.String }),
});

export const copyPresentation = defineFunction({
  ...refusingWrite({
    capability: "making a copy",
    does: "Copies a presentation into a new one.",
    id: "google-slides::presentations::copy",
    route: DRIVE,
  }),
  input: on({ title: optional(Schema.String) }),
});

export const trashPresentation = defineFunction({
  ...refusingWrite({
    capability: "moving a presentation to the bin",
    does: "Moves a presentation to the bin in Drive.",
    id: "google-slides::presentations::trash",
    route: DRIVE,
  }),
  input: on({}),
});

export const sharePresentation = defineFunction({
  ...refusingWrite({
    capability: "sharing",
    does: "Shares a presentation with a person or group as viewer, commenter or editor.",
    id: "google-slides::presentations::share",
    route: DRIVE,
  }),
  input: on({
    email: Schema.String,
    role: Schema.Literals(["viewer", "commenter", "editor"]),
  }),
});

export const exportPresentation = defineFunction({
  ...refusingRead({
    capability: "downloading a presentation as a file",
    does: "Downloads a presentation as PPTX, PDF, plain text, or a slide as PNG, JPEG or SVG.",
    id: "google-slides::presentations::export",
    route: `${DRIVE} (files.export), once connect carries bytes in answers`,
  }),
  input: on({
    format: Schema.Literals([
      "pptx",
      "pdf",
      "txt",
      "png",
      "jpeg",
      "svg",
      "odp",
    ]),
  }),
});

export const presentationHistory = defineFunction({
  ...refusingRead({
    capability: "version history",
    does: "Lists a presentation's earlier versions.",
    id: "google-slides::presentations::history",
    route: DRIVE,
  }),
  input: on({}),
});

export const publishPresentation = defineFunction({
  ...refusingWrite({
    capability: "publishing to the web",
    does: "Publishes a presentation to the web, or stops publishing it.",
    id: "google-slides::presentations::publish",
    route: DRIVE,
  }),
  input: on({ published: Schema.Boolean }),
});

export const listComments = defineFunction({
  ...refusingRead({
    capability: "reading comments",
    does: "Lists the comments and replies on a presentation.",
    id: "google-slides::comments::list",
    route: DRIVE,
  }),
  input: on({}),
});

export const createComment = defineFunction({
  ...refusingWrite({
    capability: "commenting",
    does: "Adds a comment to a presentation, or a reply to one.",
    id: "google-slides::comments::create",
    route: DRIVE,
  }),
  input: on({ reply_to: optional(Schema.String), text: Schema.String }),
});

export const importSlides = defineFunction({
  ...refusingWrite({
    capability: "importing slides from another presentation",
    does: "Copies slides from another presentation into this one.",
    id: "google-slides::slides::import",
    route: BROWSER,
  }),
  input: on({
    from_presentation_id: presentationId,
    slide_ids: optional(Schema.Array(ObjectId)),
  }),
});

export const setLayout = defineFunction({
  ...refusingWrite({
    capability: "changing the layout of an existing slide",
    does: "Applies another layout to a slide that already exists.",
    id: "google-slides::slides::set-layout",
    route: BROWSER,
  }),
  input: on({ layout_id: ObjectId, slide_id: objectId }),
});

export const setTransition = defineFunction({
  ...refusingWrite({
    capability: "slide transitions",
    does: "Sets how a slide, or every slide, comes in when presenting.",
    id: "google-slides::slides::transition",
    route: BROWSER,
  }),
  input: on({
    duration_seconds: optional(Schema.Finite),
    slide_id: optional(ObjectId),
    type: Schema.String,
  }),
});

export const animateObject = defineFunction({
  ...refusingWrite({
    capability: "animations",
    does: "Animates an element when presenting.",
    id: "google-slides::objects::animate",
    route: BROWSER,
  }),
  input: on({ effect: Schema.String, object_id: objectId }),
});

export const setTheme = defineFunction({
  ...refusingWrite({
    capability: "changing the theme",
    does: "Applies a theme, or another presentation's theme, to the deck.",
    id: "google-slides::presentations::set-theme",
    route: BROWSER,
  }),
  input: on({ theme: Schema.String }),
});

export const createWordArt = defineFunction({
  ...refusingWrite({
    capability: "word art",
    does: "Puts word art on a slide.",
    id: "google-slides::word-art::create",
    route: BROWSER,
  }),
  input: on({ page_id: pageId, text: Schema.String }),
});

export const cropImage = defineFunction({
  ...refusingWrite({
    capability: "cropping an image",
    does: "Crops an image on a slide.",
    id: "google-slides::images::crop",
    route: BROWSER,
  }),
  input: on({
    bottom: optional(Schema.Finite),
    left: optional(Schema.Finite),
    object_id: objectId,
    right: optional(Schema.Finite),
    top: optional(Schema.Finite),
  }),
});

export const uploadImage = defineFunction({
  ...refusingWrite({
    capability: "inserting an image from Drive or from a file",
    does: "Puts an image from the person's Drive, or uploaded bytes, on a slide.",
    id: "google-slides::images::upload",
    route: `${DRIVE}: put the file in Drive, then insert it by link, once connect carries bytes in requests and the worker asks for drive.file`,
  }),
  input: on({ drive_file_id: optional(Schema.String), page_id: pageId }),
});

export const createVideoFromDrive = defineFunction({
  ...refusingWrite({
    capability: "inserting a video from Drive",
    does: "Puts a video from the person's Drive on a slide.",
    id: "google-slides::videos::create-from-drive",
    route: SCOPE("drive.file"),
  }),
  input: on({ drive_file_id: Schema.String, page_id: pageId }),
});

export const createChart = defineFunction({
  ...refusingWrite({
    capability: "inserting a chart from Google Sheets",
    does: "Puts a chart from a Google Sheet on a slide, linked or as a picture.",
    id: "google-slides::charts::create",
    route: SCOPE("spreadsheets.readonly"),
  }),
  input: on({
    chart_id: Schema.Int,
    linked: optional(Schema.Boolean),
    page_id: pageId,
    spreadsheet_id: Schema.String,
  }),
});

/** Every function that waits for another route, for the worker to serve. */
export const ROUTES = [
  renamePresentation,
  copyPresentation,
  trashPresentation,
  sharePresentation,
  exportPresentation,
  presentationHistory,
  publishPresentation,
  listComments,
  createComment,
  importSlides,
  setLayout,
  setTransition,
  animateObject,
  setTheme,
  createWordArt,
  cropImage,
  uploadImage,
  createVideoFromDrive,
  createChart,
] as const;
