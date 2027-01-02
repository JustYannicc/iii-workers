// A presentation as a file in Drive: renaming, copying, the bin, sharing and downloading. Google's
// Slides API has none of these, Google Drive's has them, so each calls the google-drive worker's
// function after checking the file is a Google Slides presentation.
import { blanked } from "connect/service-contract";
import { Schema } from "effect";
import { ReadFailure } from "google-drive/contracts";
import { reads } from "google-suite";
import { change, refused, IN_TRASH } from "google-suite/asking";
import { withWhom } from "google-suite/words";
import { defineFunction } from "iii-effect/contract";
import {
  approvalLine,
  cut,
  exact,
  line,
  nothing,
  own,
} from "person-approval/line";

import {
  account,
  Failure,
  NeedsAnotherRoute,
  presentationId,
} from "./shared.ts";

const on = <const F extends Schema.Struct.Fields>(fields: F) =>
  Schema.Struct({ account, presentation_id: presentationId, ...fields });

const optional = Schema.optionalKey;
const Title = Schema.String.check(Schema.isMinLength(1));
const Email = Schema.String.check(Schema.isPattern(/^[^@\s]+@[^@\s]+$/u));
const Folder = Schema.String.check(Schema.isPattern(/^[\w-]+$/u)).annotate({
  description: "A Drive folder's id.",
});

export const renamePresentation = change({
  title: "Rename a presentation",
  description:
    "Changes a presentation's title, which is its name in Drive, and answers the one it had in before, through the google-drive worker.",
  error: Failure,
  id: "google-slides::presentations::rename",
  input: on({ title: Title }),
  output: Schema.Struct({
    before: Schema.Struct({ title: Schema.String }),
    presentation_id: Schema.String,
    title: Schema.String,
  }),
});

export const copyPresentation = change({
  title: "Copy a presentation",
  description:
    "Copies a presentation, slides, notes and theme, into a new one, through the google-drive worker.",
  error: Failure,
  id: "google-slides::presentations::copy",
  input: on({
    folder_id: optional(
      Folder.annotate({
        description:
          "A Drive folder; the original's unless given. A shared folder is refused, since everyone in it would get the copy: name one that is not, or root for My Drive.",
      })
    ),
    title: optional(
      Title.annotate({ description: 'Google\'s "Copy of …" unless given.' })
    ),
  }),
  output: Schema.Struct({
    edit_link: Schema.String,
    presentation_id: Schema.String,
  }),
});

export const trashPresentation = change({
  title: "Put a presentation in the trash",
  description:
    "Moves a presentation to the bin in Drive, or out of it again, through the google-drive worker. Drive keeps it there for 30 days; where others have it too, it is published to the web, the account may not take it out again, or Drive does not say, it is refused, naming google-drive::files::update-any, which asks the person.",
  error: Failure,
  id: "google-slides::presentations::trash",
  input: on({
    restore: optional(
      Schema.Boolean.annotate({ description: "true takes it out of the bin." })
    ),
  }),
  keeps: IN_TRASH,
  output: Schema.Struct({
    presentation_id: Schema.String,
    restorable_until: Schema.NullOr(Schema.String).annotate({
      description: "Until when it can be taken out of the bin again.",
    }),
    trashed: Schema.Boolean,
  }),
});

export const {
  contract: sharePresentation,
  describe: describeSharePresentation,
} = refused({
  title: "Share a presentation (not offered)",
  description:
    "Shares a presentation with a person, group, domain or anyone with the link, as viewer, commenter or editor. Not done here: google-drive::permissions::create does it, so that the person is asked in one place. Fails with NeedsAnotherRoute, naming it.",
  error: Schema.Union([Failure, NeedsAnotherRoute]),
  id: "google-slides::presentations::share",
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
  line: (input) =>
    approvalLine(
      line`Share the Google Slides with the id ${exact(input.presentation_id)} with ${withWhom(input)} (${own(input.type)}) as ${own(input.role)}${input.notify === false ? line`, without an email` : nothing}${input.message === undefined ? nothing : line`, saying ${cut(input.message)}`}`,
      { account: input.account }
    ),
  onBehalf: "sends",
  output: Schema.Struct({ permission_id: Schema.String }),
  refuses: "google-drive::permissions::create does it and asks the person.",
});

export const exportPresentation = defineFunction({
  title: "Download a presentation",
  ...reads,
  description:
    "Downloads a presentation as PowerPoint (pptx), PDF or plain text (txt), base64-encoded, through the google-drive worker; larger than connect passes on is AnswerTooLarge, text longer than 2,000,000 characters is refused. ODP fails with NeedsAnotherRoute: google-drive does not export it yet. A slide as a picture is google-slides::pages::thumbnail.",
  error: Schema.Union([ReadFailure, NeedsAnotherRoute]),
  id: "google-slides::presentations::export",
  input: on({ format: Schema.Literals(["pptx", "pdf", "odp", "txt"]) }),
  output: Schema.Struct({
    base64: Schema.String,
    blanked,
    left_out: Schema.optionalKey(
      Schema.String.annotate({
        description: "What Google may have left out of the presentation.",
      })
    ),
    content_type: Schema.String,
    file_name: Schema.String,
  }),
});
