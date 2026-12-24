import { Id } from "connect/service";
// A form as a file in Drive: copying, renaming, the bin and sharing. Google's Forms API has none
// of these, Google Drive's has them all, so each calls the google-drive worker's function after
// checking the file is a Google Form.
import { Schema } from "effect";
import { writes } from "google-suite";
import { defineFunction } from "iii-effect/contract";
import { describeContract, describeId } from "person-approval/contract";

import {
  ASKING,
  ASKS,
  CopyMayBePublished,
  formName,
  RunFailure,
  SendFailure,
  showsWhole,
} from "../asks.ts";
import { shareLine, trashLine } from "../form-lines.ts";
import { account, formId, NeedsAnotherRoute } from "./shared.ts";

const on = <const F extends Schema.Struct.Fields>(fields: F) =>
  Schema.Struct({ account, id: formId, ...fields });

const optional = Schema.optionalKey;
const Name = Schema.String.check(Schema.isMinLength(1));
const Email = Schema.String.check(Schema.isPattern(/^[^@\s]+@[^@\s]+$/u));

export const copyForm = defineFunction({
  ...writes,
  description: `Copies a Google Form, questions and settings, into a new form, without its responses, through the google-drive worker. The copy is not published, also when the original is. A legacy form fails with AsksFirst: ${ASKING.copy} copies it once the person approved it.`,
  error: Schema.Union([RunFailure, CopyMayBePublished]),
  id: "google-forms::forms::copy",
  input: on({
    folder_id: optional(
      Id.annotate({
        description:
          "A Drive folder; the original's unless given. A shared folder is refused, since everyone in it would get the copy: name one that is not, or root for My Drive.",
      })
    ),
    name: optional(
      Name.annotate({
        description: 'Its name in Drive; Google\'s "Copy of …" unless given.',
      })
    ),
  }),
  onBehalf: "nobody_else",
  output: Schema.Struct({ edit_link: Schema.String, id: Schema.String }),
});

const restore = optional(
  Schema.Boolean.annotate({ description: "true takes it out of the bin." })
);
const Trashed = Schema.Struct({
  id: Schema.String,
  trashed: Schema.Boolean,
});

export const trashForm = defineFunction({
  ...writes,
  description: `Moves a Google Form of the account's own to the bin in Drive, or out of it again, through the google-drive worker. Drive keeps it there for 30 days, then deletes it for good. A published form, or one that is not the account's own, fails with AsksFirst, changing nothing: ${ASKING.trash} does it once the person approved it.`,
  error: RunFailure,
  id: "google-forms::forms::trash",
  input: on({ restore }),
  onBehalf: "nobody_else",
  output: Trashed,
});

const TRASH = { id: ASKING.trash };
export const trashAny = defineFunction({
  ...writes,
  ...TRASH,
  approvalDescribe: describeId(TRASH),
  description: `Moves a Google Form to the bin in Drive, or out of it again, where google-forms::forms::trash refuses: a published one, or one that is not the account's own. After 30 days in the bin it is deleted for good, for its editors and those who answer it too. ${ASKS}`,
  error: SendFailure,
  input: on({
    name_now: formName,
    published_now: Schema.NullOr(Schema.Boolean).annotate({
      description:
        "Whether the form is published now: publish_state.published in google-forms::forms::get, and true when publish_state is null; null when the form cannot be read there, as may be in the bin. The person reads it when approving, and nothing changes when it is otherwise.",
    }),
    restore,
  }).check(showsWhole(trashLine)),
  onBehalf: "sends",
  output: Trashed,
});
export const describeTrashAny = describeContract(trashAny);

export const renameForm = defineFunction({
  ...writes,
  description: `Changes the name a Google Form has in Drive, through the google-drive worker, and hands the old one back (its title people see is google-forms::forms::update). A published form without a title fails with AsksFirst, since Google may show people this name instead: ${ASKING.change} gives it a title first.`,
  error: RunFailure,
  id: "google-forms::forms::rename",
  input: on({ name: Name }),
  onBehalf: "nobody_else",
  output: Schema.Struct({
    before: Schema.Struct({ name: Schema.String }),
    id: Schema.String,
    name: Schema.String,
  }),
});

const SHARE = { id: "google-forms::forms::share" };
export const shareForm = defineFunction({
  ...writes,
  ...SHARE,
  approvalDescribe: describeId(SHARE),
  description: `Adds an editor to a Google Form: a person, group, domain or anyone with the link, through the google-drive worker. An editor changes the form and reads its answers. Letting people respond (role responder) is a Drive permission on the form's published view, which google-drive does not set yet: that fails with NeedsAnotherRoute. ${ASKS}`,
  error: Schema.Union([SendFailure, NeedsAnotherRoute]),
  input: on({
    domain: optional(Schema.String),
    email: optional(Email),
    message: optional(
      Schema.String.annotate({
        description: "Goes in Google's email to a user or group.",
      })
    ),
    name_now: formName,
    notify: optional(
      Schema.Boolean.annotate({
        description:
          "Whether Google emails the user or group; it does unless given false.",
      })
    ),
    role: Schema.Literals(["editor", "responder"]),
    type: Schema.Literals(["user", "group", "domain", "anyone"]),
  }).check(
    showsWhole(shareLine),
    Schema.makeFilter((input) => {
      const person = input.type === "user" || input.type === "group";
      if (person !== (input.email !== undefined)) {
        return "email goes with a user or group, and only with them";
      }
      if (
        !person &&
        (input.notify !== undefined || input.message !== undefined)
      ) {
        return "Google emails only a user or group: leave out notify and message";
      }
      if (input.notify === false && input.message !== undefined) {
        return "message goes in Google's email, which notify: false stops";
      }
      return (input.type === "domain") === (input.domain !== undefined)
        ? true
        : "domain goes with type domain, and only with it";
    })
  ),
  onBehalf: "sends",
  output: Schema.Struct({ permission_id: Schema.String }),
});
export const describeShare = describeContract(shareForm);
