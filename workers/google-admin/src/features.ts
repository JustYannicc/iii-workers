// Features rooms can have, such as a projector or a whiteboard, which people filter rooms by.
// https://developers.google.com/workspace/admin/directory/reference/rest/v1/resources.features
import { Effect, Schema } from "effect";
import { defineFunction, implement, serve } from "iii-effect";
import { requirePersonApproval } from "person-approval";
import { describeContract } from "person-approval/contract";

import { asks, showsWhole } from "./asks.ts";
import {
  createFeatureLine,
  deleteFeatureLine,
  renameFeatureLine,
} from "./lines/workspace.ts";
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
} from "./shared.ts";
import { describing, takesAll } from "./takes.ts";

export const Feature = Schema.Struct({ name: Schema.String });

const FeatureName = Segment.annotate({
  description: "A feature's name, such as Projector.",
});

export const listFeatures = defineFunction({
  title: "List room features",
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
  title: "Show a room feature",
  ...reads,
  description: "Reads one room feature.",
  error: Failure,
  id: "google-admin::features::get",
  input: Schema.Struct({ account, feature: FeatureName }),
  output: Feature,
});

export const createFeature = defineFunction({
  title: "Add a room feature",
  ...asks("google-admin::features::create", "Adds a feature rooms can have."),
  input: Schema.Struct({ account, name: FeatureName }).check(
    showsWhole(createFeatureLine)
  ),
  output: Feature,
});
export const describeCreateFeature = describeContract(createFeature);

export const renameFeature = defineFunction({
  title: "Rename a room feature",
  ...asks(
    "google-admin::features::rename",
    "Renames a room feature; the rooms that have it keep it."
  ),
  input: Schema.Struct({
    account,
    feature: FeatureName,
    name: FeatureName,
  }).check(showsWhole(renameFeatureLine)),
  output: Done,
});
export const describeRenameFeature = describeContract(renameFeature);

export const deleteFeature = defineFunction({
  title: "Delete a room feature",
  ...asks(
    "google-admin::features::delete",
    "Removes a room feature for good. Google does not say what the rooms that have it show then."
  ),
  input: Schema.Struct({ account, feature: FeatureName }).check(
    showsWhole(deleteFeatureLine)
  ),
  output: Done,
});
export const describeDeleteFeature = describeContract(deleteFeature);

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
    Effect.gen(function* create() {
      yield* requirePersonApproval(createFeature);
      yield* takesAll(createFeature, input);
      return yield* ask(
        {
          account: input.account,
          body: { name: input.name },
          method: "POST",
          path: BASE,
        },
        Feature
      );
    })
  ),
  implement(renameFeature, (input) =>
    Effect.gen(function* rename() {
      yield* requirePersonApproval(renameFeature);
      yield* takesAll(renameFeature, input);
      return yield* act({
        account: input.account,
        body: { newName: input.name },
        params: { feature: input.feature },
        path: `${BASE}/{feature}/rename`,
      });
    })
  ),
  implement(deleteFeature, (input) =>
    Effect.gen(function* remove() {
      yield* requirePersonApproval(deleteFeature);
      yield* takesAll(deleteFeature, input);
      return yield* act({
        account: input.account,
        method: "DELETE",
        params: { feature: input.feature },
        path: `${BASE}/{feature}`,
      });
    })
  ),
  describing(describeCreateFeature, createFeatureLine),
  describing(describeRenameFeature, renameFeatureLine),
  describing(describeDeleteFeature, deleteFeatureLine)
);
