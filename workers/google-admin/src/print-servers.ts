// Print servers ChromeOS devices in the Workspace reach printers through.
// https://developers.google.com/workspace/admin/directory/reference/rest/v1/customers.chrome.printServers
import { Effect, Schema } from "effect";
import { defineFunction, implement, serve } from "iii-effect";
import { requirePersonApproval } from "person-approval";
import { describeContract } from "person-approval/contract";

import {
  asks,
  Before,
  changesSomething,
  HANDS_BACK,
  now,
  showsWhole,
} from "./asks.ts";
import { printServerLines } from "./lines/devices.ts";
import { lineOf } from "./lines/said.ts";
import { OrgUnitPath, theOrgUnit } from "./org-units.ts";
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
} from "./shared.ts";
import type { Where } from "./shared.ts";
import { describing, takesAll } from "./takes.ts";
import { asRead, replaced } from "./there.ts";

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
  org_unit: Schema.optionalKey(
    OrgUnitPath.annotate({
      description:
        "The org unit that owns it, by its path, such as /Sales (only settable now).",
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

const Changes = Schema.Struct(editable);
const NameNow = now(
  "Its name: displayName in google-admin::print-servers::get,"
);
const There = Schema.Struct({ id: ServerId, name_now: NameNow });

export const listPrintServers = defineFunction({
  title: "List print servers",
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
  title: "Show a print server",
  ...reads,
  description: "Reads one print server's configuration.",
  error: Failure,
  id: "google-admin::print-servers::get",
  input: Schema.Struct({ account, print_server: ServerId }),
  output: PrintServer,
});

const createLine = lineOf(
  (
    {
      print_server,
    }: {
      readonly account?: string | undefined;
      readonly print_server: typeof NewServer.Type;
    },
    most
  ) => printServerLines.create([print_server], most)
);
export const createPrintServer = defineFunction({
  title: "Add a print server",
  ...asks(
    "google-admin::print-servers::create",
    "Adds a print server for ChromeOS devices and users: their documents go to its address."
  ),
  input: Schema.Struct({ account, print_server: NewServer }).check(
    showsWhole(createLine)
  ),
  output: PrintServer,
});
export const describeCreatePrintServer = describeContract(createPrintServer);

const changeLine = lineOf(
  (
    {
      changes,
      name_now,
      print_server: id,
    }: {
      readonly account?: string | undefined;
      readonly changes: typeof Changes.Type;
      readonly name_now: string | null;
      readonly print_server: string;
    },
    most
  ) => printServerLines.change(id, name_now, changes, most)
);
export const updatePrintServer = defineFunction({
  title: "Change a print server",
  ...asks(
    "google-admin::print-servers::update",
    `Changes a print server's name, description or address, for everyone who prints to it. Fields left out stay as they are. ${HANDS_BACK}`
  ),
  input: Schema.Struct({
    account,
    changes: Changes,
    name_now: NameNow,
    print_server: ServerId,
  }).check(
    showsWhole(changeLine),
    changesSomething(({ changes }) => changes)
  ),
  output: Schema.Struct({ ...PrintServer.fields, before: Before }),
});
export const describeUpdatePrintServer = describeContract(updatePrintServer);

const deleteLine = lineOf(
  ({
    name_now,
    print_server: id,
  }: {
    readonly account?: string | undefined;
    readonly name_now: string | null;
    readonly print_server: string;
  }) => printServerLines.delete([{ id, name_now }])
);
export const deletePrintServer = defineFunction({
  title: "Delete a print server",
  ...asks(
    "google-admin::print-servers::delete",
    "Removes a print server for good, for everyone who prints to it."
  ),
  input: Schema.Struct({
    account,
    name_now: NameNow,
    print_server: ServerId,
  }).check(showsWhole(deleteLine)),
  output: Done,
});
export const describeDeletePrintServer = describeContract(deletePrintServer);

const createManyLine = lineOf(
  (
    {
      print_servers,
    }: {
      readonly account?: string | undefined;
      readonly print_servers: readonly (typeof NewServer.Type)[];
    },
    most
  ) => printServerLines.create(print_servers, most)
);
export const createPrintServers = defineFunction({
  title: "Add several print servers",
  ...asks(
    "google-admin::print-servers::create-many",
    "Adds several print servers at once; each that fails is listed with why. The person reads all of each, so as many go in one call as fit in their line."
  ),
  input: Schema.Struct({
    account,
    print_servers: Schema.Array(NewServer).check(Schema.isBetweenLength(1, 50)),
  }).check(showsWhole(createManyLine)),
  output: Schema.Struct({
    failures: Schema.Array(Failed),
    print_servers: Schema.Array(PrintServer),
  }),
});
export const describeCreatePrintServers = describeContract(createPrintServers);

const deleteManyLine = lineOf(
  ({
    print_servers,
  }: {
    readonly account?: string | undefined;
    readonly print_servers: readonly (typeof There.Type)[];
  }) => printServerLines.delete(print_servers)
);
export const deletePrintServers = defineFunction({
  title: "Delete several print servers",
  ...asks(
    "google-admin::print-servers::delete-many",
    "Removes several print servers at once, for good; each that fails is listed with why. The person reads the name of each, so as many go in one call as fit in their line."
  ),
  input: Schema.Struct({
    account,
    print_servers: Schema.Array(There).check(Schema.isBetweenLength(1, 100)),
  }).check(showsWhole(deleteManyLine)),
  output: Schema.Struct({
    deleted: Schema.Array(Schema.String),
    failures: Schema.Array(Failed),
  }),
});
export const describeDeletePrintServers = describeContract(deletePrintServers);

/** One as Google takes it: its org unit by id, which a person cannot read, so the call names its path. */
const asGoogles = Effect.fnUntraced(function* asGoogles(
  who: string | undefined,
  { org_unit, ...rest }: typeof NewServer.Type
) {
  if (org_unit === undefined) {
    return rest;
  }
  const { found } = yield* theOrgUnit({ account: who, org_unit });
  return { ...rest, orgUnitId: bareId(found.orgUnitId) };
});

const one = ({ params, path }: Where, print_server: string) =>
  below({ params, path }, "/{print_server}", { print_server });

/** The one a call names, by the name the person read. */
const thePrintServer = (
  who: string | undefined,
  at: Where,
  { id, name_now }: typeof There.Type
) =>
  asRead(
    "print server",
    { account: who, ...one(at, id) },
    PrintServer,
    (found) => found.id === id && (found.displayName ?? null) === name_now
  );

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
    Effect.gen(function* create() {
      yield* requirePersonApproval(createPrintServer);
      yield* takesAll(createPrintServer, input);
      const body = yield* asGoogles(input.account, input.print_server);
      return yield* chrome(input.account, "printServers", ({ params, path }) =>
        ask(
          { account: input.account, body, method: "POST", params, path },
          PrintServer
        )
      );
    })
  ),
  implement(updatePrintServer, (input) =>
    Effect.gen(function* update() {
      yield* requirePersonApproval(updatePrintServer);
      yield* takesAll(updatePrintServer, input);
      return yield* chrome(input.account, "printServers", (at) =>
        Effect.gen(function* change() {
          const id = input.print_server;
          const { raw } = yield* thePrintServer(input.account, at, {
            id,
            name_now: input.name_now,
          });
          const updated = yield* ask(
            {
              account: input.account,
              body: input.changes,
              method: "PATCH",
              ...one(at, id),
              query: { updateMask: maskOf(input.changes) },
            },
            PrintServer
          );
          return {
            ...updated,
            before: replaced(raw, Object.keys(input.changes)),
          };
        })
      );
    })
  ),
  implement(deletePrintServer, (input) =>
    Effect.gen(function* remove() {
      yield* requirePersonApproval(deletePrintServer);
      yield* takesAll(deletePrintServer, input);
      return yield* chrome(input.account, "printServers", (at) =>
        Effect.gen(function* removing() {
          const id = input.print_server;
          yield* thePrintServer(input.account, at, {
            id,
            name_now: input.name_now,
          });
          return yield* act({
            account: input.account,
            method: "DELETE",
            ...one(at, id),
          });
        })
      );
    })
  ),
  implement(createPrintServers, (input) =>
    Effect.gen(function* createAll() {
      yield* requirePersonApproval(createPrintServers);
      yield* takesAll(createPrintServers, input);
      const all: Effect.Success<ReturnType<typeof asGoogles>>[] = [];
      for (const each of input.print_servers) {
        all.push(yield* asGoogles(input.account, each));
      }
      const answer = yield* chrome(
        input.account,
        "printServers",
        ({ params, parent, path }) =>
          ask(
            {
              account: input.account,
              body: {
                requests: all.map((printServer) => ({ parent, printServer })),
              },
              method: "POST",
              ...below({ params, path }, ":batchCreatePrintServers"),
            },
            Schema.Struct({
              failures: Schema.optionalKey(Schema.Array(Failed)),
              printServers: Schema.optionalKey(Schema.Array(PrintServer)),
            })
          )
      );
      return {
        failures: answer.failures ?? [],
        print_servers: answer.printServers ?? [],
      };
    })
  ),
  implement(deletePrintServers, (input) =>
    Effect.gen(function* removeAll() {
      yield* requirePersonApproval(deletePrintServers);
      yield* takesAll(deletePrintServers, input);
      const answer = yield* chrome(input.account, "printServers", (at) =>
        Effect.gen(function* removing() {
          for (const each of input.print_servers) {
            yield* thePrintServer(input.account, at, each);
          }
          return yield* ask(
            {
              account: input.account,
              body: { printServerIds: input.print_servers.map(({ id }) => id) },
              method: "POST",
              ...below(at, ":batchDeletePrintServers"),
            },
            Schema.Struct({
              failedPrintServers: Schema.optionalKey(Schema.Array(Failed)),
              printServerIds: Schema.optionalKey(Schema.Array(Schema.String)),
            })
          );
        })
      );
      return {
        deleted: answer.printServerIds ?? [],
        failures: answer.failedPrintServers ?? [],
      };
    })
  ),
  describing(describeCreatePrintServer, createLine),
  describing(describeUpdatePrintServer, changeLine),
  describing(describeDeletePrintServer, deleteLine),
  describing(describeCreatePrintServers, createManyLine),
  describing(describeDeletePrintServers, deleteManyLine)
);
