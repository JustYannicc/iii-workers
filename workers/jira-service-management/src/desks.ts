// Service desks, their request types, and the fields a request type asks for.
import { Effect, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import {
  listRequestFields,
  listRequestTypes,
  listServiceDesks,
} from "./contracts/requests.ts";
import { service } from "./service.ts";
import { nextOf, pageOfItems } from "./shapes.ts";
import { LOG, pageOf, siteOf } from "./site.ts";

export const listServiceDesksLive = implement(listServiceDesks, (input) =>
  Effect.gen(function* listServiceDesksHandler() {
    const log = yield* EvlogLogger;
    const at = yield* siteOf(input);
    const page = yield* at
      .send({
        method: "GET",
        path: `${at.api}/servicedesk`,
        query: { limit: yield* pageOf(input.limit), start: input.start },
      })
      .pipe(
        service.as(
          pageOfItems(
            Schema.Struct({
              id: Schema.String,
              projectKey: Schema.String,
              projectName: Schema.String,
            })
          )
        )
      );
    log.set({ [LOG]: { service_desks: page.values.length } });
    return {
      next_start: nextOf(page),
      service_desks: page.values.map((desk) => ({
        id: desk.id,
        project_key: desk.projectKey,
        project_name: desk.projectName,
      })),
    };
  })
);

export const listRequestTypesLive = implement(listRequestTypes, (input) =>
  Effect.gen(function* listRequestTypesHandler() {
    const at = yield* siteOf(input, { service_desk: input.service_desk_id });
    const page = yield* at
      .send({
        method: "GET",
        params: { service_desk_id: input.service_desk_id },
        path: `${at.api}/servicedesk/{service_desk_id}/requesttype`,
        query: {
          limit: yield* pageOf(input.limit),
          searchQuery: input.query,
          start: input.start,
        },
      })
      .pipe(
        service.as(
          pageOfItems(
            Schema.Struct({
              description: Schema.optionalKey(Schema.String),
              id: Schema.String,
              name: Schema.String,
            })
          )
        )
      );
    return {
      next_start: nextOf(page),
      request_types: page.values.map((type) => ({
        description:
          type.description === undefined || type.description === ""
            ? null
            : type.description,
        id: type.id,
        name: type.name,
      })),
    };
  })
);

export const listRequestFieldsLive = implement(listRequestFields, (input) =>
  Effect.gen(function* listRequestFieldsHandler() {
    const at = yield* siteOf(input, {
      request_type: input.request_type_id,
      service_desk: input.service_desk_id,
    });
    const found = yield* at
      .send({
        method: "GET",
        params: {
          service_desk_id: input.service_desk_id,
          request_type_id: input.request_type_id,
        },
        path: `${at.api}/servicedesk/{service_desk_id}/requesttype/{request_type_id}/field`,
      })
      .pipe(
        service.as(
          Schema.Struct({
            requestTypeFields: Schema.Array(
              Schema.Struct({
                fieldId: Schema.String,
                jiraSchema: Schema.optionalKey(
                  Schema.Struct({
                    items: Schema.optionalKey(Schema.String),
                    type: Schema.optionalKey(Schema.String),
                  })
                ),
                name: Schema.String,
                required: Schema.Boolean,
                validValues: Schema.optionalKey(
                  Schema.Array(
                    Schema.Struct({
                      label: Schema.String,
                      value: Schema.String,
                    })
                  )
                ),
              })
            ),
          })
        )
      );
    return {
      fields: found.requestTypeFields.map((field) => ({
        id: field.fieldId,
        name: field.name,
        required: field.required,
        type:
          field.jiraSchema?.items === undefined
            ? (field.jiraSchema?.type ?? null)
            : `${field.jiraSchema.type ?? "array"} of ${field.jiraSchema.items}`,
        valid_values: field.validValues ?? [],
      })),
    };
  })
);
