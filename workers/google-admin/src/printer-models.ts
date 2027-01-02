// The printer models ChromeOS can be set up with, which a printer's makeAndModel names.
// https://developers.google.com/workspace/admin/directory/reference/rest/v1/customers.chrome.printers/listPrinterModels
import { Effect, Schema } from "effect";
import { defineFunction, implement, serve } from "iii-effect";

import {
  account,
  ask,
  below,
  chrome,
  Failure,
  listed,
  Most,
  NextPage,
  optional,
  PageToken,
  reads,
} from "./shared.ts";

const PrinterModel = Schema.Struct({
  displayName: optional,
  makeAndModel: Schema.String,
  manufacturer: optional,
});

export const listPrinterModels = defineFunction({
  title: "List printer models",
  ...reads,
  description: "Lists the printer models ChromeOS can be set up with.",
  error: Failure,
  id: "google-admin::printers::models",
  input: Schema.Struct({
    account,
    filter: Schema.optionalKey(
      Schema.String.annotate({ description: "Such as manufacturer:Brother." })
    ),
    limit: Schema.optionalKey(Most(10_000)),
    page_token: PageToken,
  }),
  output: Schema.Struct({
    models: Schema.Array(PrinterModel),
    next_page_token: NextPage,
  }),
});

export const printerModels = serve(
  implement(listPrinterModels, (input) =>
    chrome(input.account, "printers", ({ params, path }) =>
      ask(
        {
          account: input.account,
          ...below({ params, path }, ":listPrinterModels"),
          query: {
            filter: input.filter,
            pageSize: input.limit,
            pageToken: input.page_token,
          },
        },
        Schema.Struct({
          nextPageToken: optional,
          printerModels: Schema.optionalKey(Schema.Array(PrinterModel)),
        })
      )
    ).pipe(
      Effect.flatMap((answer) =>
        listed("models", answer.printerModels, answer.nextPageToken)
      )
    )
  )
);
