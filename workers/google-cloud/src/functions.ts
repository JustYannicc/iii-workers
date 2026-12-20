import { given } from "connect/service";
import { Effect, Schema } from "effect";
import { EvlogLogger, implement, serve } from "iii-effect";

import {
  createProject,
  enableServices,
  getOperation,
  getProject,
  getService,
  listProjects,
  listServices,
  OperationFields,
  Project,
  ProjectName,
  Service,
} from "./contracts.ts";
import { setupOAuthClientsLive } from "./oauth.ts";
import { creation, enabling, projects, services } from "./service.ts";
import { settings } from "./settings.ts";

// Google omits empty repeated fields and the default false value of done.
const ProjectPage = Schema.Struct({
  nextPageToken: Schema.optionalKey(Schema.String),
  projects: Schema.optionalKey(Schema.Array(Project)),
});
const ServicePage = Schema.Struct({
  nextPageToken: Schema.optionalKey(Schema.String),
  services: Schema.optionalKey(Schema.Array(Service)),
});
const Operation = Schema.Struct({
  ...OperationFields,
  done: Schema.optionalKey(Schema.Boolean),
});

const nextToken = (token: string | undefined) =>
  token === "" ? null : (token ?? null);

const listProjectsLive = implement(
  listProjects,
  ({ account, limit, page_token, query }) =>
    Effect.gen(function* search() {
      const log = yield* EvlogLogger;
      const pageSize = limit ?? (yield* settings.get).pageSize;
      const page = yield* projects
        .send({
          account,
          method: "GET",
          path: "/v3/projects:search",
          query: { pageSize, pageToken: page_token, query },
        })
        .pipe(projects.as(ProjectPage));
      const found = page.projects ?? [];
      log.set({ cloud: { projects: found.length } });
      return {
        projects: found,
        next_page_token: nextToken(page.nextPageToken),
      };
    })
);

const getProjectLive = implement(getProject, ({ account, project_id }) =>
  Effect.gen(function* get() {
    const log = yield* EvlogLogger;
    log.set({ cloud: { project_id } });
    const project = yield* projects
      .send({
        account,
        method: "GET",
        params: { project: project_id },
        path: "/v3/projects/{project}",
      })
      .pipe(projects.as(Project));
    log.set({ cloud: { state: project.state } });
    return project;
  })
);

// Service Usage takes a project number. For an ID, verify the resource
// returned by Resource Manager belongs to that ID before any write.
const numberOf = Effect.fn("google-cloud.numberOf")(function* numberOf(
  account: string | undefined,
  project: string
) {
  if (/^[0-9]+$/u.test(project)) {
    return project;
  }
  const found = yield* projects
    .send({
      account,
      method: "GET",
      path: "/v3/projects/{project}",
      params: { project },
    })
    .pipe(
      projects.as(
        Schema.Struct({
          projectId: Schema.Literal(project),
          name: ProjectName,
        })
      )
    );
  return found.name.slice("projects/".length);
});

const listServicesLive = implement(
  listServices,
  ({ account, limit, page_token, project_id }) =>
    Effect.gen(function* list() {
      const log = yield* EvlogLogger;
      log.set({ cloud: { project_id } });
      const pageSize = limit ?? (yield* settings.get).pageSize;
      const project = yield* numberOf(account, project_id);
      const page = yield* services
        .send({
          account,
          method: "GET",
          params: { project },
          path: "/v1/projects/{project}/services",
          query: { filter: "state:ENABLED", pageSize, pageToken: page_token },
        })
        .pipe(services.as(ServicePage));
      const found = page.services ?? [];
      log.set({ cloud: { services: found.length } });
      return {
        services: found,
        next_page_token: nextToken(page.nextPageToken),
      };
    })
);

const getServiceLive = implement(
  getService,
  ({ account, project_id, service }) =>
    Effect.gen(function* get() {
      const log = yield* EvlogLogger;
      log.set({ cloud: { project_id, service } });
      const project = yield* numberOf(account, project_id);
      const found = yield* services
        .send({
          account,
          method: "GET",
          params: { project, service },
          path: "/v1/projects/{project}/services/{service}",
        })
        .pipe(services.as(Service));
      log.set({ cloud: { state: found.state } });
      return found;
    })
);

const operation = (
  api: typeof getOperation.output.Type.api,
  result: typeof Operation.Type
) =>
  Effect.gen(function* readOperation() {
    const log = yield* EvlogLogger;
    const done = result.done ?? false;
    log.set({
      cloud: {
        api,
        done,
        operation: result.name,
        failed: result.error !== undefined,
      },
    });
    return { ...result, api, done };
  });

const createProjectLive = implement(
  createProject,
  ({ account, project_id, display_name }) =>
    Effect.gen(function* create() {
      const log = yield* EvlogLogger;
      log.set({ cloud: { project_id } });
      const result = yield* creation
        .send({
          account,
          method: "POST",
          path: "/v3/projects",
          // Names no parent. Google may still place it under the account's domain organization,
          // which the finished operation's response shows.
          body: given({ projectId: project_id, displayName: display_name }),
        })
        .pipe(creation.as(Operation));
      return yield* operation("resource_manager", result);
    })
);

const enableServicesLive = implement(
  enableServices,
  ({ account, project_id, services: names }) =>
    Effect.gen(function* enable() {
      const log = yield* EvlogLogger;
      log.set({ cloud: { project_id, requested: names.length } });
      const project = yield* numberOf(account, project_id);
      const result = yield* enabling
        .send({
          account,
          method: "POST",
          ...(names.length === 1
            ? {
                path: "/v1/projects/{project}/services/{service}:enable",
                params: { project, service: names[0] },
                body: {},
              }
            : {
                path: "/v1/projects/{project}/services:batchEnable",
                params: { project },
                body: { serviceIds: names },
              }),
        })
        .pipe(enabling.as(Operation));
      return yield* operation("service_usage", result);
    })
);

const getOperationLive = implement(
  getOperation,
  ({ account, api = "resource_manager", name }) =>
    Effect.gen(function* poll() {
      const usage = api === "service_usage";
      const source = usage ? enabling : projects;
      const result = yield* source
        .send({
          account,
          method: "GET",
          params: { name },
          path: usage ? "/v1/{name*}" : "/v3/{name*}",
        })
        .pipe(source.as(Operation));
      return yield* operation(api, result);
    })
);

export const functions = serve(
  listProjectsLive,
  getProjectLive,
  createProjectLive,
  getOperationLive,
  listServicesLive,
  getServiceLive,
  enableServicesLive,
  setupOAuthClientsLive
);
