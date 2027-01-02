// Custom user schemas: the Workspace's own fields on every user, such as an employee number.
// https://developers.google.com/workspace/admin/directory/reference/rest/v1/schemas
import { given } from "connect/service";
import { Effect, Schema } from "effect";
import { defineFunction, implement, serve } from "iii-effect";
import { refusing, requirePersonApproval } from "person-approval";
import { describeContract } from "person-approval/contract";

import {
  administers,
  asks,
  goneFrom,
  never,
  saysWhatGoes,
  showsWhole,
} from "./asks.ts";
import { refusedLine } from "./lines/said.ts";
import { createSchemaLine } from "./lines/workspace.ts";
import {
  account,
  all,
  ask,
  CUSTOMER,
  Done,
  Failure,
  reads,
  Segment,
} from "./shared.ts";
import { describing, takesAll } from "./takes.ts";

const Field = Schema.Struct({
  displayName: Schema.optionalKey(Schema.String),
  fieldId: Schema.optionalKey(Schema.String),
  fieldName: Schema.String,
  fieldType: Schema.Literals([
    "STRING",
    "INT64",
    "BOOL",
    "DOUBLE",
    "EMAIL",
    "PHONE",
    "DATE",
  ]),
  indexed: Schema.optionalKey(Schema.Boolean),
  multiValued: Schema.optionalKey(Schema.Boolean),
  numericIndexingSpec: Schema.optionalKey(
    Schema.Struct({
      maxValue: Schema.optionalKey(Schema.Finite),
      minValue: Schema.optionalKey(Schema.Finite),
    })
  ),
  readAccessType: Schema.optionalKey(
    Schema.Literals(["ADMINS_AND_SELF", "ALL_DOMAIN_USERS"])
  ),
});

export const UserSchema = Schema.Struct({
  displayName: Schema.optionalKey(Schema.String),
  fields: Schema.optionalKey(Schema.Array(Field)),
  schemaId: Schema.String,
  schemaName: Schema.String,
});

const SchemaKey = Segment.annotate({ description: "A schema's name or id." });
/** A new field: Google numbers it, and who can read it is always said. */
const { fieldId: _numbered, ...newField } = Field.fields;
const NewField = Schema.Struct({
  ...newField,
  readAccessType: Schema.Literals([
    "ADMINS_AND_SELF",
    "ALL_DOMAIN_USERS",
  ]).annotate({
    description:
      "Who reads its values: administrators and the user, or everyone in the domain.",
  }),
});
const FIELDS =
  "The schema's fields in Google's names (https://developers.google.com/workspace/admin/directory/reference/rest/v1/schemas#SchemaFieldSpec).";
/** The whole list a changed schema has, where who reads each field is never left to a default. */
const Fields = Schema.Array(
  Schema.Struct({
    ...Field.fields,
    readAccessType: NewField.fields.readAccessType,
  })
).annotate({
  description: `${FIELDS} It is the whole list: every field that stays is in it.`,
});

export const listSchemas = defineFunction({
  title: "List custom user fields",
  ...reads,
  description: "Lists the Workspace's custom user schemas and their fields.",
  error: Failure,
  id: "google-admin::schemas::list",
  input: Schema.Struct({ account }),
  output: Schema.Struct({ schemas: Schema.Array(UserSchema) }),
});

export const getSchema = defineFunction({
  title: "Show a set of custom user fields",
  ...reads,
  description: "Reads one custom user schema.",
  error: Failure,
  id: "google-admin::schemas::get",
  input: Schema.Struct({ account, schema: SchemaKey }),
  output: UserSchema,
});

export const createSchema = defineFunction({
  title: "Create custom user fields",
  ...asks(
    "google-admin::schemas::create",
    "Creates a custom user schema: fields every user can then carry, empty at first. Each field says who can read it."
  ),
  input: Schema.Struct({
    account,
    display_name: Schema.optionalKey(Schema.String),
    fields: Schema.Array(NewField).check(Schema.isMinLength(1)).annotate({
      description: FIELDS,
    }),
    name: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_]+$/u)),
  }).check(showsWhole(createSchemaLine)),
  output: UserSchema,
});
export const describeCreateSchema = describeContract(createSchema);

export const updateSchema = defineFunction({
  title: "Change custom user fields",
  ...administers("google-admin::schemas::update", {
    capability:
      "changing fields every user has, where a field that is left out goes with what everybody has in it",
    does: "Changes a custom user schema's display name or fields. Google takes fields as the whole list, so fields_gone names each that is left out, which goes with what every user has in it, and each field given says who can read it.",
    instead: "Directory > Users > More options > Manage custom attributes",
  }),
  input: Schema.Struct({
    account,
    display_name: Schema.optionalKey(Schema.String),
    fields: Schema.optionalKey(Fields),
    fields_gone: Schema.optionalKey(
      Schema.Array(Schema.String).annotate({
        description: goneFrom("fields", "the schema's fields, by fieldName,"),
      })
    ),
    schema: SchemaKey,
  }).check(
    saysWhatGoes(
      ({ fields, fields_gone }) => ({ given: fields, gone: fields_gone }),
      "fields and fields_gone"
    )
  ),
  output: UserSchema,
});
export const describeUpdateSchema = describeContract(updateSchema);

export const deleteSchema = defineFunction({
  title: "Delete custom user fields",
  ...administers("google-admin::schemas::delete", {
    capability: "deleting fields every user has, with their values",
    does: "Deletes a custom user schema and the values users had in it.",
    instead: "Directory > Users > More options > Manage custom attributes",
  }),
  input: Schema.Struct({ account, schema: SchemaKey }),
  output: Done,
});
export const describeDeleteSchema = describeContract(deleteSchema);

const BASE = `${CUSTOMER}/schemas`;

export const schemas = serve(
  implement(listSchemas, (input) =>
    ask(
      { account: input.account, path: BASE },
      Schema.Struct({ schemas: Schema.optionalKey(Schema.Array(UserSchema)) })
    ).pipe(Effect.flatMap((answer) => all("schemas", answer.schemas)))
  ),
  implement(getSchema, (input) =>
    ask(
      {
        account: input.account,
        params: { schema: input.schema },
        path: `${BASE}/{schema}`,
      },
      UserSchema
    )
  ),
  implement(createSchema, (input) =>
    Effect.gen(function* create() {
      yield* requirePersonApproval(createSchema);
      yield* takesAll(createSchema, input);
      return yield* ask(
        {
          account: input.account,
          body: given({
            displayName: input.display_name,
            fields: input.fields,
            schemaName: input.name,
          }),
          method: "POST",
          path: BASE,
        },
        UserSchema
      );
    })
  ),
  implement(
    updateSchema,
    refusing(updateSchema, () => never(updateSchema))
  ),
  implement(
    deleteSchema,
    refusing(deleteSchema, () => never(deleteSchema))
  ),
  describing(describeCreateSchema, createSchemaLine),
  describing(
    describeUpdateSchema,
    refusedLine("Change the fields every user has, and their values")
  ),
  describing(
    describeDeleteSchema,
    refusedLine("Delete fields every user has, and their values")
  )
);
