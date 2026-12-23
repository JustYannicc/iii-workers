import { Id } from "connect/service";
// A form as a file in Drive: copying, renaming, the bin and sharing. Google's Forms API has none
// of these, Google Drive's has them all, so each calls the google-drive worker's function after
// checking the file is a Google Form.
import { Schema } from "effect";
import { writes } from "google-suite";
import { defineFunction } from "iii-effect/contract";

import { account, Failure, formId, NeedsAnotherRoute } from "./shared.ts";

const on = <const F extends Schema.Struct.Fields>(fields: F) =>
  Schema.Struct({ account, id: formId, ...fields });

const optional = Schema.optionalKey;
const Name = Schema.String.check(Schema.isMinLength(1));
const Email = Schema.String.check(Schema.isPattern(/^[^@\s]+@[^@\s]+$/u));

export const copyForm = defineFunction({
  ...writes,
  description:
    "Copies a Google Form, questions and settings, into a new form, without its responses, through the google-drive worker.",
  error: Failure,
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
  output: Schema.Struct({ edit_link: Schema.String, id: Schema.String }),
});

export const trashForm = defineFunction({
  ...writes,
  description:
    "Moves a Google Form to the bin in Drive, or out of it again, through the google-drive worker.",
  error: Failure,
  id: "google-forms::forms::trash",
  input: on({
    restore: optional(
      Schema.Boolean.annotate({ description: "true takes it out of the bin." })
    ),
  }),
  output: Schema.Struct({ id: Schema.String, trashed: Schema.Boolean }),
});

export const renameForm = defineFunction({
  ...writes,
  description:
    "Changes the name a Google Form has in Drive, through the google-drive worker (its title people see is google-forms::forms::update).",
  error: Failure,
  id: "google-forms::forms::rename",
  input: on({ name: Name }),
  output: Schema.Struct({ id: Schema.String, name: Schema.String }),
});

export const shareForm = defineFunction({
  ...writes,
  description:
    "Adds an editor to a Google Form: a person, group, domain or anyone with the link, through the google-drive worker. Letting people respond (role responder) is a Drive permission on the form's published view, which google-drive does not set yet: that fails with NeedsAnotherRoute.",
  error: Schema.Union([Failure, NeedsAnotherRoute]),
  id: "google-forms::forms::share",
  input: on({
    domain: optional(Schema.String),
    email: optional(Email),
    message: optional(Schema.String),
    notify: optional(Schema.Boolean),
    role: Schema.Literals(["editor", "responder"]),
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
