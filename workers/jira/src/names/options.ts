// What the choices of a custom field are called, and how far they reach: a field's choices belong to
// a context, which covers some projects or all of them. And what a project template is called, and
// the project it is made from.
import { one, several, textAt, textsAt } from "atlassian";
import type { Given } from "atlassian";
import { Effect, Schema } from "effect";

import { service } from "../service.ts";
import { API } from "../site.ts";
import { readProject } from "./places.ts";
import { all, idAt, known, Named, text } from "./reads.ts";
import type { Fails, Needs, Reads, Site } from "./reads.ts";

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

/**
 * Said in place of projects by a context that covers every one without a context of its own, made
 * later ones included.
 */
export const ALL_PROJECTS = "ALL PROJECTS";
/** More projects than a line has room for; their names are not even looked up. */
const MOST_PROJECTS = 30;
export const tooManyProjects = (given: Given) =>
  textsAt(given, "names", "projects").length > MOST_PROJECTS
    ? `the choices are for more than ${MOST_PROJECTS} projects, and no line can name them all: change them in Jira`
    : undefined;

/** The one project a team-managed field belongs to, whatever its context says of others. */
const ownProject = (at: Site, field: string) =>
  at.send({ method: "GET", path: `${API}/field` }).pipe(
    service.as(
      Schema.Array(
        Schema.Struct({
          id: text,
          scope: Schema.optionalKey(
            Schema.NullOr(
              Schema.Struct({
                project: Schema.optionalKey(
                  Schema.NullOr(Schema.Struct({ id: text }))
                ),
              })
            )
          ),
        })
      )
    ),
    Effect.map((fields) =>
      known(fields.find(({ id }) => id === field)?.scope?.project?.id)
    )
  );

const context = (given: Given) => ({
  context: idAt(given, "contextId"),
  field: idAt(given, "fieldId"),
});

const projectCalled = (at: Site, id: string) =>
  readProject(at, id).pipe(
    service.as(Named),
    Effect.map(({ name }) => known(name))
  );
/** `Website (WEB)`: with the key beside it, which no other project has, a long name can be cut. */
const projectWithKey = (at: Site, id: string) =>
  readProject(at, id).pipe(
    service.as(Schema.Struct({ key: text, name: text })),
    Effect.map(({ key, name }) =>
      known(key) === undefined || known(name) === undefined
        ? undefined
        : `${name} (${key})`
    )
  );

/** The projects the choices are for. */
export const coveredProjects: Reads = several({
  description: `The name and key of each project the context covers, as in: Website (WEB) (jira::api::get-project-context-mapping), or "${ALL_PROJECTS}" alone when it is global (isGlobalContext of jira::api::get-contexts-for-field); a global one of a team-managed field is for the one project of its scope (jira::api::get-fields).`,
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
        const own = yield* ownProject(at, field);
        return own === undefined
          ? [ALL_PROJECTS]
          : all([yield* projectWithKey(at, own)]);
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
      // Too many to name: their ids, which no call carries, so it is held to be another list.
      return ids === undefined || ids.length > MOST_PROJECTS
        ? ids
        : all(yield* Effect.all(ids.map((id) => projectWithKey(at, id))));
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

/** Every choice of the context, first those of the first step, in the order Jira shows them. */
const everyOption = (at: Site, given: Given) =>
  everyPage(
    at,
    {
      params: context(given),
      path: `${API}/field/{field}/context/{context}/option`,
    },
    Option
  );

const BELOW = " > ";
/** What the choice above this one is called; empty for one of the first step. */
const aboveOf = (at: Site, given: Given, option: typeof Option.Type) => {
  const above = known(option.optionId);
  return above === undefined
    ? Effect.succeed("")
    : optionAt(at, given, above).pipe(
        Effect.map((found) => known(found?.value))
      );
};
/** A choice with the one it stands under: `Germany > Other`, since France can have an "Other" too. */
const calledAt = (at: Site, given: Given, id: string) =>
  Effect.gen(function* readsChoice() {
    const found = yield* optionAt(at, given, id);
    const value = known(found?.value);
    if (found === undefined || value === undefined) {
      return;
    }
    const above = yield* aboveOf(at, given, found);
    if (above === undefined) {
      return;
    }
    return above === "" ? value : `${above}${BELOW}${value}`;
  });

/** What the choices whose ids `ids` finds in a call are called now, in that order. */
export const optionNames = (ids: (given: Given) => readonly string[]): Reads =>
  several({
    count: (given) => ids(given).length,
    description:
      "What each choice the call names by its id is called now, in the order of the call (value of jira::api::get-options-for-context); one that stands under another (its optionId) with that one ahead, as in: Germany > Other. Left out when it names none.",
    of: [],
    read: (given, at) =>
      Effect.all(ids(given).map((id) => calledAt(at, given, id))).pipe(
        Effect.map(all)
      ),
  });

/** Under which choice those a call moves stand: they move among those there, not in the whole field. */
export const parentOf = (ids: (given: Given) => readonly string[]): Reads =>
  one({
    description:
      "The choice the moved ones stand under, by its name; empty when they are of the first step. All of them stand under the same.",
    of: [],
    read: (given, at) =>
      Effect.gen(function* readsParent() {
        const found = yield* Effect.all(
          ids(given).map((id) => optionAt(at, given, id))
        );
        const [first] = found;
        return first === undefined ||
          found.some(
            (each) =>
              each === undefined ||
              known(each.optionId) !== known(first.optionId)
          )
          ? undefined
          : yield* aboveOf(at, given, first);
      }),
  });

/** The choices under those a call switches off: Atlassian does not say what becomes of them. */
export const namesBelow = (ids: (given: Given) => readonly string[]): Reads => {
  const found = several<Site, Fails, Needs>({
    description:
      "Each choice that stands under one the call switches off (optionId), as in: Germany > Other; left out when there is none.",
    of: [],
    read: (given, at) =>
      everyOption(at, given).pipe(
        Effect.map((options) => {
          const off = ids(given);
          const above = new Map(options?.map(({ id, value }) => [id, value]));
          return (
            options &&
            all(
              options.flatMap(({ optionId, value }) =>
                off.includes(known(optionId) ?? "")
                  ? [
                      all([
                        known(above.get(known(optionId) ?? "")),
                        known(value),
                      ])?.join(BELOW),
                    ]
                  : []
              )
            )
          );
        })
      ),
  });
  return {
    ...found,
    needs: (given) => (ids(given).length === 0 ? 0 : undefined),
  };
};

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

/**
 * The choices beside those a call moves, in the order Jira shows them now, as the move that puts
 * them back: Jira moves those under one choice, or those of the first step, and never both at once.
 */
export const orderNow =
  (ids: (given: Given) => readonly string[]) => (given: Given, at: Site) =>
    everyOption(at, given).pipe(
      Effect.map((options) => {
        const moved = options?.find(({ id }) => id === ids(given)[0]);
        return (
          moved &&
          options?.flatMap(({ id, optionId }) =>
            known(optionId) === known(moved.optionId) ? [id] : []
          )
        );
      }),
      // A list that stops before its end is no order to go back to: nothing is moved then.
      Effect.flatMap((order) =>
        Effect.succeed(order).pipe(service.as(Schema.Array(Schema.String)))
      ),
      Effect.map((customFieldOptionIds) => ({
        customFieldOptionIds,
        position: "First",
      }))
    );

const Template = Schema.Struct({
  liveTemplateProjectIdReference: Schema.optionalKey(Schema.NullOr(Schema.Int)),
  name: text,
  projectTemplateKey: Schema.optionalKey(
    Schema.NullOr(Schema.Struct({ key: text }))
  ),
});
/** The template of the call's key; undefined when Jira answers another, or does not say which. */
const templateAt = (at: Site, given: Given) =>
  at
    .send({
      method: "GET",
      path: `${API}/project-template/live-template`,
      query: { templateKey: textAt(given, "templateKey") },
    })
    .pipe(
      service.as(Template),
      Effect.map((found) =>
        found.projectTemplateKey?.key === textAt(given, "templateKey")
          ? found
          : undefined
      )
    );

export const templateName: Reads = one({
  description: "The template's name (jira::api::live-template).",
  of: [],
  read: (given, at) =>
    templateAt(at, given).pipe(Effect.map((found) => known(found?.name))),
});

/** The project a template is made from; a snapshot may name none. */
export const templateProject: Reads = one({
  description:
    "The name of the project the template is made from (liveTemplateProjectIdReference of jira::api::live-template); empty when Jira names none.",
  of: [],
  read: (given, at) =>
    Effect.gen(function* readsTemplateProject() {
      const found = yield* templateAt(at, given);
      const project = found?.liveTemplateProjectIdReference ?? undefined;
      if (project === undefined) {
        return found === undefined ? undefined : "";
      }
      return yield* projectCalled(at, String(project));
    }),
});
