// Print servers ChromeOS devices in the Workspace reach printers through.
// https://developers.google.com/workspace/admin/directory/reference/rest/v1/customers.chrome.printServers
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
  uri: optional,
};

export const PrintServer = Schema.Struct({
  ...editable,
  createTime: optional,
  id: Schema.String,
  name: optional,
  orgUnitId: optional,
});

const NewServer = Schema.Struct({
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
  printServerId: optional,
});

const ServerId = Segment.annotate({
  description: "A print server's id, as print-servers::list gives.",
});

export const listPrintServers = defineFunction({
  ...reads,
  description:
    "Lists the Workspace's print servers, optionally of one org unit or matching a filter.",
  error: Failure,
  id: "google-admin::print-servers::list",
  input: Schema.Struct({
    account,
    filter: optional,
    limit: Schema.optionalKey(Most(100)),
    order_by: optional,
    org_unit_id: Schema.optionalKey(OrgUnitId),
    page_token: PageToken,
  }),
  output: Schema.Struct({
    next_page_token: NextPage,
    print_servers: Schema.Array(PrintServer),
  }),
});

export const getPrintServer = defineFunction({
  ...reads,
  description: "Reads one print server's configuration.",
  error: Failure,
  id: "google-admin::print-servers::get",
  input: Schema.Struct({ account, print_server: ServerId }),
  output: PrintServer,
});

export const createPrintServer = defineFunction({
  ...writes,
  description: "Adds a print server.",
  error: Failure,
  id: "google-admin::print-servers::create",
  input: Schema.Struct({ account, print_server: NewServer }),
  output: PrintServer,
});

export const updatePrintServer = defineFunction({
  ...writes,
  description:
    "Changes a print server's name, description or address. Fields left out stay as they are.",
  error: Failure,
  id: "google-admin::print-servers::update",
  input: Schema.Struct({
    account,
    changes: Schema.Struct(editable),
    print_server: ServerId,
  }),
  output: PrintServer,
});

export const deletePrintServer = defineFunction({
  ...writes,
  description: "Removes a print server.",
  error: Failure,
  id: "google-admin::print-servers::delete",
  input: Schema.Struct({ account, print_server: ServerId }),
  output: Done,
});

export const createPrintServers = defineFunction({
  ...writes,
  description:
    "Adds up to 50 print servers at once; each that fails is listed with why.",
  error: Failure,
  id: "google-admin::print-servers::create-many",
  input: Schema.Struct({
    account,
    print_servers: Schema.Array(NewServer).check(Schema.isBetweenLength(1, 50)),
  }),
  output: Schema.Struct({
    failures: Schema.Array(Failed),
    print_servers: Schema.Array(PrintServer),
  }),
});

export const deletePrintServers = defineFunction({
  ...writes,
  description:
    "Removes up to 100 print servers at once; each that fails is listed with why.",
  error: Failure,
  id: "google-admin::print-servers::delete-many",
  input: Schema.Struct({
    account,
    print_servers: Schema.Array(ServerId).check(Schema.isBetweenLength(1, 100)),
  }),
  output: Schema.Struct({
    deleted: Schema.Array(Schema.String),
    failures: Schema.Array(Failed),
  }),
});

export const printServers = serve(
  implement(listPrintServers, (input) =>
    chrome(input.account, "printServers", ({ params, path }) =>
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
          printServers: Schema.optionalKey(Schema.Array(PrintServer)),
        })
      )
    ).pipe(
      Effect.flatMap((answer) =>
        listed("print_servers", answer.printServers, answer.nextPageToken)
      )
    )
  ),
  implement(getPrintServer, (input) =>
    chrome(input.account, "printServers", ({ params, path }) =>
      ask(
        {
          account: input.account,
          ...below({ params, path }, "/{print_server}", {
            print_server: input.print_server,
          }),
        },
        PrintServer
      )
    )
  ),
  implement(createPrintServer, (input) =>
    chrome(input.account, "printServers", ({ params, path }) =>
      ask(
        {
          account: input.account,
          body: input.print_server,
          method: "POST",
          params,
          path,
        },
        PrintServer
      )
    )
  ),
  implement(updatePrintServer, (input) =>
    chrome(input.account, "printServers", ({ params, path }) =>
      ask(
        {
          account: input.account,
          body: input.changes,
          method: "PATCH",
          ...below({ params, path }, "/{print_server}", {
            print_server: input.print_server,
          }),
          query: { updateMask: maskOf(input.changes) },
        },
        PrintServer
      )
    )
  ),
  implement(deletePrintServer, (input) =>
    chrome(input.account, "printServers", ({ params, path }) =>
      act({
        account: input.account,
        method: "DELETE",
        ...below({ params, path }, "/{print_server}", {
          print_server: input.print_server,
        }),
      })
    )
  ),
  implement(createPrintServers, (input) =>
    chrome(input.account, "printServers", ({ params, parent, path }) =>
      ask(
        {
          account: input.account,
          body: {
            requests: input.print_servers.map((printServer) => ({
              parent,
              printServer,
            })),
          },
          method: "POST",
          ...below({ params, path }, ":batchCreatePrintServers"),
        },
        Schema.Struct({
          failures: Schema.optionalKey(Schema.Array(Failed)),
          printServers: Schema.optionalKey(Schema.Array(PrintServer)),
        })
      )
    ).pipe(
      Effect.map((answer) => ({
        failures: answer.failures ?? [],
        print_servers: answer.printServers ?? [],
      }))
    )
  ),
  implement(deletePrintServers, (input) =>
    chrome(input.account, "printServers", ({ params, path }) =>
      ask(
        {
          account: input.account,
          body: { printServerIds: input.print_servers },
          method: "POST",
          ...below({ params, path }, ":batchDeletePrintServers"),
        },
        Schema.Struct({
          failedPrintServers: Schema.optionalKey(Schema.Array(Failed)),
          printServerIds: Schema.optionalKey(Schema.Array(Schema.String)),
        })
      )
    ).pipe(
      Effect.map((answer) => ({
        deleted: answer.printServerIds ?? [],
        failures: answer.failedPrintServers ?? [],
      }))
    )
  )
);
