import { ServiceRefused } from "connect/service";
// Assets objects by AQL. The site's workspace is looked up first (a site has one), so a caller
// never handles its id. The query is not put on the wide event: it may name a person.
import { Effect, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { searchAssets } from "./contracts/assets.ts";
import { service } from "./service.ts";
import { LOG, pageOf, siteOf } from "./site.ts";

const Workspaces = Schema.Struct({
  values: Schema.Array(Schema.Struct({ workspaceId: Schema.String })),
});

const Found = Schema.Struct({
  isLast: Schema.optionalKey(Schema.Boolean),
  startAt: Schema.optionalKey(Schema.Int),
  total: Schema.optionalKey(Schema.Int),
  values: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      label: Schema.String,
      objectKey: Schema.String,
      objectType: Schema.optionalKey(
        Schema.Struct({ name: Schema.optionalKey(Schema.String) })
      ),
    })
  ),
});

export const searchAssetsLive = implement(searchAssets, (input) =>
  Effect.gen(function* searchAssetsHandler() {
    const log = yield* EvlogLogger;
    const at = yield* siteOf(input);
    const { values } = yield* at
      .send({ method: "GET", path: `${at.api}/assets/workspace` })
      .pipe(service.as(Workspaces));
    const [workspace] = values;
    if (workspace === undefined) {
      return yield* new ServiceRefused({
        reason: "the site has no Assets workspace",
        service: "Jira Service Management",
        status: 404,
      });
    }
    const first = input.start ?? 0;
    const found = yield* at
      .send({
        body: { qlQuery: input.aql },
        method: "POST",
        params: { workspaceId: workspace.workspaceId },
        path: `${at.root}/jsm/assets/workspace/{workspaceId}/v1/object/aql`,
        reads: true,
        query: {
          includeAttributes: false,
          maxResults: yield* pageOf(input.limit),
          startAt: first,
        },
      })
      .pipe(service.as(Found));
    log.set({
      [LOG]: { assets: found.values.length, workspace: workspace.workspaceId },
    });
    return {
      next_start: found.isLast === false ? first + found.values.length : null,
      objects: found.values.map((each) => ({
        id: each.id,
        key: each.objectKey,
        label: each.label,
        type: each.objectType?.name ?? null,
      })),
      total: found.total ?? null,
    };
  })
);
