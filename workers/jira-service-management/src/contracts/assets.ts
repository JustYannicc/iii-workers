// Assets, Service Management's configuration database: searching its objects with AQL, the
// Assets query language, without a workspace id. Every Assets operation is also generated
// (jira-service-management::assets::<operation>, under the site's
// /jsm/assets/workspace/<workspace id>/v1) and takes the workspace id; this one finds the site's
// workspace itself and answers the fields a person reads.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

import { account, Failure, limit, NextStart, site, start } from "./shared.ts";

export const AssetObject = Schema.Struct({
  id: Schema.String,
  key: Schema.String.annotate({ description: "Such as ITSM-42." }),
  label: Schema.String,
  type: Schema.NullOr(Schema.String),
});

export const searchAssets = defineFunction({
  title: "Search assets",
  description:
    'Finds Assets objects (laptops, services, people, anything the site keeps in Assets) with an AQL query such as objectType = Laptop AND Owner = "Ada", in the site\'s Assets workspace.',
  error: Failure,
  id: "jira-service-management::assets::search",
  input: Schema.Struct({
    account,
    aql: Schema.String.check(Schema.isMinLength(1)).annotate({
      description: "An AQL query.",
    }),
    limit,
    site,
    start,
  }),
  output: Schema.Struct({
    next_start: NextStart,
    objects: Schema.Array(AssetObject),
    total: Schema.NullOr(Schema.Int),
  }),
  readOnly: true,
});
