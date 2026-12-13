// Printers that ChromeOS devices and users in the Workspace print to.
// https://developers.google.com/workspace/admin/directory/reference/rest/v1/customers.chrome.printers
import { Effect, Schema } from "effect";
import { defineFunction, implement, serve } from "iii-effect";

import {
  account,
  act,
  ask,
  bareId,
  below,
  chrome,
  Done,
  Failure,
  listed,
  maskOf,
  Most,
  NextPage,
  optional,
  OrgUnitId,
  PageToken,
  reads,
  Segment,
  writes,
} from "./shared.ts";

const editable = {
  description: optional,
  displayName: optional,
  makeAndModel: Schema.optionalKey(
    Schema.String.annotate({
      description: "As printers::models gives, such as brother mfc-8840d.",
    })
  ),
  uri: Schema.optionalKey(
    Schema.String.annotate({
      description: "Such as ipp://printer.example.com:631.",
    })
  ),
  useDriverlessConfig: Schema.optionalKey(Schema.Boolean),
};

export const Printer = Schema.Struct({
  ...editable,
  createTime: optional,
  id: Schema.String,
  name: optional,
  orgUnitId: optional,
});

const NewPrinter = Schema.Struct({
  ...editable,
  displayName: Schema.String,
  orgUnitId: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "The id of the org unit that owns it, without id: (only settable now).",
    })
  ),
  uri: Schema.String,
});

const Failed = Schema.Struct({
  errorCode: optional,
  errorMessage: optional,
  printerId: optional,
});

const PrinterId = Segment.annotate({
  description: "A printer's id, as printers::list gives.",
});
const Search = Schema.optionalKey(
  Schema.String.annotate({
    description:
      "A filter in Google's syntax (https://developers.google.com/workspace/admin/directory/reference/rest/v1/customers.chrome.printers/list).",
  })
);

export const listPrinters = defineFunction({
  ...reads,
  description:
    "Lists the Workspace's printers, optionally of one org unit or matching a filter.",
  error: Failure,
  id: "google-admin::printers::list",
  input: Schema.Struct({
    account,
    filter: Search,
    limit: Schema.optionalKey(Most(100)),
    order_by: optional,
    org_unit_id: Schema.optionalKey(OrgUnitId),
    page_token: PageToken,
  }),
  output: Schema.Struct({
    next_page_token: NextPage,
    printers: Schema.Array(Printer),
  }),
});

export const getPrinter = defineFunction({
  ...reads,
  description: "Reads one printer's configuration.",
  error: Failure,
  id: "google-admin::printers::get",
  input: Schema.Struct({ account, printer: PrinterId }),
  output: Printer,
});

export const createPrinter = defineFunction({
  ...writes,
  description: "Adds a printer for ChromeOS devices and users.",
  error: Failure,
  id: "google-admin::printers::create",
  input: Schema.Struct({ account, printer: NewPrinter }),
  output: Printer,
});

export const updatePrinter = defineFunction({
  ...writes,
  description:
    "Changes a printer's name, description, address or model. Fields left out stay as they are.",
  error: Failure,
  id: "google-admin::printers::update",
  input: Schema.Struct({
    account,
    changes: Schema.Struct(editable),
    printer: PrinterId,
  }),
  output: Printer,
});

export const deletePrinter = defineFunction({
  ...writes,
  description: "Removes a printer.",
  error: Failure,
  id: "google-admin::printers::delete",
  input: Schema.Struct({ account, printer: PrinterId }),
  output: Done,
});

export const createPrinters = defineFunction({
  ...writes,
  description:
    "Adds up to 50 printers at once; each that fails is listed with why.",
  error: Failure,
  id: "google-admin::printers::create-many",
  input: Schema.Struct({
    account,
    printers: Schema.Array(NewPrinter).check(Schema.isBetweenLength(1, 50)),
  }),
  output: Schema.Struct({
    failures: Schema.Array(Failed),
    printers: Schema.Array(Printer),
  }),
});

export const deletePrinters = defineFunction({
  ...writes,
  description:
    "Removes up to 100 printers at once; each that fails is listed with why.",
  error: Failure,
  id: "google-admin::printers::delete-many",
  input: Schema.Struct({
    account,
    printers: Schema.Array(PrinterId).check(Schema.isBetweenLength(1, 100)),
  }),
  output: Schema.Struct({
    deleted: Schema.Array(Schema.String),
    failures: Schema.Array(Failed),
  }),
});

export const printing = serve(
  implement(listPrinters, (input) =>
    chrome(input.account, "printers", ({ params, path }) =>
      ask(
        {
          account: input.account,
          params,
          path,
          query: {
            filter: input.filter,
            orderBy: input.order_by,
            orgUnitId:
              input.org_unit_id === undefined
                ? undefined
                : bareId(input.org_unit_id),
            pageSize: input.limit,
            pageToken: input.page_token,
          },
        },
        Schema.Struct({
          nextPageToken: optional,
          printers: Schema.optionalKey(Schema.Array(Printer)),
        })
      )
    ).pipe(
      Effect.flatMap((answer) =>
        listed("printers", answer.printers, answer.nextPageToken)
      )
    )
  ),
  implement(getPrinter, (input) =>
    chrome(input.account, "printers", ({ params, path }) =>
      ask(
        {
          account: input.account,
          ...below({ params, path }, "/{printer}", { printer: input.printer }),
        },
        Printer
      )
    )
  ),
  implement(createPrinter, (input) =>
    chrome(input.account, "printers", ({ params, path }) =>
      ask(
        {
          account: input.account,
          body: input.printer,
          method: "POST",
          params,
          path,
        },
        Printer
      )
    )
  ),
  implement(updatePrinter, (input) =>
    chrome(input.account, "printers", ({ params, path }) =>
      ask(
        {
          account: input.account,
          body: input.changes,
          method: "PATCH",
          ...below({ params, path }, "/{printer}", { printer: input.printer }),
          query: { updateMask: maskOf(input.changes) },
        },
        Printer
      )
    )
  ),
  implement(deletePrinter, (input) =>
    chrome(input.account, "printers", ({ params, path }) =>
      act({
        account: input.account,
        method: "DELETE",
        ...below({ params, path }, "/{printer}", { printer: input.printer }),
      })
    )
  ),
  implement(createPrinters, (input) =>
    chrome(input.account, "printers", ({ params, parent, path }) =>
      ask(
        {
          account: input.account,
          body: {
            requests: input.printers.map((printer) => ({ parent, printer })),
          },
          method: "POST",
          ...below({ params, path }, ":batchCreatePrinters"),
        },
        Schema.Struct({
          failures: Schema.optionalKey(Schema.Array(Failed)),
          printers: Schema.optionalKey(Schema.Array(Printer)),
        })
      )
    ).pipe(
      Effect.map((answer) => ({
        failures: answer.failures ?? [],
        printers: answer.printers ?? [],
      }))
    )
  ),
  implement(deletePrinters, (input) =>
    chrome(input.account, "printers", ({ params, path }) =>
      ask(
        {
          account: input.account,
          body: { printerIds: input.printers },
          method: "POST",
          ...below({ params, path }, ":batchDeletePrinters"),
        },
        Schema.Struct({
          failedPrinters: Schema.optionalKey(Schema.Array(Failed)),
          printerIds: Schema.optionalKey(Schema.Array(Schema.String)),
        })
      )
    ).pipe(
      Effect.map((answer) => ({
        deleted: answer.printerIds ?? [],
        failures: answer.failedPrinters ?? [],
      }))
    )
  )
);
