// What the choices of a custom field are called, and how far they reach: a field's choices belong to
// a context, which covers some projects or all of them. And what a project template is called, and
// the project it is made from.
import { one, several, textAt } from "atlassian";
import type { Given } from "atlassian";
import { Effect, Schema } from "effect";

import { service } from "../service.ts";
import { API } from "../site.ts";
import { readProject } from "./places.ts";
import { all, idAt, known, Named, text } from "./reads.ts";
import type { Reads, Site } from "./reads.ts";

/** Every value of a list Jira answers page by page; undefined when it stops before its end. */
const everyPage = <A>(
  at: Site,
  request: {
    readonly params: Readonly<Record<string, string>>;
    readonly path: string;
    readonly query?: Readonly<Record<string, string>>;
  },
  each: Schema.Codec<A, unknown>
) =>
  Effect.gen(function* readsPages() {
    const found: A[] = [];
    for (;;) {
      const { isLast, values } = yield* at
        .send({
          ...request,
          method: "GET",
          query: {
            ...request.query,
            maxResults: 100,
            startAt: found.length,
          },
        })
        .pipe(
          service.as(
            Schema.Struct({
              isLast: Schema.Boolean,
              values: Schema.Array(each),
            })
          )
        );
      found.push(...values);
      if (isLast) {
        return found;
      }
      if (values.length === 0) {
        return;
      }
    }
  });

/** The custom field a call names; two can have one name, so the line has its id too. */
export const theFieldName: Reads = one({
  description: "The custom field's name (jira::api::get-fields).",
  of: [],
  read: (given, at) =>
    at.send({ method: "GET", path: `${API}/field` }).pipe(
      service.as(Schema.Array(Schema.Struct({ id: text, name: text }))),
      Effect.map((fields) =>
        known(fields.find(({ id }) => id === idAt(given, "fieldId"))?.name)
      )
    ),
});

/** Said in place of projects by a context that covers every one, made later ones included. */
export const ALL_PROJECTS = "ALL PROJECTS";
/** More projects than a line has room for; their names are not even looked up. */
const TOO_MANY = 30;

const context = (given: Given) => ({
  context: idAt(given, "contextId"),
  field: idAt(given, "fieldId"),
});

/** The projects the choices are for. */
export const coveredProjects: Reads = several({
  description: `The name of each project the context covers (jira::api::get-project-context-mapping), or "${ALL_PROJECTS}" alone when it is global (isGlobalContext of jira::api::get-contexts-for-field).`,
  of: ["contextId"],
  read: (given, at) =>
    Effect.gen(function* readsCovered() {
      const { context: contextId, field } = context(given);
      const contexts = yield* everyPage(
        at,
        {
          params: { field },
          path: `${API}/field/{field}/context`,
          query: { contextId },
        },
        Schema.Struct({
          id: text,
          isGlobalContext: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
        })
      );
      const isGlobal =
        contexts?.find(({ id }) => id === contextId)?.isGlobalContext ??
        undefined;
      if (isGlobal === undefined) {
        return;
      }
      if (isGlobal) {
        return [ALL_PROJECTS];
      }
      const covered = yield* everyPage(
        at,
        {
          params: { field },
          path: `${API}/field/{field}/context/projectmapping`,
          query: { contextId },
        },
        Schema.Struct({ contextId: text, projectId: text })
      );
      const ids =
        covered &&
        all(
          covered.map((each) =>
            each.contextId === contextId ? known(each.projectId) : undefined
          )
        );
      return ids === undefined || ids.length > TOO_MANY
        ? undefined
        : all(
            yield* Effect.all(
              ids.map((id) =>
                readProject(at, id).pipe(
                  service.as(Named),
                  Effect.map(({ name }) => known(name))
                )
              )
            )
          );
    }),
});

const Option = Schema.Struct({
  disabled: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
  id: Schema.String,
  optionId: text,
  value: text,
});

/** One choice of the context by its id; undefined when it has none of that id. */
const optionAt = (at: Site, given: Given, optionId: string) =>
  everyPage(
    at,
    {
      params: context(given),
      path: `${API}/field/{field}/context/{context}/option`,
      query: { optionId },
    },
    Option
  ).pipe(Effect.map((found) => found?.find(({ id }) => id === optionId)));

/** What the choices whose ids `ids` finds in a call are called now, in that order. */
export const optionNames = (ids: (given: Given) => readonly string[]): Reads =>
  several({
    count: (given) => ids(given).length,
    description:
      "What each choice the call names by its id is called now, in the order of the call (value of jira::api::get-options-for-context); left out when it names none.",
    of: [],
    read: (given, at) =>
      Effect.all(ids(given).map((id) => optionAt(at, given, id))).pipe(
        Effect.map((found) => all(found.map((each) => known(each?.value))))
      ),
  });

/** The choices a call changes as they are, in the shape that puts them back. */
export const optionsNow =
  (ids: (given: Given) => readonly string[]) => (given: Given, at: Site) =>
    Effect.all(
      ids(given).map((id) =>
        optionAt(at, given, id).pipe(
          Effect.flatMap((found) =>
            // One that is not there, or not said whole, stops the change.
            Effect.succeed({
              disabled: found?.disabled,
              id: found?.id,
              value: found?.value,
            }).pipe(
              service.as(
                Schema.Struct({
                  disabled: Schema.Boolean,
                  id: Schema.String,
                  value: Schema.String,
                })
              )
            )
          )
        )
      )
    ).pipe(Effect.map((options) => ({ options })));

/** Every choice of the context by its id, in the order Jira shows them now. */
export const orderNow = (given: Given, at: Site) =>
  everyPage(
    at,
    {
      params: context(given),
      path: `${API}/field/{field}/context/{context}/option`,
    },
    Option
  ).pipe(
    // A list that stops before its end is no order to go back to: nothing is moved then.
    Effect.flatMap((options) =>
      Effect.succeed(options).pipe(service.as(Schema.Array(Option)))
    ),
    Effect.map((options) => ({
      customFieldOptionIds: options.map(({ id }) => id),
    }))
  );

const Template = Schema.Struct({
  liveTemplateProjectIdReference: Schema.optionalKey(Schema.NullOr(Schema.Int)),
  name: text,
});
const templateAt = (at: Site, given: Given) =>
  at
    .send({
      method: "GET",
      path: `${API}/project-template/live-template`,
      query: { templateKey: textAt(given, "templateKey") },
    })
    .pipe(service.as(Template));

export const templateName: Reads = one({
  description: "The template's name (jira::api::live-template).",
  of: [],
  read: (given, at) =>
    templateAt(at, given).pipe(Effect.map(({ name }) => known(name))),
});

/** The project a template is made from; one that names none cannot be told apart, and stays. */
export const templateProject: Reads = one({
  description:
    "The name of the project the template is made from (liveTemplateProjectIdReference of jira::api::live-template).",
  of: [],
  read: (given, at) =>
    Effect.gen(function* readsTemplateProject() {
      const { liveTemplateProjectIdReference: project } = yield* templateAt(
        at,
        given
      );
      if (project === undefined || project === null) {
        return;
      }
      const { name } = yield* readProject(at, String(project)).pipe(
        service.as(Named)
      );
      return known(name);
    }),
});
