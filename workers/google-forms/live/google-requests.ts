/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// The request bodies the fake knows, as Google documents them. The fake decodes each strictly, so
// a field Google does not have is refused, as Google refuses it.
import { Schema } from "effect";

// https://developers.google.com/workspace/forms/api/reference/rest/v1/forms/create#request-body
export const CreateBody = Schema.Struct({
  info: Schema.Struct({
    documentTitle: Schema.optionalKey(Schema.String),
    title: Schema.String,
  }),
});

// https://developers.google.com/workspace/forms/api/reference/rest/v1/forms/setPublishSettings#request-body
export const SetPublishSettings = Schema.Struct({
  publishSettings: Schema.Struct({
    publishState: Schema.Struct({
      isAcceptingResponses: Schema.Boolean,
      isPublished: Schema.Boolean,
    }),
  }),
  updateMask: Schema.optionalKey(Schema.Literals(["publishState", "*"])),
});

const Location = Schema.Struct({ index: Schema.Int });
const Item = Schema.Record(Schema.String, Schema.Unknown);

// https://developers.google.com/workspace/forms/api/reference/rest/v1/forms/request
export const Request = Schema.Union([
  Schema.Struct({
    updateFormInfo: Schema.Struct({
      info: Schema.Struct({
        description: Schema.optionalKey(Schema.String),
        title: Schema.optionalKey(Schema.String),
      }),
      updateMask: Schema.String,
    }),
  }),
  Schema.Struct({
    updateSettings: Schema.Struct({
      settings: Schema.Record(Schema.String, Schema.Unknown),
      updateMask: Schema.String,
    }),
  }),
  Schema.Struct({
    createItem: Schema.Struct({ item: Item, location: Location }),
  }),
  Schema.Struct({
    updateItem: Schema.Struct({
      item: Item,
      location: Location,
      updateMask: Schema.String,
    }),
  }),
  Schema.Struct({
    moveItem: Schema.Struct({
      newLocation: Location,
      originalLocation: Location,
    }),
  }),
  Schema.Struct({ deleteItem: Schema.Struct({ location: Location }) }),
]);
export type Request = typeof Request.Type;

// https://developers.google.com/workspace/forms/api/reference/rest/v1/forms/batchUpdate#request-body
export const BatchBody = Schema.Struct({
  includeFormInResponse: Schema.optionalKey(Schema.Boolean),
  requests: Schema.Array(Schema.Unknown),
  writeControl: Schema.optionalKey(
    Schema.Struct({ requiredRevisionId: Schema.String })
  ),
});

// https://developers.google.com/workspace/forms/api/reference/rest/v1/forms.watches/create#request-body
export const CreateWatch = Schema.Struct({
  watch: Schema.Struct({
    eventType: Schema.Literals(["SCHEMA", "RESPONSES"]),
    target: Schema.Struct({
      topic: Schema.Struct({ topicName: Schema.String }),
    }),
  }),
  watchId: Schema.optionalKey(Schema.String),
});
