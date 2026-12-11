// The contracts of smart chips, as Insert > Smart chips makes them: people, dates, links to files
// and pages, and dropdowns with their lists of options.
// https://developers.google.com/workspace/docs/api/reference/rest/v1/documents/request
import { Schema } from "effect";
import { writes } from "google-suite";
import { defineFunction } from "iii-effect/contract";

import {
  Edited,
  editedFields,
  Failure,
  inSegment,
  insertAt,
  plain,
  target,
} from "./fields.ts";

export const insertPerson = defineFunction({
  ...writes,
  description:
    "Inserts a person chip into a Google Doc, as typing @ and a name does: it shows their name and links to their email address.",
  error: Failure,
  id: "google-docs::person-chips::insert",
  input: Schema.Struct({
    ...inSegment,
    email: Schema.String.check(Schema.isPattern(/^[^@\s]+@[^@\s]+$/u)),
    index: insertAt,
    name: Schema.optionalKey(
      Schema.String.annotate({
        description: "The name shown in place of the address.",
      })
    ),
  }),
  output: Edited,
});

// https://developers.google.com/workspace/docs/api/reference/rest/v1/documents#DateElementProperties
export const insertDate = defineFunction({
  ...writes,
  description:
    "Inserts a date chip into a Google Doc, as typing @today or a date does.",
  error: Failure,
  id: "google-docs::date-chips::insert",
  input: Schema.Struct({
    ...inSegment,
    date_format: Schema.optionalKey(
      Schema.Literals([
        "DATE_FORMAT_MONTH_DAY_ABBREVIATED",
        "DATE_FORMAT_MONTH_DAY_FULL",
        "DATE_FORMAT_MONTH_DAY_YEAR_ABBREVIATED",
        "DATE_FORMAT_ISO8601",
      ]).annotate({
        description:
          "Jan 1, January 01, Jan 1, 1970 or 1970-01-01; the third unless given.",
      })
    ),
    index: insertAt,
    locale: Schema.optionalKey(
      Schema.String.annotate({
        description: "A language code such as de; en unless given.",
      })
    ),
    time_format: Schema.optionalKey(
      Schema.Literals([
        "TIME_FORMAT_DISABLED",
        "TIME_FORMAT_HOUR_MINUTE",
        "TIME_FORMAT_HOUR_MINUTE_TIMEZONE",
      ]).annotate({ description: "Show the time too; not unless given." })
    ),
    time_zone: Schema.optionalKey(
      Schema.String.annotate({
        description: "A time zone such as America/Chicago; UTC unless given.",
      })
    ),
    timestamp: Schema.String.check(
      Schema.isPattern(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/u)
    ).annotate({ description: "The moment, as 2026-12-08T09:00:00Z." }),
  }),
  output: Edited,
});

export const insertRichLink = defineFunction({
  ...writes,
  description:
    "Inserts a link chip into a Google Doc, as pasting a link and choosing the chip does: a Drive file, a Calendar event, a YouTube video or another page Google recognises, shown with its title.",
  error: Failure,
  id: "google-docs::link-chips::insert",
  input: Schema.Struct({
    ...inSegment,
    index: insertAt,
    uri: Schema.String.check(Schema.isPattern(/^https?:\/\//u)),
  }),
  output: Edited,
});

const DropdownOption = Schema.Struct({
  display_value: Schema.String.check(Schema.isMinLength(1)),
  option_id: Schema.optionalKey(
    Schema.String.check(
      Schema.isPattern(/^dropdownItem\.[a-zA-Z0-9_-]{2,14}$/u)
    ).annotate({
      description:
        "Its id, as dropdownItem. and 2 to 14 letters, digits, - or _; Google makes one when left out.",
    })
  ),
});

const options = Schema.Array(DropdownOption).check(
  Schema.isMinLength(2),
  Schema.isMaxLength(50)
);

export const createDropdownDefinition = defineFunction({
  ...writes,
  description:
    "Defines a dropdown's list of options in a Google Doc (2 to 50), as Insert > Dropdown does; place it with google-docs::dropdowns::insert.",
  error: Failure,
  id: "google-docs::dropdowns::define",
  input: Schema.Struct({
    ...plain,
    definition_id: Schema.optionalKey(
      Schema.String.check(Schema.isPattern(/^kix\.[a-zA-Z0-9_-]{2,14}$/u))
    ),
    options,
    title: Schema.optionalKey(Schema.String),
  }),
  output: Schema.Struct({
    ...editedFields,
    definition_id: Schema.String,
    options: Schema.Array(
      Schema.Struct({ display_value: Schema.String, option_id: Schema.String })
    ),
  }),
});

export const updateDropdownDefinition = defineFunction({
  ...writes,
  description:
    "Changes a dropdown's title or options in a Google Doc. options is the whole new list; a chip showing a removed option needs a replacement in replacements.",
  error: Failure,
  id: "google-docs::dropdowns::update-definition",
  input: Schema.Struct({
    ...plain,
    definition_id: Schema.String,
    options: Schema.optionalKey(options),
    replacements: Schema.optionalKey(
      Schema.Record(Schema.String, Schema.String).annotate({
        description: "Removed option id → option id that takes its place.",
      })
    ),
    title: Schema.optionalKey(Schema.String),
  }).check(
    Schema.makeFilter(
      (input: { readonly options?: unknown; readonly title?: string }) =>
        input.options !== undefined ||
        input.title !== undefined ||
        "give title or options"
    )
  ),
  output: Edited,
});

export const deleteDropdownDefinition = defineFunction({
  ...writes,
  description:
    "Deletes a dropdown's list of options from a Google Doc; Google refuses while a chip still uses it.",
  error: Failure,
  id: "google-docs::dropdowns::delete-definition",
  input: Schema.Struct({ ...plain, definition_id: Schema.String }),
  output: Edited,
});

export const insertDropdown = defineFunction({
  ...writes,
  description:
    "Places a dropdown chip in a Google Doc from a list made with google-docs::dropdowns::define, showing one option (the first unless given).",
  error: Failure,
  id: "google-docs::dropdowns::insert",
  input: Schema.Struct({
    ...inSegment,
    definition_id: Schema.String,
    index: insertAt,
    option_id: Schema.optionalKey(Schema.String),
  }),
  output: Schema.Struct({ ...editedFields, dropdown_id: Schema.String }),
});

export const selectDropdown = defineFunction({
  ...writes,
  description:
    "Picks another option in a dropdown chip of a Google Doc, as clicking it does.",
  error: Failure,
  id: "google-docs::dropdowns::select",
  input: Schema.Struct({
    ...target,
    dropdown_id: Schema.String,
    option_id: Schema.String,
  }),
  output: Edited,
});
