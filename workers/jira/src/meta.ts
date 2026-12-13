// What a person or an agent needs to know before writing: the sites, the projects, the issue
// types and fields a create takes, and the people an issue can be assigned to.
import { SiteLookup } from "atlassian";
import { Effect, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import {
  ChoiceNotFound,
  listCreateFields,
  listIssueTypes,
  listProjects,
  listSites,
  searchUsers,
} from "./contracts.ts";
import { isId, nameOf, User } from "./jira-shapes.ts";
import { service } from "./service.ts";
import { below, pageOf, preferredSite, siteOf } from "./site.ts";
import type { Where } from "./site.ts";

export const listSitesLive = implement(listSites, ({ account }) =>
  Effect.gen(function* listSitesHandler() {
    const lookup = yield* SiteLookup;
    // An API token account knows only the default_site, when one is set.
    return { sites: yield* lookup.list(account, yield* preferredSite) };
  })
);

export const listProjectsLive = implement(listProjects, (input) =>
  Effect.gen(function* listProjectsHandler() {
    const log = yield* EvlogLogger;
    const at = yield* siteOf(input);
    const startAt = input.start_at ?? 0;
    const page = yield* at
      .send({
        method: "GET",
        path: `${at.api}/project/search`,
        query: {
          maxResults: yield* pageOf(input.limit),
          query: input.query,
          startAt,
        },
      })
      .pipe(
        service.as(
          Schema.Struct({
            isLast: Schema.optionalKey(Schema.Boolean),
            values: Schema.Array(
              Schema.Struct({
                id: Schema.String,
                key: Schema.String,
                name: Schema.String,
                projectTypeKey: Schema.optionalKey(Schema.String),
              })
            ),
          })
        )
      );
    log.set({ jira: { projects: page.values.length } });
    return {
      next_start_at:
        page.isLast === false ? startAt + page.values.length : null,
      projects: page.values.map((project) => ({
        id: project.id,
        key: project.key,
        name: project.name,
        type: project.projectTypeKey ?? null,
      })),
    };
  })
);

type At = Effect.Success<ReturnType<typeof siteOf>>;

// Create metadata comes in pages of at most 200. All of them are read, up to a bound no real
// project reaches, so a list is never cut short without a word.
const PAGE = 200;
const MOST_PAGES = 10;

/** Every page of a create-metadata list, whichever name Jira gives the list. */
const allOf = <A>(at: At, where: Where, item: Schema.Codec<A, unknown>) =>
  Effect.gen(function* allPages() {
    const page = Schema.Struct({
      // Jira's documents name the lists issueTypes and fields; some sites answer values.
      fields: Schema.optionalKey(Schema.Array(item)),
      issueTypes: Schema.optionalKey(Schema.Array(item)),
      total: Schema.optionalKey(Schema.Int),
      values: Schema.optionalKey(Schema.Array(item)),
    });
    const all: A[] = [];
    for (let read = 0; read < MOST_PAGES; read += 1) {
      const got = yield* at
        .send({
          method: "GET",
          ...where,
          query: { maxResults: PAGE, startAt: all.length },
        })
        .pipe(service.as(page));
      const items = got.issueTypes ?? got.fields ?? got.values ?? [];
      all.push(...items);
      if (items.length === 0 || all.length >= (got.total ?? all.length)) {
        break;
      }
    }
    return all;
  });

const RawIssueType = Schema.Struct({
  description: Schema.optionalKey(Schema.String),
  id: Schema.String,
  name: Schema.String,
  subtask: Schema.optionalKey(Schema.Boolean),
});

const createMetaOf = (at: At, project: string): Where => ({
  params: { project },
  path: `${at.api}/issue/createmeta/{project}/issuetypes`,
});

const issueTypesOf = (at: At, project: string) =>
  allOf(at, createMetaOf(at, project), RawIssueType).pipe(
    Effect.map((types) =>
      types.map((type) => ({
        description:
          type.description === undefined || type.description === ""
            ? null
            : type.description,
        id: type.id,
        name: type.name,
        subtask: type.subtask ?? false,
      }))
    )
  );

export const listIssueTypesLive = implement(listIssueTypes, (input) =>
  Effect.gen(function* listIssueTypesHandler() {
    const at = yield* siteOf(input, { project: input.project });
    return { issue_types: yield* issueTypesOf(at, input.project) };
  })
);

const RawField = Schema.Struct({
  allowedValues: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        id: Schema.optionalKey(Schema.String),
        name: Schema.optionalKey(Schema.String),
        value: Schema.optionalKey(Schema.String),
      })
    )
  ),
  fieldId: Schema.String,
  hasDefaultValue: Schema.optionalKey(Schema.Boolean),
  name: Schema.String,
  required: Schema.Boolean,
  schema: Schema.optionalKey(
    Schema.Struct({
      items: Schema.optionalKey(Schema.String),
      type: Schema.String,
    })
  ),
});

// What a field holds, as Jira's schema says: string, user, array of option…
const typeOf = (schema: (typeof RawField.Type)["schema"]) => {
  if (schema === undefined) {
    return null;
  }
  return schema.items === undefined
    ? schema.type
    : `${schema.type} of ${schema.items}`;
};

export const listCreateFieldsLive = implement(listCreateFields, (input) =>
  Effect.gen(function* listCreateFieldsHandler() {
    const log = yield* EvlogLogger;
    const at = yield* siteOf(input, { project: input.project });
    let typeId = input.issue_type;
    if (!isId(typeId)) {
      const types = yield* issueTypesOf(at, input.project);
      const wanted = typeId.toLowerCase();
      const found = types.find((type) => type.name.toLowerCase() === wanted);
      if (found === undefined) {
        return yield* new ChoiceNotFound({
          available: types.map((type) => type.name),
          given: input.issue_type,
          what: `issue type in ${input.project}`,
        });
      }
      typeId = found.id;
    }
    const found = yield* allOf(
      at,
      below(createMetaOf(at, input.project), "/{typeId}", { typeId }),
      RawField
    );
    const fields = found.map((field) => ({
      allowed_values:
        field.allowedValues === undefined
          ? null
          : field.allowedValues.flatMap((value) =>
              value.id === undefined
                ? []
                : [
                    {
                      id: value.id,
                      name: value.name ?? value.value ?? value.id,
                    },
                  ]
            ),
      has_default: field.hasDefaultValue ?? false,
      id: field.fieldId,
      name: field.name,
      required: field.required,
      type: typeOf(field.schema),
    }));
    log.set({ jira: { fields: fields.length } });
    return { fields };
  })
);

export const searchUsersLive = implement(searchUsers, (input) =>
  Effect.gen(function* searchUsersHandler() {
    const log = yield* EvlogLogger;
    const at = yield* siteOf(input);
    const found = yield* at
      .send({
        method: "GET",
        path: `${at.api}/user/search`,
        query: { maxResults: yield* pageOf(input.limit), query: input.query },
      })
      .pipe(
        service.as(
          Schema.Array(
            Schema.Struct({
              ...User.fields,
              active: Schema.optionalKey(Schema.Boolean),
            })
          )
        )
      );
    log.set({ jira: { users: found.length } });
    return {
      users: found.map((user) => ({
        ...nameOf(user),
        active: user.active ?? true,
      })),
    };
  })
);
