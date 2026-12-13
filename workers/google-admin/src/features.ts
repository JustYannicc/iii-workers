// Features rooms can have, such as a projector or a whiteboard, which people filter rooms by.
// https://developers.google.com/workspace/admin/directory/reference/rest/v1/resources.features
import { Effect, Schema } from "effect";
import { defineFunction, implement, serve } from "iii-effect";

import {
  account,
  act,
  ask,
  CUSTOMER,
  Done,
  Failure,
  listed,
  Most,
  NextPage,
  PageToken,
  reads,
  Segment,
  writes,
} from "./shared.ts";

export const Feature = Schema.Struct({ name: Schema.String });

const FeatureName = Segment.annotate({
  description: "A feature's name, such as Projector.",
});

export const listFeatures = defineFunction({
  ...reads,
  description: "Lists the features rooms can have.",
  error: Failure,
  id: "google-admin::features::list",
  input: Schema.Struct({
    account,
    limit: Schema.optionalKey(Most(500)),
    page_token: PageToken,
  }),
  output: Schema.Struct({
    features: Schema.Array(Feature),
    next_page_token: NextPage,
  }),
});

export const getFeature = defineFunction({
  ...reads,
  description: "Reads one room feature.",
  error: Failure,
  id: "google-admin::features::get",
  input: Schema.Struct({ account, feature: FeatureName }),
  output: Feature,
});

export const createFeature = defineFunction({
  ...writes,
  description: "Adds a feature rooms can have.",
  error: Failure,
  id: "google-admin::features::create",
  input: Schema.Struct({ account, name: FeatureName }),
  output: Feature,
});

export const renameFeature = defineFunction({
  ...writes,
  description: "Renames a room feature; the rooms that have it keep it.",
  error: Failure,
  id: "google-admin::features::rename",
  input: Schema.Struct({ account, feature: FeatureName, name: FeatureName }),
  output: Done,
});

export const deleteFeature = defineFunction({
  ...writes,
  description: "Removes a room feature.",
  error: Failure,
  id: "google-admin::features::delete",
  input: Schema.Struct({ account, feature: FeatureName }),
  output: Done,
});

const BASE = `${CUSTOMER}/resources/features`;

export const features = serve(
  implement(listFeatures, (input) =>
    ask(
      {
        account: input.account,
        path: BASE,
        query: { maxResults: input.limit, pageToken: input.page_token },
      },
      Schema.Struct({
        features: Schema.optionalKey(Schema.Array(Feature)),
        nextPageToken: Schema.optionalKey(Schema.String),
      })
    ).pipe(
      Effect.flatMap((answer) =>
        listed("features", answer.features, answer.nextPageToken)
      )
    )
  ),
  implement(getFeature, (input) =>
    ask(
      {
        account: input.account,
        params: { feature: input.feature },
        path: `${BASE}/{feature}`,
      },
      Feature
    )
  ),
  implement(createFeature, (input) =>
    ask(
      {
        account: input.account,
        body: { name: input.name },
        method: "POST",
        path: BASE,
      },
      Feature
    )
  ),
  implement(renameFeature, (input) =>
    act({
      account: input.account,
      body: { newName: input.name },
      params: { feature: input.feature },
      path: `${BASE}/{feature}/rename`,
    })
  ),
  implement(deleteFeature, (input) =>
    act({
      account: input.account,
      method: "DELETE",
      params: { feature: input.feature },
      path: `${BASE}/{feature}`,
    })
  )
);
