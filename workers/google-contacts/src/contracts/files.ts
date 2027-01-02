// Export and import, as Google Contacts offers them: a vCard or CSV file out, and one in. Google's
// API has neither, so the worker writes and reads the files itself. A file travels as text inside
// the call, the way a person would download or pick it.
import { Schema } from "effect";
import { reads, writes } from "google-suite";
import { defineFunction } from "iii-effect/contract";

import { WriteFailure } from "../asks.ts";
import { account, ContactName, Failure, GroupName } from "./shared.ts";

export const exportPeople = defineFunction({
  title: "Export contacts as a file",
  ...reads,
  description:
    "Exports saved contacts as a file, as Google Contacts' Export does: vCard, Google CSV or Outlook CSV. All contacts unless some are named or a label is given. Answers the file's text, in parts of 1000 contacts unless most_contacts says otherwise: pass next_page_token back as page_token for the next part, each a whole file of its own.",
  error: Failure,
  id: "google-contacts::people::export",
  input: Schema.Struct({
    account,
    format: Schema.Literals(["vcard", "google_csv", "outlook_csv"]),
    label: Schema.optionalKey(
      GroupName.annotate({ description: "Only the contacts with this label." })
    ),
    most_contacts: Schema.optionalKey(
      Schema.Int.check(
        Schema.isBetween({ maximum: 25_000, minimum: 1 })
      ).annotate({
        description: "Most contacts to read for this part, 1000 unless given.",
      })
    ),
    page_token: Schema.optionalKey(
      Schema.NonEmptyString.annotate({
        description:
          "Where this part starts: a next_page_token from the part before. Not with resource_names.",
      })
    ),
    resource_names: Schema.optionalKey(
      Schema.Array(ContactName).check(
        Schema.isMinLength(1),
        Schema.isMaxLength(200)
      )
    ),
  }),
  output: Schema.Struct({
    complete: Schema.Boolean.annotate({
      description:
        "False when more contacts follow: pass next_page_token back as page_token.",
    }),
    content_type: Schema.String,
    count: Schema.Int,
    file_name: Schema.String,
    next_page_token: Schema.NullOr(Schema.String),
    text: Schema.String,
  }),
});

export const importPeople = defineFunction({
  title: "Import contacts from a file",
  ...writes,
  description:
    "Imports contacts from a vCard or CSV file's text (Google CSV, Outlook CSV), as Google Contacts' Import does: each becomes a saved contact, under a label named for the import. When Google refuses part way, it answers what was created and where it stopped; call again with start_at to go on without repeats.",
  error: WriteFailure,
  id: "google-contacts::people::import",
  onBehalf: "nobody_else",
  input: Schema.Struct({
    account,
    format: Schema.Literals(["vcard", "csv"]),
    label_name: Schema.optionalKey(
      Schema.NonEmptyString.annotate({
        description:
          "The label the imported contacts go under, Imported on and the date unless given.",
      })
    ),
    start_at: Schema.optionalKey(
      Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)).annotate({
        description:
          "Skip the file's first contacts: the stopped.at of an import that stopped part way.",
      })
    ),
    text: Schema.NonEmptyString.check(Schema.isMaxLength(5_000_000)).annotate({
      description: "The file's content as text, at most 5 MB.",
    }),
  }),
  output: Schema.Struct({
    created: Schema.Array(ContactName),
    label: Schema.NullOr(GroupName),
    skipped: Schema.Array(
      Schema.Struct({ index: Schema.Int, reason: Schema.String })
    ).annotate({ description: "Entries of the file that held no contact." }),
    stopped: Schema.NullOr(
      Schema.Struct({
        at: Schema.Int.annotate({
          description:
            "Where to go on, counting the file's contacts from 0: the first contact not created. Pass it as start_at.",
        }),
        reason: Schema.String,
      })
    ).annotate({ description: "null when every contact was created." }),
  }),
});
