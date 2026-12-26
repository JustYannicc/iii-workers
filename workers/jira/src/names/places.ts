// What the places around issues are called at Jira now: projects, versions, components, boards,
// sprints, filters, dashboards, plans, and what is in them.
import { listAt, one, several, textAt, textsAt } from "atlassian";
import type { Given } from "atlassian";
import { Effect, Schema } from "effect";

import { service } from "../service.ts";
import { AGILE, API } from "../site.ts";
import {
  Named,
  all,
  idAt,
  known,
  namedAt,
  sharedNameAt,
  text,
} from "./reads.ts";
import type { Fails, Needs, Reads, Site } from "./reads.ts";

const readVersion = (at: Site, version: string) =>
  at.send({
    method: "GET",
    params: { version },
    path: `${API}/version/{version}`,
  });
const readComponent = (at: Site, component: string) =>
  at.send({
    method: "GET",
    params: { component },
    path: `${API}/component/{component}`,
  });
export const readProject = (at: Site, project: string) =>
  at.send({
    method: "GET",
    params: { project },
    path: `${API}/project/{project}`,
  });

export const projectName = namedAt("The project's name.", readProject);

export const versionName = namedAt("The version's name.", readVersion);

export const componentName = namedAt("The component's name.", readComponent);

export const boardName = sharedNameAt("The board's name.", (at, board) =>
  at.send({
    method: "GET",
    params: { board },
    path: `${AGILE}/board/{board}`,
  })
);

export const sprintName = sharedNameAt("The sprint's name.", (at, sprint) =>
  at.send({
    method: "GET",
    params: { sprint },
    path: `${AGILE}/sprint/{sprint}`,
  })
);

export const filterName = sharedNameAt("The filter's name.", (at, filter) =>
  at.send({
    method: "GET",
    params: { filter },
    path: `${API}/filter/{filter}`,
  })
);

export const dashboardName = sharedNameAt(
  "The dashboard's name.",
  (at, dashboard) =>
    at.send({
      method: "GET",
      params: { dashboard },
      path: `${API}/dashboard/{dashboard}`,
    })
);

export const roleName = namedAt("The project role's name.", (at, role) =>
  at.send({ method: "GET", params: { role }, path: `${API}/role/{role}` })
);

export const categoryName = sharedNameAt(
  "The category's name.",
  (at, category) =>
    at.send({
      method: "GET",
      params: { category },
      path: `${API}/projectCategory/{category}`,
    })
);

export const planName = sharedNameAt("The plan's name.", (at, plan) =>
  at.send({
    method: "GET",
    params: { plan },
    path: `${API}/plans/plan/{plan}`,
  })
);

const InProject = Schema.Struct({
  projectId: Schema.optionalKey(Schema.NullOr(Schema.Int)),
});

/** The name of the project a version or a component is in. */
const projectAround = (
  what: string,
  read: (at: Site, id: string) => ReturnType<Site["send"]>
) =>
  one<Site, Fails, Needs>({
    description: `The name of the project the ${what} is in.`,
    of: [],
    read: (given, at) =>
      Effect.gen(function* readProjectAround() {
        const id = idAt(given, "id") || idAt(given, "versionId");
        const { projectId } = yield* read(at, id).pipe(service.as(InProject));
        if (projectId === undefined || projectId === null) {
          return;
        }
        const { name } = yield* readProject(at, String(projectId)).pipe(
          service.as(Named)
        );
        return known(name);
      }),
  });

export const versionProject = projectAround("version", readVersion);

export const componentProject = projectAround("component", readComponent);

export const gadgetTitle: Reads = one({
  description: "The gadget's title.",
  of: [],
  read: (given, at) =>
    at
      .send({
        method: "GET",
        params: { dashboard: idAt(given, "dashboardId") },
        path: `${API}/dashboard/{dashboard}/gadget`,
      })
      .pipe(
        service.as(
          Schema.Struct({
            gadgets: Schema.optionalKey(
              Schema.NullOr(
                Schema.Array(
                  Schema.Struct({
                    id: Schema.optionalKey(Schema.NullOr(Schema.Int)),
                    title: text,
                  })
                )
              )
            ),
          })
        ),
        Effect.map(({ gadgets }) =>
          known(
            gadgets?.find(({ id }) => String(id) === idAt(given, "gadgetId"))
              ?.title
          )
        )
      ),
});

export const teamName: Reads = one({
  description: "The team's name.",
  of: [],
  read: (given, at) =>
    at
      .send({
        method: "GET",
        params: {
          plan: idAt(given, "planId"),
          team: idAt(given, "planOnlyTeamId"),
        },
        path: `${API}/plans/plan/{plan}/team/planonly/{team}`,
      })
      .pipe(
        service.as(Named),
        Effect.map(({ name }) => known(name))
      ),
});

export const relatedTitle = (field: string): Reads =>
  one({
    description: "What the link of the version is called now.",
    of: [],
    read: (given, at) =>
      at
        .send({
          method: "GET",
          params: { version: idAt(given, "id") || idAt(given, "versionId") },
          path: `${API}/version/{version}/relatedwork`,
        })
        .pipe(
          service.as(
            Schema.Array(Schema.Struct({ relatedWorkId: text, title: text }))
          ),
          Effect.map((works) =>
            known(
              works.find((work) => work.relatedWorkId === idAt(given, field))
                ?.title
            )
          )
        ),
  });

/** The one dashboard `bulk-edit-dashboards` takes at a time. */
export const theDashboard = (given: Given) =>
  textsAt(given, "body", "entityIds")[0] ?? "";
export const theDashboardName: Reads = one({
  description: "The dashboard's name.",
  of: [],
  read: (given, at) =>
    at
      .send({
        method: "GET",
        params: { dashboard: theDashboard(given) },
        path: `${API}/dashboard/{dashboard}`,
      })
      .pipe(
        service.as(Named),
        Effect.map(({ name }) => known(name))
      ),
});

/** What the boards, projects and filters a plan draws on are called, in the order of the call. */
export const sourceNames: Reads = several({
  count: (given) => listAt(given, "body", "issueSources").length,
  description:
    "The name of each board, project or filter it draws on, in the order of the call.",
  of: [],
  read: (given, at) =>
    Effect.forEach(listAt(given, "body", "issueSources"), (source) => {
      const id = textAt(source, "value") ?? "";
      const type = textAt(source, "type");
      const found = {
        Board: () =>
          at.send({
            method: "GET",
            params: { board: id },
            path: `${AGILE}/board/{board}`,
          }),
        Filter: () =>
          at.send({
            method: "GET",
            params: { filter: id },
            path: `${API}/filter/{filter}`,
          }),
        Project: () => readProject(at, id),
      };
      return type === "Board" || type === "Filter" || type === "Project"
        ? found[type]().pipe(
            service.as(Named),
            Effect.map(({ name }) => known(name))
          )
        : Effect.succeed(undefined);
    }).pipe(Effect.map(all)),
});

const Counted = Schema.Struct({
  values: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      insight: Schema.optionalKey(
        Schema.NullOr(
          Schema.Struct({
            totalIssueCount: Schema.optionalKey(Schema.NullOr(Schema.Int)),
          })
        )
      ),
    })
  ),
});
/**
 * How many issues a project holds, all of them deleted with it. Atlassian documents the count for the
 * search alone. It is asked by id: a key can be an old one, and is looked up first.
 */
export const issueCount: Reads = one({
  description:
    "How many issues it holds, as insight.totalIssueCount of jira::api::search-projects with expand insight.",
  instead:
    "a person deletes it in Jira's settings, under Projects: Jira does not say how many issues go with it",
  of: [],
  read: (given, at) =>
    Effect.gen(function* countsIssues() {
      const { id } = yield* readProject(at, idAt(given, "projectIdOrKey")).pipe(
        service.as(Schema.Struct({ id: Schema.String }))
      );
      const { values } = yield* at
        .send({
          method: "GET",
          // An archived one can be deleted too; one in the bin is deleted already.
          path: `${API}/project/search?status=live&status=archived`,
          query: { expand: "insight", id },
        })
        .pipe(service.as(Counted));
      const count = values.find((project) => project.id === id)?.insight
        ?.totalIssueCount;
      return count === undefined || count === null ? undefined : String(count);
    }),
});

export const mailAddress: Reads = one({
  description: "The address the project's mails come from now.",
  of: [],
  read: (given, at) =>
    at
      .send({
        method: "GET",
        params: { project: idAt(given, "projectId") },
        path: `${API}/project/{project}/email`,
      })
      .pipe(
        service.as(Schema.Struct({ emailAddress: text })),
        Effect.map(({ emailAddress }) => known(emailAddress))
      ),
});

export const taskNow: Reads = one({
  description: "What Jira says the background job does (jira::api::get-task).",
  of: [],
  read: (given, at) =>
    at
      .send({
        method: "GET",
        params: { task: idAt(given, "taskId") },
        path: `${API}/task/{task}`,
      })
      .pipe(
        service.as(Schema.Struct({ description: text })),
        Effect.map(({ description }) => known(description))
      ),
});
