// What a person can do in Google Slides that Google's Slides API does not offer. Each has its
// function already, under the name it will keep, with the input and output it will have once its
// route is built, so a caller's code does not change that day; until then it fails with
// NeedsAnotherRoute, naming the route planned for it.
import { Schema } from "effect";
import { reads, writes } from "google-suite";
import { defineFunction } from "iii-effect";

import {
  account,
  Changed,
  Created,
  Failure,
  Index,
  NeedsAnotherRoute,
  newObjectId,
  ObjectId,
  objectId,
  pageId,
  placement,
  presentationId,
  wholeSize,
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
  };
};

/** The parts of a refusing function that changes something, if it worked. */
const refusingWrite = (spec: Refusal) => ({ ...writes, ...refusal(spec) });
/** The parts of a refusing function that only reads. */
const refusingRead = (spec: Refusal) => ({ ...reads, ...refusal(spec) });

const on = <const F extends Schema.Struct.Fields>(fields: F) =>
  Schema.Struct({ account, presentation_id: presentationId, ...fields });

const optional = Schema.optionalKey;
const Email = Schema.String.check(Schema.isPattern(/^[^@\s]+@[^@\s]+$/u));
const Folder = Schema.String.check(Schema.isPattern(/^[\w-]+$/u)).annotate({
  description: "A Drive folder's id.",
});
const DriveFile = Schema.String.check(Schema.isPattern(/^[\w-]+$/u)).annotate({
  description: "A Drive file's id.",
});
const Seconds = Schema.Finite.check(
  Schema.isBetween({ maximum: 5, minimum: 0 })
).annotate({
  description: "Up to 5 seconds, as the editor's Motion panel allows.",
});
const Fraction = Schema.Finite.check(
  Schema.isBetween({ maximum: 1, minimum: 0 })
);

const Person = Schema.Struct({
  email: Schema.NullOr(Schema.String),
  name: Schema.String,
});

const Reply = Schema.Struct({
  author: Person,
  content: Schema.String,
  created_at: Schema.String,
  id: Schema.String,
});

const Comment = Schema.Struct({
  ...Reply.fields,
  quoted_text: Schema.NullOr(Schema.String),
  replies: Schema.Array(Reply),
  resolved: Schema.Boolean,
});

export const renamePresentation = defineFunction({
  ...refusingWrite({
    capability: "renaming a presentation",
    does: "Changes a presentation's title, which is its name in Drive.",
    id: "google-slides::presentations::rename",
    route: DRIVE,
  }),
  input: on({ title: Schema.String.check(Schema.isMinLength(1)) }),
  output: Schema.Struct({
    presentation_id: Schema.String,
    title: Schema.String,
  }),
});

export const copyPresentation = defineFunction({
  ...refusingWrite({
    capability: "making a copy",
    does: "Copies a presentation into a new one, slides, notes and theme.",
    id: "google-slides::presentations::copy",
    route: DRIVE,
  }),
  input: on({ folder_id: optional(Folder), title: optional(Schema.String) }),
  output: Schema.Struct({
    edit_link: Schema.String,
    presentation_id: Schema.String,
  }),
});

export const trashPresentation = defineFunction({
  ...refusingWrite({
    capability: "moving a presentation to the bin",
    does: "Moves a presentation to the bin in Drive, or out of it again.",
    id: "google-slides::presentations::trash",
    route: DRIVE,
  }),
  input: on({
    restore: optional(
      Schema.Boolean.annotate({ description: "true takes it out of the bin." })
    ),
  }),
  output: Schema.Struct({
    presentation_id: Schema.String,
    trashed: Schema.Boolean,
  }),
});

export const sharePresentation = defineFunction({
  ...refusingWrite({
    capability: "sharing",
    does: "Shares a presentation with a person, group, domain or anyone with the link, as viewer, commenter or editor.",
    id: "google-slides::presentations::share",
    route: DRIVE,
  }),
  input: on({
    domain: optional(Schema.String),
    email: optional(Email),
    message: optional(Schema.String),
    notify: optional(Schema.Boolean),
    role: Schema.Literals(["viewer", "commenter", "editor"]),
    type: Schema.Literals(["user", "group", "domain", "anyone"]),
  }).check(
    Schema.makeFilter((input) => {
      const person = input.type === "user" || input.type === "group";
      if (person !== (input.email !== undefined)) {
        return "email goes with a user or group, and only with them";
      }
      return (input.type === "domain") === (input.domain !== undefined)
        ? true
        : "domain goes with type domain, and only with it";
    })
  ),
  output: Schema.Struct({ permission_id: Schema.String }),
});

export const exportPresentation = defineFunction({
  ...refusingRead({
    capability: "downloading a presentation as a file",
    does: "Downloads a presentation as PPTX, PDF, ODP or plain text. A slide as a picture is google-slides::pages::thumbnail.",
    id: "google-slides::presentations::export",
    route: `${DRIVE} (files.export), once connect carries bytes in answers`,
  }),
  input: on({ format: Schema.Literals(["pptx", "pdf", "odp", "txt"]) }),
  output: Schema.Struct({
    base64: Schema.String,
    content_type: Schema.String,
    file_name: Schema.String,
  }),
});

export const presentationHistory = defineFunction({
  ...refusingRead({
    capability: "version history",
    does: "Lists a presentation's earlier versions: when, and by whom. Names given to versions in the editor are not in Drive's list.",
    id: "google-slides::presentations::history",
    route: DRIVE,
  }),
  input: on({}),
  output: Schema.Struct({
    versions: Schema.Array(
      Schema.Struct({
        by: Schema.NullOr(Person),
        id: Schema.String,
        modified_at: Schema.String,
      })
    ),
  }),
});

export const restoreVersion = defineFunction({
  ...refusingWrite({
    capability: "restoring an earlier version",
    does: "Makes an earlier version of a presentation the current one again.",
    id: "google-slides::presentations::restore-version",
    route: BROWSER,
  }),
  input: on({
    modified_at: Schema.String.annotate({
      description:
        "When the version was saved, as google-slides::presentations::history gives it; the editor's version list is matched by time, as it shows no ids.",
    }),
  }),
  output: Changed,
});

export const publishPresentation = defineFunction({
  ...refusingWrite({
    capability: "publishing to the web",
    does: "Publishes a presentation to the web, with how it plays, or stops publishing it.",
    id: "google-slides::presentations::publish",
    route: DRIVE,
  }),
  input: on({
    advance_seconds: optional(
      Schema.Literals([1, 2, 3, 5, 10, 15, 30, 60]).annotate({
        description: "How long each slide shows; 3 unless given.",
      })
    ),
    loop: optional(Schema.Boolean),
    published: Schema.Boolean,
    start_on_load: optional(Schema.Boolean),
  }),
  output: Schema.Struct({
    link: Schema.NullOr(Schema.String),
    published: Schema.Boolean,
  }),
});

export const listComments = defineFunction({
  ...refusingRead({
    capability: "reading comments",
    does: "Lists the comments on a presentation with their replies, the text they are on, and whether they are resolved.",
    id: "google-slides::comments::list",
    route: DRIVE,
  }),
  input: on({ include_resolved: optional(Schema.Boolean) }),
  output: Schema.Struct({ comments: Schema.Array(Comment) }),
});

export const createComment = defineFunction({
  ...refusingWrite({
    capability: "commenting",
    does: "Adds a comment to a presentation as a whole, or a reply to one. Drive cannot place a comment on a slide or an element; the editor does not show such anchors.",
    id: "google-slides::comments::create",
    route: DRIVE,
  }),
  input: on({
    reply_to: optional(
      Schema.String.annotate({ description: "A comment's id: reply to it." })
    ),
    text: Schema.String.check(Schema.isMinLength(1)),
  }),
  output: Schema.Struct({ id: Schema.String }),
});

export const resolveComment = defineFunction({
  ...refusingWrite({
    capability: "resolving or reopening a comment",
    does: "Resolves a comment, or reopens it, with an optional reply.",
    id: "google-slides::comments::resolve",
    route: DRIVE,
  }),
  input: on({
    comment_id: Schema.String,
    reply: optional(Schema.String),
    resolved: Schema.Boolean,
  }),
  output: Schema.Struct({ id: Schema.String, resolved: Schema.Boolean }),
});

export const importSlides = defineFunction({
  ...refusingWrite({
    capability: "importing slides from another presentation",
    does: "Copies slides from another presentation into this one, keeping their theme or taking this one's.",
    id: "google-slides::slides::import",
    route: BROWSER,
  }),
  input: on({
    from_presentation_id: presentationId,
    insertion_index: optional(Index),
    keep_theme: optional(Schema.Boolean),
    slide_ids: optional(
      Schema.Array(ObjectId).annotate({
        description: "Every slide unless given.",
      })
    ),
  }),
  output: Schema.Struct({
    presentation_id: Schema.String,
    slide_ids: Schema.Array(Schema.String),
  }),
});

export const setLayout = defineFunction({
  ...refusingWrite({
    capability: "changing the layout of an existing slide",
    does: "Applies another of the deck's layouts to a slide that already exists.",
    id: "google-slides::slides::set-layout",
    route: BROWSER,
  }),
  input: on({
    layout_id: ObjectId.annotate({
      description:
        "One of the deck's layouts, from google-slides::presentations::get.",
    }),
    slide_id: objectId,
  }),
  output: Changed,
});

export const setTransition = defineFunction({
  ...refusingWrite({
    capability: "slide transitions",
    does: "Sets how a slide, or every slide, comes in when presenting.",
    id: "google-slides::slides::transition",
    route: BROWSER,
  }),
  input: on({
    duration_seconds: optional(Seconds),
    slide_id: optional(
      ObjectId.annotate({ description: "Every slide unless given." })
    ),
    type: Schema.Literals([
      "none",
      "dissolve",
      "fade",
      "slide_from_right",
      "slide_from_left",
      "slide_from_top",
      "slide_from_bottom",
      "flip",
      "cube",
      "gallery",
    ]),
  }),
  output: Changed,
});

export const animateObject = defineFunction({
  ...refusingWrite({
    capability: "animations",
    does: "Adds an animation to an element when presenting.",
    id: "google-slides::objects::animate",
    route: BROWSER,
  }),
  input: on({
    by_paragraph: optional(Schema.Boolean),
    duration_seconds: optional(Seconds),
    effect: Schema.Literals([
      "appear",
      "disappear",
      "fade_in",
      "fade_out",
      "fly_in_from_left",
      "fly_in_from_right",
      "fly_in_from_top",
      "fly_in_from_bottom",
      "fly_out_to_left",
      "fly_out_to_right",
      "fly_out_to_top",
      "fly_out_to_bottom",
      "zoom_in",
      "zoom_out",
      "spin",
    ]),
    object_id: objectId,
    start: optional(
      Schema.Literals(["on_click", "after_previous", "with_previous"])
    ),
  }),
  output: Changed,
});

export const setTheme = defineFunction({
  ...refusingWrite({
    capability: "changing the theme",
    does: "Applies one of Google's themes, or another presentation's theme, to the deck.",
    id: "google-slides::presentations::set-theme",
    route: BROWSER,
  }),
  input: on({
    from_presentation_id: optional(presentationId),
    theme: optional(
      Schema.String.annotate({
        description: "One of Google's themes, by name, such as Simple Light.",
      })
    ),
  }).check(
    Schema.makeFilter((input) =>
      (input.theme === undefined) === (input.from_presentation_id === undefined)
        ? "give theme or from_presentation_id"
        : true
    )
  ),
  output: Changed,
});

export const createWordArt = defineFunction({
  ...refusingWrite({
    capability: "word art",
    does: "Puts word art on a slide.",
    id: "google-slides::word-art::create",
    route: BROWSER,
  }),
  input: on({
    page_id: pageId,
    text: Schema.String.check(Schema.isMinLength(1)),
    ...placement,
  }).check(wholeSize),
  output: Created,
});

export const cropImage = defineFunction({
  ...refusingWrite({
    capability: "cropping an image",
    does: "Crops an image on a slide by a share of each side.",
    id: "google-slides::images::crop",
    route: BROWSER,
  }),
  input: on({
    bottom: optional(Fraction),
    left: optional(Fraction),
    object_id: objectId,
    right: optional(Fraction),
    top: optional(Fraction),
  }).check(
    Schema.makeFilter((input) => {
      const { bottom = 0, left = 0, right = 0, top = 0 } = input;
      if (left + right >= 1 || top + bottom >= 1) {
        return "what is cropped from opposite sides must leave some image";
      }
      return [input.left, input.right, input.top, input.bottom].some(
        (side) => side !== undefined
      )
        ? true
        : "give at least one side";
    })
  ),
  output: Changed,
});

export const uploadImage = defineFunction({
  ...refusingWrite({
    capability: "inserting an image from Drive or from a file",
    does: "Puts an image from the person's Drive, or uploaded as bytes, on a slide.",
    id: "google-slides::images::upload",
    route: `${DRIVE}: bytes are uploaded to Drive, then inserted by link; a file already in Drive needs this worker to ask for drive.readonly (a restricted scope), as drive.file reaches only files the app made`,
  }),
  input: on({
    object_id: newObjectId,
    page_id: pageId,
    source: Schema.Union([
      Schema.Struct({ drive_file_id: DriveFile }),
      Schema.Struct({
        base64: Schema.String,
        content_type: Schema.Literals(["image/png", "image/jpeg", "image/gif"]),
      }),
    ]),
    ...placement,
  }).check(wholeSize),
  output: Created,
});

export const createVideoFromDrive = defineFunction({
  ...refusingWrite({
    capability: "inserting a video from Drive",
    does: "Puts a video from the person's Drive on a slide.",
    id: "google-slides::videos::create-from-drive",
    route: SCOPE(
      "drive.readonly (a restricted scope: drive.file reaches only files the app made or a person picked)"
    ),
  }),
  input: on({
    drive_file_id: DriveFile,
    object_id: newObjectId,
    page_id: pageId,
    ...placement,
  }).check(wholeSize),
  output: Created,
});

export const createChart = defineFunction({
  ...refusingWrite({
    capability: "inserting a chart from Google Sheets",
    does: "Puts a chart from a Google Sheet on a slide, linked so it can be refreshed, or as a picture.",
    id: "google-slides::charts::create",
    route: SCOPE("spreadsheets.readonly"),
  }),
  input: on({
    chart_id: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    linked: optional(Schema.Boolean),
    object_id: newObjectId,
    page_id: pageId,
    spreadsheet_id: Schema.String.check(Schema.isPattern(/^[\w-]+$/u)),
    ...placement,
  }).check(wholeSize),
  output: Created,
});

/** Every function that waits for another route, for the worker to serve. */
export const ROUTES = [
  renamePresentation,
  copyPresentation,
  trashPresentation,
  sharePresentation,
  exportPresentation,
  presentationHistory,
  restoreVersion,
  publishPresentation,
  listComments,
  createComment,
  resolveComment,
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
