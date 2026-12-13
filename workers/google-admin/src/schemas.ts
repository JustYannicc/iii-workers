// Custom user schemas: the Workspace's own fields on every user, such as an employee number.
// https://developers.google.com/workspace/admin/directory/reference/rest/v1/schemas
import { Effect, Schema } from "effect";
import { defineFunction, implement, serve } from "iii-effect";

import {
  account,
  act,
  all,
  ask,
  CUSTOMER,
  Done,
  Failure,
  reads,
  Segment,
  writes,
} from "./shared.ts";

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
const Fields = Schema.Array(Field).annotate({
  description:
    "The schema's fields in Google's names (https://developers.google.com/workspace/admin/directory/reference/rest/v1/schemas#SchemaFieldSpec).",
});

export const listSchemas = defineFunction({
  ...reads,
  description: "Lists the Workspace's custom user schemas and their fields.",
  error: Failure,
  id: "google-admin::schemas::list",
  input: Schema.Struct({ account }),
  output: Schema.Struct({ schemas: Schema.Array(UserSchema) }),
});

export const getSchema = defineFunction({
  ...reads,
  description: "Reads one custom user schema.",
  error: Failure,
  id: "google-admin::schemas::get",
  input: Schema.Struct({ account, schema: SchemaKey }),
  output: UserSchema,
});

export const createSchema = defineFunction({
  ...writes,
  description:
    "Creates a custom user schema: fields every user can then carry.",
  error: Failure,
  id: "google-admin::schemas::create",
  input: Schema.Struct({
    account,
    display_name: Schema.optionalKey(Schema.String),
    fields: Fields,
    name: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_]+$/u)),
  }),
  output: UserSchema,
});

export const updateSchema = defineFunction({
  ...writes,
  description:
    "Changes a custom user schema's display name or fields (fields given replace the old).",
  error: Failure,
  id: "google-admin::schemas::update",
  input: Schema.Struct({
    account,
    display_name: Schema.optionalKey(Schema.String),
    fields: Schema.optionalKey(Fields),
    schema: SchemaKey,
  }),
  output: UserSchema,
});

export const deleteSchema = defineFunction({
  ...writes,
  description: "Deletes a custom user schema and the values users had in it.",
  error: Failure,
  id: "google-admin::schemas::delete",
  input: Schema.Struct({ account, schema: SchemaKey }),
  output: Done,
});

const BASE = `${CUSTOMER}/schemas`;

const body = (input: {
  readonly display_name?: string;
  readonly fields?: typeof Fields.Type;
  readonly name?: string;
}) => ({
  ...(input.display_name === undefined
    ? {}
    : { displayName: input.display_name }),
  ...(input.fields === undefined ? {} : { fields: input.fields }),
  ...(input.name === undefined ? {} : { schemaName: input.name }),
});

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
    ask(
      { account: input.account, body: body(input), method: "POST", path: BASE },
      UserSchema
    )
  ),
  implement(updateSchema, (input) =>
    ask(
      {
        account: input.account,
        body: body(input),
        method: "PATCH",
        params: { schema: input.schema },
        path: `${BASE}/{schema}`,
      },
      UserSchema
    )
  ),
  implement(deleteSchema, (input) =>
    act({
      account: input.account,
      method: "DELETE",
      params: { schema: input.schema },
      path: `${BASE}/{schema}`,
    })
  )
);
