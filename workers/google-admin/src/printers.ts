// Printers that ChromeOS devices and users in the Workspace print to.
// https://developers.google.com/workspace/admin/directory/reference/rest/v1/customers.chrome.printers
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
import { printerLines } from "./lines/devices.ts";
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

const Changes = Schema.Struct(editable);
const NameNow = now("Its name: displayName in google-admin::printers::get,");
const There = Schema.Struct({ id: PrinterId, name_now: NameNow });

export const listPrinters = defineFunction({
  title: "List printers",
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
  title: "Show a printer",
  ...reads,
  description: "Reads one printer's configuration.",
  error: Failure,
  id: "google-admin::printers::get",
  input: Schema.Struct({ account, printer: PrinterId }),
  output: Printer,
});

const createLine = lineOf(
  (
    {
      printer,
    }: {
      readonly account?: string | undefined;
      readonly printer: typeof NewPrinter.Type;
    },
    most
  ) => printerLines.create([printer], most)
);
export const createPrinter = defineFunction({
  title: "Add a printer",
  ...asks(
    "google-admin::printers::create",
    "Adds a printer for ChromeOS devices and users: their documents go to its address."
  ),
  input: Schema.Struct({ account, printer: NewPrinter }).check(
    showsWhole(createLine)
  ),
  output: Printer,
});
export const describeCreatePrinter = describeContract(createPrinter);

const changeLine = lineOf(
  (
    {
      changes,
      name_now,
      printer: id,
    }: {
      readonly account?: string | undefined;
      readonly changes: typeof Changes.Type;
      readonly name_now: string | null;
      readonly printer: string;
    },
    most
  ) => printerLines.change(id, name_now, changes, most)
);
export const updatePrinter = defineFunction({
  title: "Change a printer",
  ...asks(
    "google-admin::printers::update",
    `Changes a printer's name, description, address or model, for everyone who prints to it. Fields left out stay as they are. ${HANDS_BACK}`
  ),
  input: Schema.Struct({
    account,
    changes: Changes,
    name_now: NameNow,
    printer: PrinterId,
  }).check(
    showsWhole(changeLine),
    changesSomething(({ changes }) => changes)
  ),
  output: Schema.Struct({ ...Printer.fields, before: Before }),
});
export const describeUpdatePrinter = describeContract(updatePrinter);

const deleteLine = lineOf(
  ({
    name_now,
    printer: id,
  }: {
    readonly account?: string | undefined;
    readonly name_now: string | null;
    readonly printer: string;
  }) => printerLines.delete([{ id, name_now }])
);
export const deletePrinter = defineFunction({
  title: "Delete a printer",
  ...asks(
    "google-admin::printers::delete",
    "Removes a printer for good, for everyone who prints to it."
  ),
  input: Schema.Struct({
    account,
    name_now: NameNow,
    printer: PrinterId,
  }).check(showsWhole(deleteLine)),
  output: Done,
});
export const describeDeletePrinter = describeContract(deletePrinter);

const createManyLine = lineOf(
  (
    {
      printers,
    }: {
      readonly account?: string | undefined;
      readonly printers: readonly (typeof NewPrinter.Type)[];
    },
    most
  ) => printerLines.create(printers, most)
);
export const createPrinters = defineFunction({
  title: "Add several printers",
  ...asks(
    "google-admin::printers::create-many",
    "Adds several printers at once; each that fails is listed with why. The person reads all of each, so as many go in one call as fit in their line."
  ),
  input: Schema.Struct({
    account,
    printers: Schema.Array(NewPrinter).check(Schema.isBetweenLength(1, 50)),
  }).check(showsWhole(createManyLine)),
  output: Schema.Struct({
    failures: Schema.Array(Failed),
    printers: Schema.Array(Printer),
  }),
});
export const describeCreatePrinters = describeContract(createPrinters);

const deleteManyLine = lineOf(
  ({
    printers,
  }: {
    readonly account?: string | undefined;
    readonly printers: readonly (typeof There.Type)[];
  }) => printerLines.delete(printers)
);
export const deletePrinters = defineFunction({
  title: "Delete several printers",
  ...asks(
    "google-admin::printers::delete-many",
    "Removes several printers at once, for good; each that fails is listed with why. The person reads the name of each, so as many go in one call as fit in their line."
  ),
  input: Schema.Struct({
    account,
    printers: Schema.Array(There).check(Schema.isBetweenLength(1, 100)),
  }).check(showsWhole(deleteManyLine)),
  output: Schema.Struct({
    deleted: Schema.Array(Schema.String),
    failures: Schema.Array(Failed),
  }),
});
export const describeDeletePrinters = describeContract(deletePrinters);

/** One as Google takes it: its org unit by id, which a person cannot read, so the call names its path. */
const asGoogles = Effect.fnUntraced(function* asGoogles(
  who: string | undefined,
  { org_unit, ...rest }: typeof NewPrinter.Type
) {
  if (org_unit === undefined) {
    return rest;
  }
  const { found } = yield* theOrgUnit({ account: who, org_unit });
  return { ...rest, orgUnitId: bareId(found.orgUnitId) };
});

const one = ({ params, path }: Where, printer: string) =>
  below({ params, path }, "/{printer}", { printer });

/** The one a call names, by the name the person read. */
const thePrinter = (
  who: string | undefined,
  at: Where,
  { id, name_now }: typeof There.Type
) =>
  asRead(
    "printer",
    { account: who, ...one(at, id) },
    Printer,
    (found) => found.id === id && (found.displayName ?? null) === name_now
  );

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
    Effect.gen(function* create() {
      yield* requirePersonApproval(createPrinter);
      yield* takesAll(createPrinter, input);
      const body = yield* asGoogles(input.account, input.printer);
      return yield* chrome(input.account, "printers", ({ params, path }) =>
        ask(
          { account: input.account, body, method: "POST", params, path },
          Printer
        )
      );
    })
  ),
  implement(updatePrinter, (input) =>
    Effect.gen(function* update() {
      yield* requirePersonApproval(updatePrinter);
      yield* takesAll(updatePrinter, input);
      return yield* chrome(input.account, "printers", (at) =>
        Effect.gen(function* change() {
          const id = input.printer;
          const { raw } = yield* thePrinter(input.account, at, {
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
            Printer
          );
          return {
            ...updated,
            before: replaced(raw, Object.keys(input.changes)),
          };
        })
      );
    })
  ),
  implement(deletePrinter, (input) =>
    Effect.gen(function* remove() {
      yield* requirePersonApproval(deletePrinter);
      yield* takesAll(deletePrinter, input);
      return yield* chrome(input.account, "printers", (at) =>
        Effect.gen(function* removing() {
          const id = input.printer;
          yield* thePrinter(input.account, at, {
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
  implement(createPrinters, (input) =>
    Effect.gen(function* createAll() {
      yield* requirePersonApproval(createPrinters);
      yield* takesAll(createPrinters, input);
      const all: Effect.Success<ReturnType<typeof asGoogles>>[] = [];
      for (const each of input.printers) {
        all.push(yield* asGoogles(input.account, each));
      }
      const answer = yield* chrome(
        input.account,
        "printers",
        ({ params, parent, path }) =>
          ask(
            {
              account: input.account,
              body: {
                requests: all.map((printer) => ({ parent, printer })),
              },
              method: "POST",
              ...below({ params, path }, ":batchCreatePrinters"),
            },
            Schema.Struct({
              failures: Schema.optionalKey(Schema.Array(Failed)),
              printers: Schema.optionalKey(Schema.Array(Printer)),
            })
          )
      );
      return {
        failures: answer.failures ?? [],
        printers: answer.printers ?? [],
      };
    })
  ),
  implement(deletePrinters, (input) =>
    Effect.gen(function* removeAll() {
      yield* requirePersonApproval(deletePrinters);
      yield* takesAll(deletePrinters, input);
      const answer = yield* chrome(input.account, "printers", (at) =>
        Effect.gen(function* removing() {
          for (const each of input.printers) {
            yield* thePrinter(input.account, at, each);
          }
          return yield* ask(
            {
              account: input.account,
              body: { printerIds: input.printers.map(({ id }) => id) },
              method: "POST",
              ...below(at, ":batchDeletePrinters"),
            },
            Schema.Struct({
              failedPrinters: Schema.optionalKey(Schema.Array(Failed)),
              printerIds: Schema.optionalKey(Schema.Array(Schema.String)),
            })
          );
        })
      );
      return {
        deleted: answer.printerIds ?? [],
        failures: answer.failedPrinters ?? [],
      };
    })
  ),
  describing(describeCreatePrinter, createLine),
  describing(describeUpdatePrinter, changeLine),
  describing(describeDeletePrinter, deleteLine),
  describing(describeCreatePrinters, createManyLine),
  describing(describeDeletePrinters, deleteManyLine)
);
